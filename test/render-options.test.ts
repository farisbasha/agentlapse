import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadDemoTimeline } from '../src/load.js';
import { runExport } from '../src/render/cli-export.js';
import {
  assertFfmpegEncoders,
  FfmpegEncoderMissingError,
  type FfmpegInfo,
  FfmpegMissingError,
  gifArgs,
  gifLadder,
  mp4Args,
  webpArgs,
} from '../src/render/ffmpeg.js';
import { outputPaths, pickUiScale, type RenderOptions, type RenderResult, sceneHtml } from '../src/render/index.js';
import { parseSize, resolveExportOptions, sizeFor, withSuffix } from '../src/render/options.js';
import { formatBar } from '../src/render/progress.js';

describe('export options', () => {
  it('parses sizes', () => {
    assert.deepEqual(parseSize('1080p'), { width: 1920, height: 1080, aspect: '16:9' });
    assert.deepEqual(parseSize('vertical'), { width: 1080, height: 1920, aspect: '9:16' });
    assert.deepEqual(parseSize('1280x720'), { width: 1280, height: 720, aspect: '16:9' });
    assert.deepEqual(parseSize('1081x1081'), { width: 1082, height: 1082, aspect: '1:1' });
    assert.deepEqual(parseSize('720'), { width: 720, height: 406, aspect: '16:9' });
    assert.throws(() => parseSize('huge'), RangeError);
    assert.throws(() => parseSize('99999x10'), RangeError);
  });

  it('sizes are even for H.264', () => {
    const s = sizeFor('9:16', 721);
    assert.equal(s.width % 2, 0);
    assert.equal(s.height % 2, 0);
  });

  it('defaults to MP4 + poster at 1080p', () => {
    const [p] = resolveExportOptions({});
    assert.deepEqual(p?.formats, ['mp4', 'png']);
    assert.equal(p?.width, 1920);
    assert.equal(p?.theme, 'dark');
    assert.equal(p?.cards, true);
  });

  it('--gif alone renders at 1280 wide (downscaled to the GIF width later)', () => {
    const [p] = resolveExportOptions({ gif: true });
    assert.deepEqual(p?.formats, ['gif']);
    assert.equal(p?.width, 1280);
  });

  it('selects WebP by flag or format list and deduplicates mixed outputs', () => {
    assert.deepEqual(resolveExportOptions({ webp: true })[0]?.formats, ['webp']);
    const [plan] = resolveExportOptions({ format: 'webp,mp4', webp: true, poster: true });
    assert.deepEqual(plan?.formats, ['webp', 'mp4', 'png']);
    assert.deepEqual(outputPaths('demo.webp', plan?.formats ?? []), {
      webp: resolve('demo.webp'),
      mp4: resolve('demo.mp4'),
      png: resolve('demo.png'),
    });
  });

  it('--vertical adds a 1080x1920 MP4 plan', () => {
    const plans = resolveExportOptions({ mp4: true, vertical: true, out: 'out/demo.mp4' });
    assert.equal(plans.length, 2);
    assert.deepEqual([plans[1]?.width, plans[1]?.height, plans[1]?.out], [1080, 1920, 'out/demo-vertical.mp4']);
    const only = resolveExportOptions({ vertical: true });
    assert.equal(only.length, 1);
    assert.equal(only[0]?.aspect, '9:16');
  });

  it('validates numbers and theme', () => {
    const [p] = resolveExportOptions({ duration: '15s', fps: '24', 'gif-max-mb': '5', theme: 'light', 'no-cards': true });
    assert.deepEqual([p?.durationSec, p?.fps, p?.gifMaxBytes, p?.theme, p?.cards], [15, 24, 5 * 1024 * 1024, 'light', false]);
    assert.throws(() => resolveExportOptions({ duration: '0' }), RangeError);
    assert.throws(() => resolveExportOptions({ fps: 'fast' }), RangeError);
    assert.throws(() => resolveExportOptions({ theme: 'neon' }), RangeError);
  });

  it('suffixes output names', () => {
    assert.equal(withSuffix('a/b.mp4', '-vertical'), 'a/b-vertical.mp4');
    assert.equal(withSuffix('agentlapse', '-vertical'), 'agentlapse-vertical');
    assert.equal(withSuffix('dir/', '-vertical'), 'dir/agentlapse-vertical');
  });

  it('picks a UI scale that divides the output exactly', () => {
    assert.equal(pickUiScale(1920, 1080), 1);
    assert.equal(pickUiScale(1080, 1920), 1.5);
    assert.equal(pickUiScale(1080, 1080), 1.5);
    assert.equal(pickUiScale(3840, 2160), 2);
    assert.equal(pickUiScale(2560, 1440), 1.25);
    assert.equal(pickUiScale(1280, 720), 1);
    assert.equal(pickUiScale(1082, 1924), 1, 'falls back to 1 when nothing divides');
    assert.equal(pickUiScale(1920, 1080, 2), 2);
  });

  it('maps out + formats to files', () => {
    const p = outputPaths('/tmp/x/demo.mp4', ['mp4', 'gif', 'png']);
    assert.deepEqual(p, { mp4: resolve('/tmp/x/demo.mp4'), gif: resolve('/tmp/x/demo.gif'), png: resolve('/tmp/x/demo.png') });
    assert.equal(outputPaths('/tmp/x/out/', ['gif']).gif, join(resolve('/tmp/x/out'), 'agentlapse.gif'));
  });
});

