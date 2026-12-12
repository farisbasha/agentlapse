#!/usr/bin/env node
// Regenerates the brand files from src/render/brand.ts (run `npm run build` first):
//   node brand/build.mjs
// Writes SVGs to brand/ and .github/assets/, then rasterises PNGs with the same
// headless Chrome driver the renderer uses.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const brand = await import(pathToFileURL(join(root, 'dist/src/render/brand.js')).href);
const { Chrome } = await import(pathToFileURL(join(root, 'dist/src/render/chrome.js')).href);
const tokens = JSON.parse(readFileSync(join(root, 'brand/tokens.json'), 'utf8'));

const out = (rel, body) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
  return p;
};

const svgs = {
  'brand/mark-dark.svg': brand.markSvg('dark', 256),
  'brand/mark-light.svg': brand.markSvg('light', 256),
  'brand/lockup-dark.svg': brand.lockupSvg('dark', 96),
  'brand/lockup-light.svg': brand.lockupSvg('light', 96),
  'brand/favicon.svg': brand.iconSvg(64),
  '.github/assets/logo-dark.svg': brand.lockupSvg('dark', 72),
  '.github/assets/logo-light.svg': brand.lockupSvg('light', 72),
};
for (const [rel, svg] of Object.entries(svgs)) out(rel, `${svg}\n`);

// CSS custom properties from tokens.json.
const css = [':root {'];
for (const [k, v] of Object.entries(tokens.brand)) css.push(`  --al-${k}: ${v};`);
for (const [k, v] of Object.entries(tokens.event)) css.push(`  --al-event-${k}: ${v};`);
for (const [k, v] of Object.entries(tokens.dark)) css.push(`  --al-${k}: ${v};`);
css.push(`  --al-font-sans: ${tokens.font.sans};`, `  --al-font-mono: ${tokens.font.mono};`, '}');
css.push('[data-theme="light"] {');
for (const [k, v] of Object.entries(tokens.light)) css.push(`  --al-${k}: ${v};`);
css.push('}');
out('brand/tokens.css', `${css.join('\n')}\n`);

const tmpRoot = process.env.AGENTLAPSE_TMP || undefined;
const chrome = await Chrome.launch({ tmpRoot });
try {
  const page = await chrome.newPage(64, 64);
  await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  const raster = async (rel, svg, w, h, bg = 'transparent') => {
    await page.setViewport(w, h);
    const html = `<!doctype html><html><body style="margin:0;background:${bg};width:${w}px;height:${h}px;overflow:hidden">${svg
      .replace(/width="[\d.]+" height="[\d.]+"/, `width="${w}" height="${h}"`)}</body></html>`;
    await page.goto(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
    out(rel, await page.screenshot());
  };
  await raster('brand/favicon-32.png', brand.iconSvg(), 32, 32);
  await raster('brand/apple-touch-icon.png', brand.iconSvg(), 180, 180);
  await raster('brand/icon-512.png', brand.iconSvg(), 512, 512);
  await raster('brand/mark-dark-512.png', brand.markSvg('dark'), 512, 512);
  await raster('brand/mark-light-512.png', brand.markSvg('light'), 512, 512);
  const lk = (t) => brand.lockupSvg(t, 64);
  const lw = (t) => Number(/width="(\d+)"/.exec(lk(t))[1]);
  await raster('brand/lockup-dark.png', brand.lockupSvg('dark', 192), lw('dark') * 3, 192);
  await raster('brand/lockup-light.png', brand.lockupSvg('light', 192), lw('light') * 3, 192);
} finally {
  await chrome.close();
}
console.log('brand files written');
