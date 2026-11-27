import crypto from 'node:crypto';

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford's Base32

function encodeTime(now: number, len = 10): string {
  let mod: number;
  let str = '';
  let time = now;
  for (let i = len; i > 0; i--) {
    mod = time % 32;
    str = ENCODING.charAt(mod) + str;
    time = (time - mod) / 32;
  }
  return str;
}

function encodeRandom(len = 16): string {
  const bytes = crypto.randomBytes(len);
  let str = '';
  for (let i = 0; i < len; i++) {
    str += ENCODING.charAt((bytes[i] ?? 0) & 31);
  }
  return str;
}

/**
 * Generates a lexicographically time-sortable 26-character ULID.
 */
export function createUlid(timestampMs: number = Date.now()): string {
  return encodeTime(timestampMs, 10) + encodeRandom(16);
}
