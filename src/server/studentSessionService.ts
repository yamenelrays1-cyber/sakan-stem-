import crypto from 'node:crypto';
import {
  evaluateAttemptRateLimit,
  normalizeDormRoomInput,
  sanitizeTextInput,
  toEnglishDigits,
  validateEmailInput,
  validatePasswordInput,
} from '../utils/emailOtpService.ts';
import {
  loadOtpAttemptMap,
  loadStudentAccountsMap,
  saveOtpAttemptMap,
  saveStudentAccountsMap,
  type StoredStudentAccountRecord,
} from './ordersStore.ts';
import {
  DEFAULT_RUNTIME_DATA_DIR,
  extractBearerToken,
  signStudentSessionToken,
  verifyStudentSessionToken,
} from './supervisorAuth.ts';

export interface StudentSessionHandlerResult {
  status: number;
  body: Record<string, unknown>;
}

export function buildStableStudentDeviceId(email: string): string {
  const cleanEmail = sanitizeTextInput(String(email || ''), 120).toLowerCase();
  return `stu_${crypto.createHash('sha256').update(cleanEmail, 'utf8').digest('hex').slice(0, 16)}`;
}

export function hashStudentPasswordScrypt(
  rawPassword: string,
  saltHex?: string
): { salt: string; hash: string } {
  const normalized = toEnglishDigits(String(rawPassword || '')).trim();
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(normalized, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyStudentPasswordScrypt(
  candidateRaw: string,
  record: Pick<StoredStudentAccountRecord, 'salt' | 'hash'> | null | undefined
): boolean {
  const candidate = toEnglishDigits(String(candidateRaw || '')).trim();
  if (
    !candidate ||
    !record ||
    typeof record.salt !== 'string' ||
    typeof record.hash !== 'string' ||
    record.salt.length < 16 ||
    !/^[0-9a-f]{128}$/i.test(record.hash)
  ) {
    return false;
  }
  try {
    const expected = Buffer.from(record.hash, 'hex');
    const actual = crypto.scryptSync(candidate, record.salt, 64);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Persists a student's server-side scrypt password hash.
 * Strictly requires an already-verified Student Bearer token (issued by OTP verification).
 */
export function handleSetStudentPasswordRequest(params: {
  body: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  runtimeDir?: string;
  envSecret?: string;
  envPasscode?: string;
}): StudentSessionHandlerResult {
  const runtimeDir = params.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const token = extractBearerToken(params.headers);
  const check = verifyStudentSessionToken(token, {
    runtimeDir,
    envSecret: params.envSecret,
    envPasscode: params.envPasscode,
  });

  if (!check.valid || !check.payload) {
    return {
      status: 401,
      body: {
        ok: false,
        error: 'غير مصرح — يرجى تأكيد بريدك الإلكتروني أولاً قبل حفظ كلمة المرور.',
      },
    };
  }

  const rawBody = params.body || {};
  const password = String(rawBody.password || '');
  const passCheck = validatePasswordInput(password);
  if (!passCheck.valid) {
    return {
      status: 400,
      body: {
        ok: false,
        error: passCheck.errorAr || 'يرجى إدخال كلمة مرور قوية (6 أحرف أو أرقام على الأقل).',
      },
    };
  }

  const email = check.payload.email.trim().toLowerCase();
  const cleanName =
    sanitizeTextInput(String(rawBody.name || check.payload.name || ''), 60).trim() ||
    check.payload.name;
  const rawRoom = toEnglishDigits(String(rawBody.room || check.payload.room || '')).trim();
  const cleanRoom = normalizeDormRoomInput(rawRoom) || sanitizeTextInput(rawRoom, 30);
  const deviceId = check.payload.deviceId || buildStableStudentDeviceId(email);

  const { salt, hash } = hashStudentPasswordScrypt(password);
  const accounts = loadStudentAccountsMap(runtimeDir);
  accounts[email] = {
    email,
    name: cleanName,
    room: cleanRoom,
    deviceId,
    salt,
    hash,
    updatedAt: Date.now(),
  };
  saveStudentAccountsMap(accounts, runtimeDir);

  return {
    status: 200,
    body: {
      ok: true,
      email,
      deviceId,
    },
  };
}

/**
 * Authenticates a returning student using their plaintext password verified strictly
 * against the server-stored scrypt hash (never trusts client-supplied password hashes).
 */
export function handlePasswordLoginRequest(params: {
  body: Record<string, unknown>;
  runtimeDir?: string;
  envSecret?: string;
  envPasscode?: string;
}): StudentSessionHandlerResult {
  const runtimeDir = params.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const rawBody = params.body || {};

  const emailCheck = validateEmailInput(String(rawBody.email || ''));
  if (!emailCheck.valid) {
    return {
      status: 400,
      body: {
        ok: false,
        error: emailCheck.errorAr || 'يرجى إدخال بريد إلكتروني صحيح.',
      },
    };
  }

  const email = emailCheck.sanitized;
  const rawPassword = String(rawBody.password || '');

  // Reject attempts that pass only a client-side passwordHash without a real password
  if (!rawPassword.trim()) {
    return {
      status: 400,
      body: {
        ok: false,
        error: 'يرجى إدخال كلمة المرور لتسجيل الدخول.',
      },
    };
  }

  const now = Date.now();
  const attemptKey = `pwd_login:${email}`;
  const attemptMap = loadOtpAttemptMap(runtimeDir);
  const attemptState = attemptMap[attemptKey] || { failedAttempts: 0, lockoutUntilMs: 0 };
  if (attemptState.lockoutUntilMs > now) {
    const remainingSec = Math.ceil((attemptState.lockoutUntilMs - now) / 1000);
    return {
      status: 429,
      body: {
        ok: false,
        error: `تم إيقاف المحاولة مؤقتاً لمدة ${remainingSec} ثانية لتجاوز عدد المحاولات المسموح.`,
      },
    };
  }

  const accounts = loadStudentAccountsMap(runtimeDir);
  const record = accounts[email];
  if (!record) {
    return {
      status: 401,
      body: {
        ok: false,
        needsOtpVerification: true,
        error:
          'هذا الحساب غير محفوظ بعد على السيرفر — يرجى تأكيد بريدك الإلكتروني مرة واحدة (عبر نسيت كلمة المرور أو إنشاء حساب) لتفعيل الدخول الآمن.',
      },
    };
  }

  if (!verifyStudentPasswordScrypt(rawPassword, record)) {
    const nextRate = evaluateAttemptRateLimit(
      attemptState.failedAttempts,
      attemptState.lockoutUntilMs,
      now,
      5
    );
    attemptMap[attemptKey] = {
      failedAttempts: nextRate.nextFailedAttempts,
      lockoutUntilMs: nextRate.nextLockedUntilMs,
    };
    saveOtpAttemptMap(attemptMap, runtimeDir);
    return {
      status: nextRate.isLocked ? 429 : 401,
      body: {
        ok: false,
        error: nextRate.isLocked
          ? nextRate.errorAr
          : 'كلمة المرور غير صحيحة لهذا البريد الإلكتروني.',
      },
    };
  }

  delete attemptMap[attemptKey];
  saveOtpAttemptMap(attemptMap, runtimeDir);

  const boundDeviceId = record.deviceId || buildStableStudentDeviceId(email);
  const session = signStudentSessionToken({
    email: record.email,
    name: record.name,
    room: record.room,
    deviceId: boundDeviceId,
    runtimeDir,
    envSecret: params.envSecret,
    envPasscode: params.envPasscode,
    nowMs: now,
  });

  return {
    status: 200,
    body: {
      ok: true,
      email: record.email,
      name: record.name,
      room: record.room,
      deviceId: boundDeviceId,
      token: session.token,
      expiresAt: session.expiresAt,
    },
  };
}
