import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { findChrome } from '../src/render/chrome.js';
import { findFfmpeg } from '../src/render/ffmpeg.js';
import { render } from '../src/render/index.js';
import type { Timeline } from '../src/timeline/schema.js';

function available(): string | false {
  try {
    findChrome();
    findFfmpeg();
    return false;
  } catch (e) {
    return (e as Error).name;
  }
}
const skip = available();

const T0 = Date.UTC(2026, 0, 1);
const timeline: Timeline = {
  meta: { schema: 1, generator: 'test', repo: 'fixture', start: T0, end: T0 + 3_600_000, sources: { demo: 2 }, privacy: { hashedPaths: true }, demo: true },
  agents: [{ id: 'demo-1', source: 'demo', role: 'session', label: 'Agent 1', color: 0, first: T0, last: T0 + 3_600_000, events: 2 }],
  files: [{ path: 'a/b.ts', ext: 'ts', first: T0, created: T0, touches: 2 }],
  events: [
    { t: T0, agent: 'demo-1', kind: 'create', path: 'a/b.ts', add: 10 },
    { t: T0 + 3_600_000, agent: 'demo-1', kind: 'edit', path: 'a/b.ts', add: 2, del: 1 },
  ],
  stats: {
    events: 2,
    files: 1,
    agents: 1,
    subagents: 0,
    humans: 0,
    commits: 0,
    byKind: { read: 0, edit: 1, create: 1, delete: 0, bash: 0, commit: 0 },
    linesAdded: 12,
    linesDeleted: 1,
    durationMs: 3_600_000,
    activeMs: 0,
  },
};

// Minimal scene implementing the viewer contract (window.agentlapse).
const SCENE = `<!doctype html><html><body style="margin:0;background:#000"><canvas id="c"></canvas><script>
const c = document.getElementById('c'); const x = c.getContext('2d');
let W = 320, H = 180, p = 0;
function draw() { c.width = W; c.height = H; x.fillStyle = '#0a0d14'; x.fillRect(0, 0, W, H);
  x.fillStyle = '#47d1ff'; x.beginPath(); x.arc(20 + p * (W - 40), H / 2, 12, 0, Math.PI * 2); x.fill(); }
window.agentlapse = { ready: Promise.resolve(), seek(v) { p = v; draw(); }, setSize(w, h) { W = w; H = h; draw(); },
  setTheme() {}, setChrome() {}, duration() { return 1; } };
</script></body></html>`;

describe('render end to end (fixture scene)', { skip: skip ? `needs Chrome + ffmpeg (${skip})` : false, timeout: 180_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentlapse-e2e-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

  it('writes MP4, GIF and poster, deterministically', async () => {
    const opts = { timeline, formats: ['mp4', 'gif', 'png'] as const, width: 320, durationSec: 2, fps: 10, viewerHtml: SCENE, tmpDir: dir };
    const progress: number[] = [];
    const a = await render({ ...opts, formats: [...opts.formats], out: join(dir, 'a/out.mp4'), onProgress: (p) => progress.push(p) });
    assert.deepEqual(
      a.files.map((f) => basename(f)),
      ['out.gif', 'out.mp4', 'out.png'],
    );
    assert.equal(a.frames, 20);
    assert.ok(a.captured < 20, 'card holds are reused');
    assert.deepEqual([a.width, a.height], [320, 180]);
    for (const f of a.files) assert.ok(statSync(f).size > 100);
    assert.equal(
      readFileSync(a.files[2] as string)
        .subarray(1, 4)
        .toString(),
      'PNG',
    );
    assert.equal(
      readFileSync(a.files[0] as string)
        .subarray(0, 3)
        .toString(),
      'GIF',
    );
    assert.ok(a.gif?.fits);
    assert.equal(progress.at(-1), 1);
    for (let i = 1; i < progress.length; i++) assert.ok((progress[i] ?? 0) >= (progress[i - 1] ?? 0));

    const b = await render({ ...opts, formats: [...opts.formats], out: join(dir, 'b/out.mp4') });
    for (let i = 0; i < a.files.length; i++) assert.equal(sha(a.files[i] as string), sha(b.files[i] as string), `${a.files[i]} differs between runs`);
  });

  it('writes a looping WebP or reports a missing animation encoder', async () => {
    const out = join(dir, 'loop.webp');
    const options = { timeline, out, width: 320, durationSec: 1, fps: 6, viewerHtml: SCENE, tmpDir: dir, cards: false };
    const rendering = render({ ...options, formats: ['webp'] });
    if (!findFfmpeg().encoders.libwebpAnim) {
      await assert.rejects(rendering, /libwebp_anim/);
      return;
    }
    const result = await rendering;
    assert.deepEqual(result.files, [out]);
    const file = readFileSync(out);
    assert.equal(file.toString('ascii', 0, 4), 'RIFF');
    assert.equal(file.toString('ascii', 8, 12), 'WEBP');
    const animation = file.indexOf('ANIM');
    assert.ok(animation > 0);
    assert.equal(file.readUInt16LE(animation + 12), 0, 'loop forever');
    assert.ok(file.indexOf('ANMF') > animation && file.lastIndexOf('ANMF') > file.indexOf('ANMF'), 'multiple frames');
  });

  it('renders the vertical cut', async () => {
    const r = await render({ timeline, out: join(dir, 'v.mp4'), aspect: '9:16', width: 180, durationSec: 1, fps: 6, viewerHtml: SCENE, tmpDir: dir });
    assert.deepEqual([r.width, r.height], [180, 320]);
    const png = await render({ timeline, out: join(dir, 'v.png'), formats: ['png'], aspect: '9:16', width: 360, uiScale: 1.5, viewerHtml: SCENE, tmpDir: dir });
    const ihdr = readFileSync(png.files[0] as string);
    assert.deepEqual([ihdr.readUInt32BE(16), ihdr.readUInt32BE(20)], [360, 640], 'scaled capture keeps exact output size');
  });
});
