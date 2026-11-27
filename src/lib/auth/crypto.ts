import crypto from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Computes a lowercase hex SHA-256 hash of a raw token string.
 * Used for storing session IDs and enrollment tokens without ever persisting raw tokens in SQLite.
 */
export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * Generates a cryptographically random base64url token (default 32 bytes = 256 bits).
 */
export function generateRandomToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}

/**
 * Normalizes a recovery code by upper-casing, stripping hyphens/spaces,
 * and mapping visually ambiguous characters (O->0, I/L->1).
 */
export function normalizeRecoveryCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

/**
 * Generates N single-use human-readable recovery codes formatted as XXXX-XXXX-XXXX (60 bits entropy each).
 */
export function generateRecoveryCodes(count = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(12);
    let chars = '';
    for (let j = 0; j < 12; j++) {
      chars += CROCKFORD.charAt((bytes[j] ?? 0) & 31);
    }
    codes.push(`${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`);
  }
  return codes;
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

/**
 * Hashes a secret (recovery passphrase or normalized recovery code) using memory-hard scrypt.
 * Format: $scrypt$N=16384,r=8,p=1$<salt_base64url>$<hash_base64url>
 */
export function hashSecret(secret: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(secret, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 32 * 1024 * 1024,
  });
  return `$scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt.toString(
    'base64url'
  )}$${derived.toString('base64url')}`;
}

/**
 * Verifies a plaintext secret against a stored scrypt hash in constant time.
 */
export function verifySecret(secret: string, storedHash: string): boolean {
  try {
    const parts = storedHash.split('$');
    // ['', 'scrypt', 'N=16384,r=8,p=1', salt, hash]
    if (parts.length !== 5 || parts[1] !== 'scrypt') {
      return false;
    }
    const paramsStr = parts[2] ?? '';
    const saltB64 = parts[3] ?? '';
    const hashB64 = parts[4] ?? '';

    const params = Object.fromEntries(
      paramsStr.split(',').map((kv) => {
        const [k, v] = kv.split('=');
        return [k, Number.parseInt(v ?? '0', 10)];
      })
    ) as { N?: number; r?: number; p?: number };

    const N = params.N || SCRYPT_N;
    const r = params.r || SCRYPT_R;
    const p = params.p || SCRYPT_P;

    const salt = Buffer.from(saltB64, 'base64url');
    const expected = Buffer.from(hashB64, 'base64url');
    const derived = crypto.scryptSync(secret, salt, expected.length, {
      N,
      r,
      p,
      maxmem: 64 * 1024 * 1024,
    });

    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}
