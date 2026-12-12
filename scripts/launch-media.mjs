#!/usr/bin/env node
// Regenerates the launch media from the synthetic demo dataset (never real logs):
//   npm run build && node scripts/launch-media.mjs [--only hero|vertical|social] [--extra DIR]
//
//   .github/assets/demo-hero.gif        README hero, 800 px, under 8 MB
//   .github/assets/demo-vertical.mp4    1080x1920 cut for X / Shorts / Reels
//   .github/assets/demo-poster.png      1920x1080 still
//   .github/assets/social-preview.png   1280x640 GitHub social preview
//   --extra DIR: also a 1080p MP4 (demo-hero.mp4) for launch posts, outside the repo
//
// Runs one heavy process at a time (Chrome, then ffmpeg).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = (p) => import(pathToFileURL(join(root, 'dist/src', p)).href);
const { loadDemoTimeline } = await dist('load.js');
const { render } = await dist('render/index.js');
const { Chrome } = await dist('render/chrome.js');
const brand = await dist('render/brand.js');

const { values } = parseArgs({ options: { only: { type: 'string' }, extra: { type: 'string' } } });
const want = (k) => !values.only || values.only.split(',').includes(k);
const assets = join(root, '.github/assets');
mkdirSync(assets, { recursive: true });
const tmpDir = process.env.AGENTLAPSE_TMP || undefined;
const timeline = loadDemoTimeline();
const title = 'orbit-notes, built by 4 agents';
const mb = (f) => `${(statSync(f).size / 1024 / 1024).toFixed(2)} MB`;

async function run(label, opts) {
  const t0 = Date.now();
  let last = -1;
  const res = await render({
    timeline,
    title,
    ...(tmpDir && { tmpDir }),
    ...opts,
    onProgress: (p) => {
      const b = Math.floor(p * 10);
      if (b !== last) process.stderr.write(`  ${label} ${b * 10}%\n`);
      last = b;
    },
  });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`${label}: ${res.files.map((f) => `${f.replace(`${root}/`, '')} (${mb(f)})`).join(', ')} in ${secs}s, ${res.frames} frames (${res.captured} captured)${res.gif ? `, gif ${res.gif.fps}fps ${res.gif.width}px ${res.gif.colors} colours` : ''}`);
  return res;
}

if (want('hero')) {
  await run('hero', { out: join(assets, 'demo-hero.gif'), formats: ['gif'], width: 1280, durationSec: 15, fps: 15 });
  await run('poster', { out: join(assets, 'demo-poster.png'), formats: ['png'], width: 1920, posterAt: 0.8 });
}
if (want('vertical')) {
  await run('vertical', { out: join(assets, 'demo-vertical.mp4'), formats: ['mp4'], aspect: '9:16', durationSec: 15, fps: 30 });
}
if (values.extra) {
  mkdirSync(values.extra, { recursive: true });
  await run('hero-mp4', { out: join(values.extra, 'demo-hero.mp4'), formats: ['mp4'], width: 1920, durationSec: 20, fps: 30 });
}

if (want('social')) {
  // Scene still for the right half, then compose the 1280x640 card.
  const still = join(assets, 'demo-poster.png');
  try {
    statSync(still);
  } catch {
    await run('poster', { out: still, formats: ['png'], width: 1920, posterAt: 0.8 });
  }
  const img = readFileSync(still).toString('base64');
  const html = `<!doctype html><html><head><style>
  html,body{margin:0;width:1280px;height:640px;overflow:hidden;background:${brand.PALETTE.dark.bg};font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:${brand.PALETTE.dark.text};-webkit-font-smoothing:antialiased}
  .scene{position:absolute;right:-300px;top:-165px;width:1480px;height:832px;background:url(data:image/png;base64,${img}) center/cover;
    -webkit-mask-image:linear-gradient(90deg,transparent 0,transparent 24%,rgba(0,0,0,.45) 38%,#000 56%);mask-image:linear-gradient(90deg,transparent 0,transparent 24%,rgba(0,0,0,.45) 38%,#000 56%)}
  .glow{position:absolute;inset:0;background:radial-gradient(520px 380px at 20% 50%,rgba(140,123,255,.18),transparent 70%)}
  .copy{position:absolute;left:72px;top:0;bottom:0;width:580px;display:flex;flex-direction:column;justify-content:center;gap:26px}
  .copy svg{height:68px;width:auto;display:block}
  h1{margin:0;font-size:50px;line-height:1.08;letter-spacing:-.025em;font-weight:750}
  p{margin:0;font-size:22px;line-height:1.45;color:${brand.PALETTE.dark.muted};max-width:570px}
  code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:22px;color:${brand.PALETTE.dark.text};background:${brand.PALETTE.dark.surface};border:1px solid ${brand.PALETTE.dark.line};border-radius:10px;padding:10px 16px;align-self:flex-start}
  </style></head><body><div class="scene"></div><div class="glow"></div><div class="copy">${brand.lockupSvg('dark', 68)}
  <h1>Watch your agents<br>build your repo.</h1>
  <p>Claude Code + Codex sessions and git history, as a timelapse you can scrub, share and export. Local only.</p>
  <code>npx agentlapse</code></div></body></html>`;
  const chrome = await Chrome.launch(tmpDir ? { tmpRoot: tmpDir } : {});
  try {
    const page = await chrome.newPage(1280, 640);
    // A file URL, not data:, since the inlined still is larger than Chrome's data-URL limit.
    const htmlPath = join(mkdtempSync(join(tmpDir ?? tmpdir(), 'agentlapse-social-')), 'social.html');
    writeFileSync(htmlPath, html);
    await page.goto(pathToFileURL(htmlPath).href);
    const out = join(assets, 'social-preview.png');
    writeFileSync(out, await page.screenshot());
    console.log(`social: .github/assets/social-preview.png (${mb(out)})`);
    rmSync(dirname(htmlPath), { recursive: true, force: true });
  } finally {
    await chrome.close();
  }
}
