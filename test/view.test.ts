import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadDemoTimeline } from '../src/load.js';
import { buildTimeline } from '../src/timeline/build.js';
import { buildViewerHtml, inlineJson } from '../src/view/build.js';

test('viewer HTML is self-contained and embeds the timeline', () => {
  const tl = loadDemoTimeline();
  const html = buildViewerHtml(tl, { theme: 'light', title: 'My <b>repo</b>' });
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(!/(src|href)=["']?https?:/i.test(html), 'no external resources');
  assert.ok(!/@import|url\(http/i.test(html), 'no remote css');
  assert.ok(!html.includes('__DATA__') && !html.includes('__SCRIPT__') && !html.includes('__OPTIONS__'));
  assert.ok(html.includes('My &lt;b&gt;repo&lt;/b&gt; · agentlapse'), 'title escaped');
  const m = /<script id="agentlapse-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m?.[1]);
  assert.deepEqual(JSON.parse(m[1]), JSON.parse(JSON.stringify(tl)));
  assert.ok(html.includes('window).agentlapse = api'), 'frame hook exposed');
  const opts = /<script id="agentlapse-options" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.deepEqual(JSON.parse(opts?.[1] ?? '{}'), { theme: 'light', title: 'My <b>repo</b>' });
});

test('hostile paths cannot break out of the data script', () => {
  const evil = '</script><script>alert(1)</script>.ts';
  const tl = buildTimeline(
    [{ agents: [{ key: 'k', source: 'claude', role: 'session' }], events: [{ t: 1, agentKey: 'k', kind: 'create', path: `src/${evil}` }], notes: [] }],
    { hashPaths: false },
  );
  const html = buildViewerHtml(tl);
  assert.ok(!html.includes('<script>alert(1)'), 'no raw script injection');
  assert.equal(inlineJson('</script>'), '"\\u003c/script\\u003e"');
  assert.equal((html.match(/<\/script>/g) ?? []).length, 3, 'exactly the three template script closers');
});

test('chrome/autoplay options reach the page', () => {
  const html = buildViewerHtml(loadDemoTimeline(), { chrome: false, autoplay: false, durationSec: 12 });
  const opts = /<script id="agentlapse-options" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.deepEqual(JSON.parse(opts?.[1] ?? '{}'), { theme: 'dark', title: 'orbit-notes', durationSec: 12, chrome: false, autoplay: false });
});