describe('ffmpeg args', () => {
  it('encodes an endlessly looping WebP from the numbered frames', () => {
    const args = webpArgs('/frames', 12, '/out.webp');
    assert.ok(args.includes(join('/frames', '%05d.png')));
    assert.equal(args.at(-1), '/out.webp');
    assert.match(args.join(' '), /-framerate 12 /);
    assert.match(args.join(' '), /-c:v libwebp_anim -lossless 0 -q:v 70 -loop 0 /);
    assert.match(args.join(' '), /-fflags \+bitexact .* -map_metadata -1 /);
  });

  it('GIF ladder trades fps, colours, then width and never exceeds the caps', () => {
    const l = gifLadder(800, 15);
    assert.deepEqual(l[0], { fps: 15, width: 800, colors: 256 });
    for (let i = 1; i < l.length; i++) {
      const a = l[i - 1];
      const b = l[i];
      assert.ok(a && b && b.fps <= a.fps && b.colors <= a.colors && b.width <= a.width);
    }
    assert.ok(gifLadder(400, 10).every((s) => s.width <= 400 && s.fps <= 10));
  });

  it('builds bitexact, metadata-free encodes', () => {
    const a = mp4Args('/f', 30, '/o.mp4');
    assert.ok(a.includes('libx264') && a.includes('yuv420p') && a.includes('+faststart'));
    assert.ok(a.join(' ').includes('-fflags +bitexact') && a.join(' ').includes('-map_metadata -1'));
    const g = gifArgs('/f', 30, '/o.gif', { fps: 12, width: 800, colors: 128 }).join(' ');
    assert.ok(g.includes('palettegen=max_colors=128') && g.includes('fps=12') && g.includes('scale=800:-2'));
  });

  it('names the missing encoder for every format, without claiming ffmpeg was not found', () => {
    const info: FfmpegInfo = {
      path: '/opt/homebrew/bin/ffmpeg',
      version: '8.0',
      encoders: { libx264: false, libvpxVp9: false, libwebpAnim: false, gif: false },
    };
    const cases = [
      ['mp4', 'libx264', 'MP4'],
      ['webm', 'libvpx-vp9', 'WebM'],
      ['webp', 'libwebp_anim', 'animated WebP'],
      ['gif', 'gif', 'GIF'],
    ] as const;
    for (const [format, encoder, label] of cases) {
      assert.throws(
        () => assertFfmpegEncoders(info, [format]),
        (e: unknown) => {
          assert.ok(e instanceof FfmpegEncoderMissingError, `${format}: wrong error type`);
          assert.ok(e instanceof FfmpegMissingError, `${format}: should stay catchable as FfmpegMissingError`);
          assert.equal(e.encoder, encoder);
          assert.equal(e.format, format);
          assert.match(e.message, new RegExp(`needs the ${encoder} encoder for ${label}`));
          assert.match(e.message, /\/opt\/homebrew\/bin\/ffmpeg, version 8\.0\) was built without it/);
          assert.match(e.message, /brew install ffmpeg-full/);
          assert.match(e.message, /AGENTLAPSE_FFMPEG=/);
          assert.doesNotMatch(e.message, /was not found/);
          assert.doesNotMatch(e.message, /brew install ffmpeg(?!-full)/);
          return true;
        },
      );
    }
    // Formats whose encoder is present (and png, which needs none) pass.
    const full: FfmpegInfo = { ...info, encoders: { libx264: true, libvpxVp9: true, libwebpAnim: true, gif: true } };
    assertFfmpegEncoders(full, ['mp4', 'webm', 'webp', 'gif', 'png']);
  });

  it('still says ffmpeg was not found when no ffmpeg exists at all', () => {
    const e = new FfmpegMissingError();
    assert.match(e.message, /needs ffmpeg, and it was not found/);
    assert.match(e.message, /brew install ffmpeg\n/);
  });

  it('progress bar', () => {
    assert.equal(formatBar(0.5, 10), '█████░░░░░  50%');
    assert.equal(formatBar(2, 4), '████ 100%');
  });
});

