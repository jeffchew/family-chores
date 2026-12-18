// Small cryptography helpers for sign-in. Permanent.
//
// Why a separate file: the security-sensitive primitives (random numbers, hashing, constant-time
// comparison) live in one place so they are easy to review and test, and routes never hand-roll
// them. Everything uses the Web Crypto API that Workers provide, so there are no dependencies.

// Encodes bytes as lower-case hex text, the format we store in the database.
function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Encodes bytes as URL-safe base64 without padding. Used for the session token so it can sit
// in a cookie without any characters that need escaping.
function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Makes an unguessable session token: 32 random bytes (256 bits). The browser keeps this in a
 * cookie. The database keeps only its hash, see `sha256Hex`.
 */
export function randomToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Makes a random 6-digit sign-in code, zero-padded (for example "004217").
 *
 * A plain `random % 1_000_000` would make some codes very slightly more likely, because 2^32 is
 * not a multiple of one million. The loop throws away the few values in that uneven tail so
 * every code is exactly equally likely.
 */
export function generateCode(): string {
  const limit = 4_294_000_000; // largest multiple of 1,000,000 that fits in 32 bits
  const buf = new Uint32Array(1);
  do {
    crypto.getRandomValues(buf);
  } while (buf[0]! >= limit);
  return String(buf[0]! % 1_000_000).padStart(6, '0');
}

/**
 * SHA-256 of a string, as hex. Used to store session tokens: the token is 256 random bits, so a
 * plain fast hash is enough (there is nothing to brute-force), and a database leak does not
 * reveal a working cookie.
 */
export async function sha256Hex(message: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(message)));
}

/**
 * Keyed hash (HMAC-SHA-256) of a string, as hex. Used for sign-in codes and IP addresses.
 *
 * Why keyed: there are only a million possible 6-digit codes, so an ordinary hash could be
 * reversed instantly. With the secret key, which is not in the database, a stolen database
 * is useless for that.
 */
export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
}

/**
 * Compares two strings in constant time without leaking their lengths. Both inputs are hashed
 * with SHA-256 into fixed 32-byte digests first so an early length check can never reveal how
 * long a secret is, then every byte of the digests is compared.
 */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) diff |= bytesA[i]! ^ bytesB[i]!;
  return diff === 0;
}
