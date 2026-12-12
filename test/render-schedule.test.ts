import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compressionRatio, formatSpan, frameCount, planFrames, smoothstep } from '../src/render/schedule.js';

describe('render schedule', () => {
  it('produces duration * fps frames', () => {
    assert.equal(frameCount(15, 30), 450);
    assert.equal(planFrames({ durationSec: 15, fps: 30 }).frames.length, 450);
    assert.equal(planFrames({ durationSec: 2.5, fps: 24 }).frames.length, 60);
  });

  it('starts on the title card and ends on the end card', () => {
    const s = planFrames({ durationSec: 20, fps: 30 });
    const first = s.frames[0];
    const last = s.frames.at(-1);
    assert.deepEqual([first?.card, first?.cardOpacity, first?.progress], ['title', 1, 0]);
    assert.deepEqual([last?.card, last?.cardOpacity, last?.progress], ['end', 1, 1]);
  });

  it('scene progress is monotonic and covers 0..1', () => {
    const s = planFrames({ durationSec: 30, fps: 30 });
    let prev = -1;
    for (const f of s.frames) {
      assert.ok(f.progress >= prev, `frame ${f.index} went backwards`);
      assert.ok(f.progress >= 0 && f.progress <= 1);
      prev = f.progress;
    }
    assert.ok(s.frames.some((f) => f.progress === 0 && f.card === null) || s.frames.some((f) => f.progress > 0 && f.progress < 0.02));
  });

  it('moves through scene time at a constant rate between the cards', () => {
    const s = planFrames({ durationSec: 30, fps: 30 });
    const mid = s.frames.filter((f) => f.card === null);
    const steps = mid.slice(1).map((f, i) => f.progress - (mid[i]?.progress ?? 0));
    const min = Math.min(...steps);
    const max = Math.max(...steps);
    assert.ok(max - min < 0.0003, `uneven steps ${min}..${max}`);
    // Scene seconds = video seconds minus the card holds.
    assert.ok(s.sceneSec > 30 - s.titleSec - s.endSec && s.sceneSec < 30);
  });

  it('crossfades: title fades out while the scene starts, end fades in at progress 1', () => {
    const s = planFrames({ durationSec: 20, fps: 30 });
    const titleFade = s.frames.filter((f) => f.card === 'title' && f.cardOpacity < 1);
    assert.ok(titleFade.length > 3);
    for (let i = 1; i < titleFade.length; i++) assert.ok((titleFade[i]?.cardOpacity ?? 0) <= (titleFade[i - 1]?.cardOpacity ?? 1));
    const endFade = s.frames.filter((f) => f.card === 'end' && f.cardOpacity < 1);
    assert.ok(endFade.length > 3);
    for (const f of endFade) assert.ok(f.progress > 0.95);
  });

  it('dedupes identical frames (card holds) by key', () => {
    const s = planFrames({ durationSec: 20, fps: 30 });
    const holds = s.frames.filter((f) => f.cardOpacity === 1);
    assert.ok(holds.length > 30);
    assert.equal(new Set(holds.map((f) => f.key)).size, 2);
    assert.ok(s.uniqueFrames < s.frames.length);
    assert.equal(s.uniqueFrames, new Set(s.frames.map((f) => f.key)).size);
  });

  it('can render without cards', () => {
    const s = planFrames({ durationSec: 10, fps: 10, cards: false });
    assert.ok(s.frames.every((f) => f.card === null));
    assert.equal(s.frames[0]?.progress, 0);
    assert.equal(s.frames.at(-1)?.progress, 1);
    assert.equal(s.uniqueFrames, s.frames.length);
  });

  it('keeps cards to at most half of a very short video', () => {
    const s = planFrames({ durationSec: 2, fps: 30, titleSec: 2, endSec: 2 });
    assert.ok(s.titleSec + s.endSec <= 1.0001);
    assert.ok(s.frames.some((f) => f.card === null));
  });

  it('is deterministic', () => {
    assert.deepEqual(planFrames({ durationSec: 12, fps: 24 }), planFrames({ durationSec: 12, fps: 24 }));
  });

  it('rejects out-of-range input', () => {
    assert.throws(() => planFrames({ durationSec: 0, fps: 30 }), RangeError);
    assert.throws(() => planFrames({ durationSec: 10, fps: 0 }), RangeError);
    assert.throws(() => planFrames({ durationSec: 10, fps: 240 }), RangeError);
    assert.throws(() => planFrames({ durationSec: Number.NaN, fps: 30 }), RangeError);
  });

  it('time compression and spans', () => {
    // 9 days into 15 s of scene = 51840x.
    assert.equal(compressionRatio(9 * 86_400_000, 15), 51_840);
    assert.equal(compressionRatio(0, 15), 0);
    assert.equal(formatSpan(9 * 86_400_000), '9 days');
    assert.equal(formatSpan(86_400_000), '24 h');
    assert.equal(formatSpan(45 * 60_000), '45 min');
    assert.equal(formatSpan(5 * 3_600_000), '5 h');
    assert.equal(formatSpan(1.5 * 86_400_000), '2 days');
    assert.equal(formatSpan(120 * 86_400_000), '4 months');
    assert.equal(formatSpan(10_000), '10 s');
  });

  it('smoothstep eases 0..1', () => {
    assert.equal(smoothstep(-1), 0);
    assert.equal(smoothstep(0.5), 0.5);
    assert.equal(smoothstep(2), 1);
  });
});
