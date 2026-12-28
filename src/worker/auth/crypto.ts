export const PBKDF2_ALGORITHM_LABEL = "pbkdf2_sha256";
export const DEFAULT_PBKDF2_ITERATIONS = 50_000;
export const MIN_PBKDF2_ITERATIONS = 10_000;
export const MAX_PBKDF2_ITERATIONS = 100_000;
const SALT_BYTE_LENGTH = 16;
const DERIVED_KEY_BIT_LENGTH = 256;
const SESSION_TOKEN_BYTE_LENGTH = 32;

const textEncoder = new TextEncoder();

interface SubtleCryptoWithTimingSafeEqual extends SubtleCrypto {
  timingSafeEqual?: (a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer) => boolean;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array | null {
  try {
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Constant-time comparison of two byte buffers.
 * Uses Cloudflare Workers' `crypto.subtle.timingSafeEqual` when available,
 * and falls back to a constant-time XOR loop over fixed-length buffers for Node.js.
 */
export async function constantTimeEqualBytes(
  a: Uint8Array,
  b: Uint8Array,
): Promise<boolean> {
  // Hash both values to fixed 32-byte SHA-256 digests so length differences
  // cannot leak via early returns or timing.
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", new Uint8Array(a)),
    crypto.subtle.digest("SHA-256", new Uint8Array(b)),
  ]);

  const subtle = crypto.subtle as SubtleCryptoWithTimingSafeEqual;
  let hashesMatch: boolean;
  if (typeof subtle.timingSafeEqual === "function") {
    hashesMatch = subtle.timingSafeEqual(digestA, digestB);
  } else {
    const viewA = new Uint8Array(digestA);
    const viewB = new Uint8Array(digestB);
    let diff = 0;
    for (let i = 0; i < viewA.length; i++) {
      diff |= viewA[i] ^ viewB[i];
    }
    hashesMatch = diff === 0;
  }

  return hashesMatch && a.length === b.length;
}

/**
 * Pre-mixes the plaintext password with the server-side HMAC-SHA256 pepper
 * before feeding into PBKDF2-SHA256 (50,000 iterations for Free-Tier 10ms CPU safety).
 */
async function derivePasswordBytes(
  password: string,
  pepper: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  if (!pepper) {
    throw new Error("PASSWORD_PEPPER must be a non-empty secret");
  }

  const hmacKey = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const pepperedPassword = await crypto.subtle.sign(
    "HMAC",
    hmacKey,
    textEncoder.encode(password),
  );

  const pbkdf2Key = await crypto.subtle.importKey(
    "raw",
    pepperedPassword,
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: new Uint8Array(salt),
      iterations,
    },
    pbkdf2Key,
    DERIVED_KEY_BIT_LENGTH,
  );

  return new Uint8Array(derivedBits);
}

/**
 * Hashes a password as: `pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>`.
 */
export async function hashPassword(
  password: string,
  pepper: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): Promise<string> {
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new RangeError(
      `PBKDF2 iterations must be an integer between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS}`,
    );
  }

  const salt = new Uint8Array(SALT_BYTE_LENGTH);
  crypto.getRandomValues(salt);

  const derived = await derivePasswordBytes(password, pepper, salt, iterations);
  return `${PBKDF2_ALGORITHM_LABEL}$${iterations}$${bytesToBase64(salt)}$${bytesToBase64(derived)}`;
}

/**
 * Verifies a password against a stored `pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>` hash.
 */
export async function verifyPassword(
  password: string,
  storedHash: string,
  pepper: string,
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4) {
    return false;
  }
  const [algorithm, iterationsRaw, saltB64, expectedHashB64] = parts;
  if (algorithm !== PBKDF2_ALGORITHM_LABEL) {
    return false;
  }

  const iterations = Number(iterationsRaw);
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    return false;
  }

  const salt = base64ToBytes(saltB64);
  const expectedHash = base64ToBytes(expectedHashB64);
  if (
    !salt ||
    !expectedHash ||
    salt.length !== SALT_BYTE_LENGTH ||
    expectedHash.length !== DERIVED_KEY_BIT_LENGTH / 8
  ) {
    return false;
  }

  const actualHash = await derivePasswordBytes(
    password,
    pepper,
    salt,
    iterations,
  );
  return constantTimeEqualBytes(actualHash, expectedHash);
}

/**
 * Generates a cryptographically random 32-byte base64url session token.
 */
export function generateSessionToken(): string {
  const bytes = new Uint8Array(SESSION_TOKEN_BYTE_LENGTH);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Computes the SHA-256 hex digest of a raw session token for storage in D1.
 */
export async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(token),
  );
  return bytesToHex(new Uint8Array(digest));
}
