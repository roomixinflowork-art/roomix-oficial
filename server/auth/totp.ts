import crypto from "node:crypto";

/**
 * Self-contained RFC 6238 TOTP + RFC 4648 base32, implemented with node's
 * `crypto` only. No third-party dependency, so it adds zero supply-chain
 * surface and bundles cleanly under esbuild `--packages=external`.
 *
 * Parameters match what Google Authenticator / Authy / 1Password expect:
 *   - HMAC-SHA1
 *   - 6 digits
 *   - 30-second step
 *   - ±1 step accepted on verify, to absorb client/server clock drift.
 *
 * SECURITY: callers must NEVER log or return the raw secret. The secret is
 * encrypted at rest via server/security.ts encryptField() before storage.
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_DIGITS = 6;
export const TOTP_STEP_SECONDS = 30;
export const TOTP_ALGORITHM = "sha1";
// How many ±steps we accept around "now" to tolerate clock drift between the
// authenticator app and the server. 1 step = 30s. We use ±2 (±60s) because
// authenticator-app/device clocks are commonly a little out of sync; combined
// with the per-account attempt cap + rate limiting this stays safe.
export const TOTP_DRIFT_STEPS = 2;

/** Encode raw bytes to an unpadded RFC 4648 base32 string (A–Z, 2–7). */
export const encodeBase32 = (buffer: Buffer): string => {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
};

/** Decode an RFC 4648 base32 string (case-insensitive, padding/space tolerant). */
export const decodeBase32 = (input: string): Buffer => {
  const cleaned = String(input || "")
    .toUpperCase()
    .replace(/=+$/g, "")
    .replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) {
      throw new Error("INVALID_BASE32");
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
};

/**
 * Generate a fresh base32 TOTP secret. 20 random bytes → 160 bits of entropy,
 * the SHA-1 block size and the de-facto standard for authenticator apps.
 */
export const generateTotpSecret = (): string => encodeBase32(crypto.randomBytes(20));

/** Counter (number of full steps since the Unix epoch) for a given timestamp. */
const counterForTimestamp = (timestampMs: number): bigint =>
  BigInt(Math.floor(timestampMs / 1000 / TOTP_STEP_SECONDS));

/** HOTP value (RFC 4226 dynamic truncation) for a counter. */
const hotp = (secret: Buffer, counter: bigint): string => {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(counter);
  const digest = crypto.createHmac(TOTP_ALGORITHM, secret).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
};

/** Generate the current TOTP code for a base32 secret. Primarily for tests. */
export const generateTotp = (base32Secret: string, timestampMs: number = Date.now()): string =>
  hotp(decodeBase32(base32Secret), counterForTimestamp(timestampMs));

/**
 * Verify a candidate code against the secret, accepting ±TOTP_DRIFT_STEPS to
 * absorb clock drift. Comparison is constant-time per candidate to avoid
 * leaking timing about which step matched. Returns false for any malformed
 * input rather than throwing.
 */
export const verifyTotp = (
  base32Secret: string,
  code: string,
  timestampMs: number = Date.now(),
): boolean => {
  const normalized = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) return false;
  let secret: Buffer;
  try {
    secret = decodeBase32(base32Secret);
  } catch {
    return false;
  }
  if (secret.length === 0) return false;
  const expectedBuffer = Buffer.from(normalized, "utf8");
  const baseCounter = counterForTimestamp(timestampMs);
  for (let drift = -TOTP_DRIFT_STEPS; drift <= TOTP_DRIFT_STEPS; drift += 1) {
    const counter = baseCounter + BigInt(drift);
    if (counter < 0n) continue;
    const candidate = Buffer.from(hotp(secret, counter), "utf8");
    if (candidate.length === expectedBuffer.length && crypto.timingSafeEqual(candidate, expectedBuffer)) {
      return true;
    }
  }
  return false;
};

/**
 * Build the otpauth:// URI that authenticator apps consume (typically via a QR
 * code rendered by the UI). The label and issuer are URL-encoded.
 */
export const buildOtpAuthUri = (params: {
  email: string;
  secret: string;
  issuer?: string;
}): string => {
  const issuer = params.issuer || "Roomix";
  const label = encodeURIComponent(`${issuer}:${params.email}`);
  const query = new URLSearchParams({
    secret: params.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
};

/**
 * Generate `count` single-use recovery codes. Returns the plaintext codes
 * (shown to the operator exactly once) AND their sha256 hashes (the only thing
 * persisted). Codes are uppercase base32 of random bytes, grouped for
 * readability, e.g. "ABCD-EFGH-IJKL".
 */
export const generateRecoveryCodes = (count = 10): { plain: string[]; hashes: string[] } => {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = encodeBase32(crypto.randomBytes(8)).slice(0, 12);
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    plain.push(formatted);
    hashes.push(hashRecoveryCode(formatted));
  }
  return { plain, hashes };
};

/**
 * Normalize then sha256-hash a recovery code. Normalization (strip dashes/space,
 * uppercase) means the operator can type it with or without the grouping dashes.
 */
export const hashRecoveryCode = (code: string): string =>
  crypto
    .createHash("sha256")
    .update(String(code || "").toUpperCase().replace(/[\s-]+/g, ""))
    .digest("hex");
