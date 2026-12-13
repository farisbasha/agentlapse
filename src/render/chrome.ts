/**
 * Minimal headless Chrome driver over the DevTools protocol pipe
 * (`--remote-debugging-pipe`: commands on fd 3, replies on fd 4, each message
 * a NUL-terminated JSON string). No dependencies and no WebSocket, so it runs
 * on every supported Node version. Uses the Chrome / Chromium / Edge / Brave
 * already installed on the machine; nothing is downloaded.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

export class ChromeMissingError extends Error {
  constructor() {
    super(
      [
        'agentlapse export renders frames with a headless Chrome-family browser, and none was found.',
        '',
        'Install Google Chrome or Chromium, or point agentlapse at one:',
        '  AGENTLAPSE_CHROME=/path/to/chrome npx agentlapse export',
        '(Edge and Brave work too. Nothing is downloaded and no page leaves your machine.)',
      ].join('\n'),
    );
    this.name = 'ChromeMissingError';
  }
}

export function chromeCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  // CHROME_BIN is set by several CI images (notably on Linux), so honour it too.
  const fromEnv = [env.AGENTLAPSE_CHROME, env.CHROME_PATH, env.PUPPETEER_EXECUTABLE_PATH, env.CHROME_BIN].filter((x): x is string => !!x);
  if (platform === 'darwin') {
    const apps = ['Google Chrome', 'Chromium', 'Google Chrome Canary', 'Microsoft Edge', 'Brave Browser'];
    const roots = ['/Applications', join(env.HOME ?? '', 'Applications')];
    return [...fromEnv, ...roots.flatMap((r) => apps.map((a) => `${r}/${a}.app/Contents/MacOS/${a}`))];
  }
  if (platform === 'win32') {
    const bases = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((x): x is string => !!x);
    const rel = [
      'Google\\Chrome\\Application\\chrome.exe',
      'Chromium\\Application\\chrome.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ];
    return [...fromEnv, ...bases.flatMap((b) => rel.map((r) => `${b}\\${r}`))];
  }
  const names = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];
  const dirs = (env.PATH ?? '/usr/bin:/usr/local/bin').split(':').concat(['/snap/bin']);
  return [...fromEnv, ...dirs.flatMap((d) => names.map((n) => `${d}/${n}`))];
}

export function findChrome(): string {
  for (const c of chromeCandidates()) if (existsSync(c)) return c;
  throw new ChromeMissingError();
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string; code: number };
  sessionId?: string;
}

const live = new Set<ChildProcess>();
let hooked = false;
function hookExit(): void {
  if (hooked) return;
  hooked = true;
  const killAll = () => {
    for (const p of live) p.kill('SIGKILL');
  };
  process.on('exit', killAll);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
      killAll();
      process.exit(sig === 'SIGINT' ? 130 : 143);
    });
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(msg)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export class Chrome {
  private nextId = 0;
  private pending = new Map<number, { resolve: (m: CdpMessage) => void; reject: (e: Error) => void; method: string }>();
  private buf: Buffer = Buffer.alloc(0);
  private closed = false;

  private constructor(
    private proc: ChildProcess,
    private userDataDir: string,
  ) {
    const out = proc.stdio[4] as Readable;
    out.on('data', (d: Buffer) => this.onData(d));
    proc.on('exit', () => this.failAll(new Error('Chrome exited unexpectedly')));
  }

  /** Launch headless Chrome with a private, throwaway profile. */
  static async launch(opts: { executable?: string; tmpRoot?: string } = {}): Promise<Chrome> {
    const exe = opts.executable ?? findChrome();
    const userDataDir = mkdtempSync(join(opts.tmpRoot ?? tmpdir(), 'agentlapse-chrome-'));
    const args = [
      '--headless=new',
      '--remote-debugging-pipe',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-translate',
      '--disable-default-apps',
      '--disable-component-update',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--hide-scrollbars',
      '--mute-audio',
      '--force-color-profile=srgb',
      '--font-render-hinting=none',
      // Chrome refuses to run sandboxed as root (Docker, some CI images).
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      'about:blank',
    ];
    hookExit();
    const proc = spawn(exe, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    live.add(proc);
    proc.on('exit', () => live.delete(proc));
    await new Promise<void>((resolve, reject) => {
      proc.once('spawn', () => resolve());
      proc.once('error', (e) => reject(e));
    });
    const chrome = new Chrome(proc, userDataDir);
    // Handshake: fail clearly instead of hanging if the pipe never answers.
    try {
      await withTimeout(chrome.send('Browser.getVersion'), 20_000, `${exe} did not answer on the DevTools pipe`);
    } catch (e) {
      await chrome.close();
      throw e;
    }
    return chrome;
  }

  private onData(d: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    let i = this.buf.indexOf(0);
    while (i >= 0) {
      const raw = this.buf.subarray(0, i).toString('utf8');
      this.buf = this.buf.subarray(i + 1);
      i = this.buf.indexOf(0);
      let msg: CdpMessage;
      try {
        msg = JSON.parse(raw) as CdpMessage;
      } catch {
        continue;
      }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg);
      }
    }
  }

  private failAll(e: Error): void {
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Chrome is closed'));
    const id = ++this.nextId;
    const msg = JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params });
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (m) => resolve((m.result ?? {}) as T), reject, method });
      (this.proc.stdio[3] as Writable).write(`${msg}\0`);
    });
  }

  /** Open a page with a fixed CSS viewport and device scale factor. */
  async newPage(width: number, height: number, scale = 1): Promise<Page> {
    const { targetId } = await this.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this, sessionId);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.setViewport(width, height, scale);
    return page;
  }

  /** Close the browser, kill it if it lingers, and delete the profile. */
  async close(): Promise<void> {
    if (this.closed) return;
    try {
      await Promise.race([this.send('Browser.close'), new Promise((r) => setTimeout(r, 2000))]);
    } catch {
      /* already gone */
    }
    this.closed = true;
    const proc = this.proc;
    if (proc.exitCode === null && proc.signalCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          proc.kill('SIGKILL');
          resolve();
        }, 3000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    live.delete(proc);
    rmSync(this.userDataDir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export class Page {
  constructor(
    private chrome: Chrome,
    readonly sessionId: string,
  ) {}

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.chrome.send<T>(method, params, this.sessionId);
  }

  /** CSS viewport size; screenshots are (width * scale) x (height * scale) pixels. */
  setViewport(width: number, height: number, scale = 1): Promise<unknown> {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  }

  /** Navigate and resolve once the load event has fired. */
  async goto(url: string, timeoutMs = 30_000): Promise<void> {
    await this.send('Page.navigate', { url });
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const state = await this.evaluate<string>('document.readyState');
      if (state === 'complete') return;
      if (Date.now() > deadline) throw new Error(`timed out loading ${url}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Evaluate an expression (awaiting promises) and return its JSON value. */
  async evaluate<T = unknown>(expression: string): Promise<T> {
    const r = await this.send<{ result: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(`page error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    }
    return r.result.value as T;
  }

  /** PNG screenshot of the viewport (lossless; optimizeForSpeed only lowers zlib effort). */
  async screenshot(): Promise<Buffer> {
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, optimizeForSpeed: true });
    return Buffer.from(data, 'base64');
  }
}
