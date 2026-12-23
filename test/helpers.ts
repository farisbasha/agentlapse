import { fileURLToPath } from 'node:url';

/** Package root (tests run from dist/test). */
export const PKG = fileURLToPath(new URL('../../', import.meta.url));
export const FIXTURES = fileURLToPath(new URL('../../test/fixtures/', import.meta.url));
export const FIXTURE_ROOT = '/tmp/fixture-repo';
/** Strings planted in fixtures that must never reach any output. */
export const SECRETS = [
  'SECRET_PROMPT',
  'SECRET_RESPONSE',
  'SECRET_CONTENT',
  'SECRET_CMD',
  'SECRET_OLD',
  'SECRET_NEW',
  'SECRET_PATTERN',
  '11111111-aaaa',
  '0000aaaa-0000',
  'afixture0000000001',
  'toolu_fx',
  'call_fx',
  'SECRET_RESULT',
  'SECRET_THOUGHT',
  'SECRET_DESC',
  'SECRET_SUMMARY',
  'gemfixture',
  'gemcall',
];
