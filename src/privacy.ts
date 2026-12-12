import { createHmac, randomBytes } from 'node:crypto';
import { extOf } from './util/paths.js';

const CONSONANTS = 'bdfgklmnprstvz';
const VOWELS = 'aeiou';

/** Turn bytes into a pronounceable pseudonym like "kavo" or "rumelin". */
function pseudonym(bytes: Buffer, syllables: number): string {
  let out = '';
  for (let i = 0; i < syllables; i++) {
    const a = bytes[i * 2] ?? 0;
    const b = bytes[i * 2 + 1] ?? 0;
    out += CONSONANTS[a % CONSONANTS.length];
    out += VOWELS[b % VOWELS.length];
  }
  return out;
}

/**
 * Per-segment path hasher. Same input path -> same output within one hasher,
 * different output across hashers with different salts. Directory structure
 * and file extensions are preserved so the tree shape and language colours
 * survive; names do not.
 */
export class PathHasher {
  private readonly salt: Buffer;
  private readonly cache = new Map<string, string>();
  /** parent hashed dir -> (segment pseudonym -> original segment key) for collision handling */
  private readonly taken = new Map<string, Map<string, string>>();

  constructor(salt?: string | Buffer) {
    this.salt = salt === undefined ? randomBytes(32) : Buffer.from(salt);
  }

  hash(p: string): string {
    const hit = this.cache.get(p);
    if (hit !== undefined) return hit;
    const segs = p.split('/');
    let realPrefix = '';
    let outPrefix = '';
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i] ?? '';
      const isLast = i === segs.length - 1;
      const realKey = realPrefix ? `${realPrefix}/${seg}` : seg;
      let outSeg = this.cache.get(`\0seg:${realKey}`);
      if (outSeg === undefined) {
        outSeg = this.segment(seg, realKey, outPrefix, isLast);
        this.cache.set(`\0seg:${realKey}`, outSeg);
      }
      realPrefix = realKey;
      outPrefix = outPrefix ? `${outPrefix}/${outSeg}` : outSeg;
    }
    this.cache.set(p, outPrefix);
    return outPrefix;
  }

  private segment(seg: string, realKey: string, outParent: string, isFile: boolean): string {
    const digest = createHmac('sha256', this.salt).update(realKey).digest();
    const ext = isFile ? extOf(seg) : '';
    const dot = seg.startsWith('.') ? '.' : '';
    let siblings = this.taken.get(outParent);
    if (!siblings) {
      siblings = new Map();
      this.taken.set(outParent, siblings);
    }
    const syllables = 2 + ((digest[31] ?? 0) % 2);
    let base = dot + pseudonym(digest, syllables);
    let name = ext ? `${base}.${ext}` : base;
    let n = 2;
    while (siblings.has(name) && siblings.get(name) !== realKey) {
      base = dot + pseudonym(digest, syllables) + n;
      name = ext ? `${base}.${ext}` : base;
      n++;
    }
    siblings.set(name, realKey);
    return name;
  }
}