function parseViewerOptions(html: string): Record<string, unknown> {
  const m = /<script id="agentlapse-options" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m?.[1], 'embedded viewer options script missing');
  return JSON.parse(m[1]) as Record<string, unknown>;
}

describe('export idle-gap forwarding', () => {
  it('forwards idleGapMs from runExport to the renderer and viewer HTML', async () => {
    const timeline = loadDemoTimeline();
    const captured: RenderOptions[] = [];
    const fakeRender = async (opts: RenderOptions): Promise<RenderResult> => {
      captured.push(opts);
      return { files: [], frames: 0, captured: 0, width: opts.width ?? 1920, height: opts.height ?? 1080, fps: 30, elapsedMs: 0 };
    };
    const io = { out: () => {}, err: () => {} };

    const gap5m = 5 * 60 * 1000;
    const gap20m = 20 * 60 * 1000;
    const gap2h = 2 * 60 * 60 * 1000;

    for (const value of [gap5m, gap2h, gap20m, undefined]) {
      const code = await runExport(timeline, { quiet: true, poster: true }, io, value, fakeRender);
      assert.equal(code, 0);
    }

    const [cap5m, cap2h, cap20m, capDefault] = captured;
    assert.ok(cap5m && cap2h && cap20m && capDefault);
    assert.equal(cap5m.idleGapMs, gap5m);
    assert.equal(cap2h.idleGapMs, gap2h);
    assert.equal(cap20m.idleGapMs, gap20m);
    assert.equal('idleGapMs' in capDefault, false);

    const html5m = await sceneHtml(cap5m, 'dark');
    const html2h = await sceneHtml(cap2h, 'dark');
    const html20m = await sceneHtml(cap20m, 'dark');
    const htmlDefault = await sceneHtml(capDefault, 'dark');

    const opts5m = parseViewerOptions(html5m);
    const opts2h = parseViewerOptions(html2h);
    const opts20m = parseViewerOptions(html20m);
    const optsDefault = parseViewerOptions(htmlDefault);

    assert.equal(opts5m.idleGapMs, gap5m);
    assert.equal(opts2h.idleGapMs, gap2h);
    assert.equal(opts20m.idleGapMs, gap20m);
    assert.equal('idleGapMs' in optsDefault, false);
  });
});
