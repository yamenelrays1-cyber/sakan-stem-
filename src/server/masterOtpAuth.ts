import crypto from 'node:crypto';
import { toEnglishDigits } from '../utils/emailOtpService.ts';

export interface StoredMasterOtpRecord {
  salt: string;
  hash: string;
  updatedAt: number;
}

export function normalizeSixDigitOtp(raw: string): string {
  return toEnglishDigits(raw || '').trim();
}

export function isValidSixDigitOtp(raw: string): boolean {
  const clean = normalizeSixDigitOtp(raw);
  return /^\d{6}$/.test(clean);
}

/**
 * Hashes a 6-digit Master OTP using Node's scrypt with a 16-byte random salt.
 * Only the salt and scrypt digest are persisted on disk (never plaintext).
 */
export function hashMasterOtp(
  rawOtp: string,
  providedSaltHex?: string
): { salt: string; hash: string } {
  const clean = normalizeSixDigitOtp(rawOtp);
  if (!/^\d{6}$/.test(clean)) {
    throw new Error('Master OTP must be exactly 6 numeric digits.');
  }
  const salt = providedSaltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(clean, salt, 64);
  return {
    salt,
    hash: derived.toString('hex'),
  };
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a 6-digit candidate OTP strictly server-side against:
 * 1) Configured server env `OWNER_MASTER_OTP` (highest precedence), OR
 * 2) The Supervisor-configured scrypt hash record.
 */
export function verifyMasterOtpAgainstEnvOrRecord(
  candidateRaw: string,
  envMasterOtp?: string | null,
  storedRecord?: StoredMasterOtpRecord | null
): boolean {
  const candidate = normalizeSixDigitOtp(candidateRaw);
  if (!/^\d{6}$/.test(candidate)) {
    return false;
  }

  const cleanEnv = normalizeSixDigitOtp(envMasterOtp || '');
  if (/^\d{6}$/.test(cleanEnv) && timingSafeStringEqual(candidate, cleanEnv)) {
    return true;
  }

  if (
    storedRecord &&
    typeof storedRecord.salt === 'string' &&
    typeof storedRecord.hash === 'string' &&
    storedRecord.salt.length >= 16 &&
    /^[0-9a-f]{128}$/i.test(storedRecord.hash)
  ) {
    try {
      const expectedBuf = Buffer.from(storedRecord.hash, 'hex');
      const actualBuf = crypto.scryptSync(candidate, storedRecord.salt, 64);
      if (actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf)) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}
