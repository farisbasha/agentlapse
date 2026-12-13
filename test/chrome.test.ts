import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chromeCandidates } from '../src/render/chrome.js';

// Pure-function tests: every case passes a fake env, so no browser needs to be
// installed and the host OS / real environment cannot leak into the result.
describe('chromeCandidates (linux)', () => {
  it('puts env overrides first, in order, before PATH candidates', () => {
    const candidates = chromeCandidates('linux', {
      AGENTLAPSE_CHROME: '/fake/agentlapse-chrome',
      CHROME_PATH: '/fake/chrome-path',
      PUPPETEER_EXECUTABLE_PATH: '/fake/puppeteer-chrome',
      CHROME_BIN: '/fake/chrome-bin',
      PATH: '/fake/bin:/other/bin',
    });
    assert.deepEqual(candidates.slice(0, 4), ['/fake/agentlapse-chrome', '/fake/chrome-path', '/fake/puppeteer-chrome', '/fake/chrome-bin']);
    assert.equal(candidates[4], '/fake/bin/google-chrome-stable');
  });

  it('includes Chrome, Chromium, Edge and Brave for each PATH dir', () => {
    const candidates = chromeCandidates('linux', { PATH: '/fake/bin:/other/bin' });
    assert.deepEqual(candidates.slice(0, 6), [
      '/fake/bin/google-chrome-stable',
      '/fake/bin/google-chrome',
      '/fake/bin/chromium',
      '/fake/bin/chromium-browser',
      '/fake/bin/microsoft-edge',
      '/fake/bin/brave-browser',
    ]);
    for (const name of ['chromium', 'microsoft-edge', 'brave-browser']) {
      assert.ok(candidates.includes(`/other/bin/${name}`), `missing /other/bin/${name}`);
      assert.ok(candidates.includes(`/snap/bin/${name}`), `missing /snap/bin/${name}`);
    }
  });

  it('honours $CHROME_BIN on its own, before any PATH candidate', () => {
    const candidates = chromeCandidates('linux', { CHROME_BIN: '/fake/chrome-bin', PATH: '/fake/bin' });
    assert.equal(candidates[0], '/fake/chrome-bin');
    assert.ok(candidates.indexOf('/fake/chrome-bin') < candidates.indexOf('/fake/bin/google-chrome-stable'));
  });

  it('skips empty env values and falls back to the default PATH', () => {
    const candidates = chromeCandidates('linux', { AGENTLAPSE_CHROME: '', CHROME_BIN: '', PATH: '/fake/bin' });
    assert.ok(!candidates.includes(''));
    assert.equal(candidates[0], '/fake/bin/google-chrome-stable');
    const withDefaultPath = chromeCandidates('linux', {});
    assert.ok(withDefaultPath.includes('/usr/bin/google-chrome-stable'));
    assert.ok(withDefaultPath.includes('/usr/local/bin/microsoft-edge'));
    assert.ok(withDefaultPath.includes('/snap/bin/brave-browser'));
  });
});

describe('chromeCandidates (win32)', () => {
  const env = {
    AGENTLAPSE_CHROME: 'C:\\fake\\agentlapse-chrome.exe',
    CHROME_PATH: 'C:\\fake\\chrome-path.exe',
    PUPPETEER_EXECUTABLE_PATH: 'C:\\fake\\puppeteer-chrome.exe',
    CHROME_BIN: 'C:\\fake\\chrome-bin.exe',
    PROGRAMFILES: 'C:\\Program Files',
    'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\Users\\fake\\AppData\\Local',
  };

  it('puts env overrides first, in order, before Program Files candidates', () => {
    const candidates = chromeCandidates('win32', env);
    assert.deepEqual(candidates.slice(0, 4), [
      'C:\\fake\\agentlapse-chrome.exe',
      'C:\\fake\\chrome-path.exe',
      'C:\\fake\\puppeteer-chrome.exe',
      'C:\\fake\\chrome-bin.exe',
    ]);
    assert.equal(candidates[4], 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  });

  it('includes Chrome, Chromium, Edge and Brave under each base', () => {
    const candidates = chromeCandidates('win32', env);
    assert.deepEqual(candidates.slice(4, 8), [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files\\Chromium\\Application\\chrome.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ]);
    for (const base of ['C:\\Program Files (x86)', 'C:\\Users\\fake\\AppData\\Local']) {
      assert.ok(candidates.includes(`${base}\\Chromium\\Application\\chrome.exe`), `missing Chromium under ${base}`);
      assert.ok(candidates.includes(`${base}\\Microsoft\\Edge\\Application\\msedge.exe`), `missing Edge under ${base}`);
      assert.ok(candidates.includes(`${base}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`), `missing Brave under ${base}`);
    }
  });

  it('honours $CHROME_BIN before any Program Files candidate', () => {
    const candidates = chromeCandidates('win32', { CHROME_BIN: 'C:\\fake\\chrome-bin.exe', PROGRAMFILES: 'C:\\Program Files' });
    assert.equal(candidates[0], 'C:\\fake\\chrome-bin.exe');
  });

  it('skips empty env values and missing bases', () => {
    assert.deepEqual(chromeCandidates('win32', {}), []);
    assert.deepEqual(chromeCandidates('win32', { AGENTLAPSE_CHROME: '', PROGRAMFILES: '', LOCALAPPDATA: undefined }), []);
    const onlyProgramFiles = chromeCandidates('win32', { PROGRAMFILES: 'C:\\Program Files' });
    assert.equal(onlyProgramFiles.length, 4);
    assert.ok(onlyProgramFiles.some((c) => c.includes('Microsoft\\Edge\\Application\\msedge.exe')));
  });
});
