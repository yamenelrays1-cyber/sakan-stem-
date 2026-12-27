import crypto from 'node:crypto';
import {
  OTP_EXPIRY_MS,
  OTP_RESEND_COOLDOWN_SECONDS,
  evaluateAttemptRateLimit,
  normalizeDormRoomInput,
  sanitizeTextInput,
  toEnglishDigits,
  validateEmailInput,
} from '../utils/emailOtpService.ts';
import {
  loadOtpAttemptMap,
  loadOtpStoreMap,
  saveOtpAttemptMap,
  saveOtpStoreMap,
} from './ordersStore.ts';
import { DEFAULT_RUNTIME_DATA_DIR, signStudentSessionToken } from './supervisorAuth.ts';
import {
  pullOtpAttemptsFromKv,
  pullOtpStoreFromKv,
  pushOtpAttemptsToKv,
  pushOtpStoreToKv,
} from './sharedKvStore.ts';

const DEFAULT_EMAILJS_SERVICE_ID = 'service_740ewfp';
const DEFAULT_EMAILJS_TEMPLATE_ID = 'template_dzloey5';
const DEFAULT_EMAILJS_PUBLIC_KEY = '_SN178QkGFdMU8a4u';

export interface OtpHandlerResult {
  status: number;
  body: Record<string, unknown>;
}

export function hashOtpChallenge(email: string, code: string): string {
  return crypto
    .createHash('sha256')
    .update(`sakan-otp-v1:${email.trim().toLowerCase()}:${code.trim()}`, 'utf8')
    .digest('hex');
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

export function generateServerOtpCode(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

export async function handleSendOtpRequest(params: {
  body: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  runtimeDir?: string;
  skipEmailDispatch?: boolean;
  onGeneratedForTest?: (code: string) => void;
}): Promise<OtpHandlerResult> {
  const runtimeDir = params.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const rawBody = params.body || {};

  const emailCheck = validateEmailInput(String(rawBody.email || ''));
  if (!emailCheck.valid) {
    return {
      status: 400,
      body: { ok: false, error: emailCheck.errorAr || 'يرجى إدخال بريد إلكتروني صحيح.' },
    };
  }

  const email = emailCheck.sanitized;
  const name = sanitizeTextInput(String(rawBody.name || ''), 60);
  const rawRoom = toEnglishDigits(String(rawBody.room || '')).trim();
  const room = normalizeDormRoomInput(rawRoom) || sanitizeTextInput(rawRoom, 30);

  await pullOtpStoreFromKv(runtimeDir);
  const otpStore = loadOtpStoreMap(runtimeDir);
  const existing = otpStore[email];
  const now = Date.now();
  if (existing && now - existing.lastSentAt < OTP_RESEND_COOLDOWN_SECONDS * 1000) {
    const remainingSec = Math.ceil(
      (OTP_RESEND_COOLDOWN_SECONDS * 1000 - (now - existing.lastSentAt)) / 1000
    );
    return {
      status: 429,
      body: {
        ok: false,
        error: `يرجى الانتظار ${remainingSec} ثانية قبل طلب إرسال كود جديد.`,
        cooldownRemainingSeconds: remainingSec,
      },
    };
  }

  // Strictly generate OTP code and expiry server-side (never accept client-supplied code/expiresAt)
  const code = generateServerOtpCode();
  const expiresAt = now + OTP_EXPIRY_MS;
  const time = new Date(expiresAt).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });

  if (!params.skipEmailDispatch) {
    const serviceId =
      (process.env.EMAILJS_SERVICE_ID || process.env.VITE_EMAILJS_SERVICE_ID || '').trim() ||
      DEFAULT_EMAILJS_SERVICE_ID;
    const templateId =
      (process.env.EMAILJS_TEMPLATE_ID || process.env.VITE_EMAILJS_TEMPLATE_ID || '').trim() ||
      DEFAULT_EMAILJS_TEMPLATE_ID;
    const publicKey =
      (process.env.EMAILJS_PUBLIC_KEY || process.env.VITE_EMAILJS_PUBLIC_KEY || '').trim() ||
      DEFAULT_EMAILJS_PUBLIC_KEY;

    const hostHeader = Array.isArray(params.headers?.host)
      ? params.headers?.host[0]
      : params.headers?.host;
    const originHeader = Array.isArray(params.headers?.origin)
      ? params.headers?.origin[0]
      : params.headers?.origin;
    const effectiveOrigin =
      originHeader || (hostHeader ? `https://${hostHeader}` : 'https://localhost');

    try {
      const emailJsResponse = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: effectiveOrigin,
          Referer: `${effectiveOrigin}/`,
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        },
        body: JSON.stringify({
          lib_version: '5.0.3',
          user_id: publicKey,
          service_id: serviceId,
          template_id: templateId,
          template_params: {
            email,
            passcode: code,
            time,
          },
        }),
      });

      const responseText = await emailJsResponse.text().catch(() => '');
      if (!emailJsResponse.ok) {
        return {
          status: emailJsResponse.status >= 400 ? emailJsResponse.status : 502,
          body: {
            ok: false,
            emailSent: false,
            status: emailJsResponse.status,
            error: responseText || 'تعذر إرسال رمز التحقق عبر EmailJS.',
          },
        };
      }
    } catch {
      return {
        status: 502,
        body: {
          ok: false,
          emailSent: false,
          error: 'تعذر الاتصال بخدمة EmailJS لإرسال كود التحقق — حاول مرة أخرى.',
        },
      };
    }
  } else if (params.onGeneratedForTest) {
    params.onGeneratedForTest(code);
  }

  otpStore[email] = {
    codeHash: hashOtpChallenge(email, code),
    email,
    name,
    room,
    expiresAt,
    lastSentAt: now,
  };
  saveOtpStoreMap(otpStore, runtimeDir);
  await pushOtpStoreToKv(runtimeDir);

  return {
    status: 200,
    body: {
      ok: true,
      emailSent: true,
      provider: 'emailjs-server',
      email,
      expiresAt,
      cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      subject: 'رمز التحقق من البريد — طلبات السكن STEM EL ARISH',
    },
  };
}

export async function handleVerifyOtpRequest(params: {
  body: Record<string, unknown>;
  runtimeDir?: string;
  envSecret?: string;
  envPasscode?: string;
}): Promise<OtpHandlerResult> {
  const runtimeDir = params.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const body = params.body || {};
  const email = sanitizeTextInput(String(body.email || ''), 120).toLowerCase();
  const code = toEnglishDigits(String(body.code || '')).trim();
  const requestedDeviceId = sanitizeTextInput(String(body.deviceId || ''), 160).trim();

  if (!email || !/^\d{6}$/.test(code)) {
    return {
      status: 400,
      body: { ok: false, error: 'بيانات التحقق غير مكتملة — يرجى إدخال كود من 6 أرقام.' },
    };
  }

  await Promise.all([pullOtpStoreFromKv(runtimeDir), pullOtpAttemptsFromKv(runtimeDir)]);

  const now = Date.now();
  const attemptMap = loadOtpAttemptMap(runtimeDir);
  const attemptState = attemptMap[email] || { failedAttempts: 0, lockoutUntilMs: 0 };
  if (attemptState.lockoutUntilMs > now) {
    const remainingSec = Math.ceil((attemptState.lockoutUntilMs - now) / 1000);
    return {
      status: 429,
      body: {
        ok: false,
        error: `تم إيقاف المحاولة مؤقتاً بعد عدة محاولات خاطئة. يرجى الانتظار ${remainingSec} ثانية.`,
      },
    };
  }

  const otpStore = loadOtpStoreMap(runtimeDir);
  const record = otpStore[email];
  if (!record) {
    return {
      status: 400,
      body: { ok: false, error: 'لم يتم العثور على كود نشط — اضغط إعادة إرسال الكود' },
    };
  }

  if (now > record.expiresAt) {
    delete otpStore[email];
    saveOtpStoreMap(otpStore, runtimeDir);
    await pushOtpStoreToKv(runtimeDir);
    return {
      status: 400,
      body: { ok: false, error: 'انتهت صلاحية كود التحقق (15 دقيقة) — اضغط إعادة إرسال الكود' },
    };
  }

  const candidateHash = hashOtpChallenge(email, code);
  const expectedHash =
    typeof record.codeHash === 'string' && record.codeHash.length === 64
      ? record.codeHash
      : typeof record.code === 'string'
        ? hashOtpChallenge(email, record.code)
        : '';

  if (!timingSafeHexEqual(candidateHash, expectedHash)) {
    const nextRate = evaluateAttemptRateLimit(
      attemptState.failedAttempts,
      attemptState.lockoutUntilMs,
      now
    );
    attemptMap[email] = {
      failedAttempts: nextRate.nextFailedAttempts,
      lockoutUntilMs: nextRate.nextLockedUntilMs,
    };
    saveOtpAttemptMap(attemptMap, runtimeDir);
    await pushOtpAttemptsToKv(runtimeDir);
    return {
      status: nextRate.isLocked ? 429 : 400,
      body: {
        ok: false,
        error: nextRate.errorAr || 'رمز التحقق غير صحيح',
      },
    };
  }

  delete otpStore[email];
  delete attemptMap[email];
  saveOtpStoreMap(otpStore, runtimeDir);
  saveOtpAttemptMap(attemptMap, runtimeDir);
  await Promise.all([pushOtpStoreToKv(runtimeDir), pushOtpAttemptsToKv(runtimeDir)]);

  const stableDeviceId =
    requestedDeviceId ||
    `stu_${crypto.createHash('sha256').update(email, 'utf8').digest('hex').slice(0, 16)}`;

  const session = signStudentSessionToken({
    email: record.email,
    name: record.name || sanitizeTextInput(String(body.name || ''), 60),
    room: record.room || normalizeDormRoomInput(String(body.room || '')),
    deviceId: stableDeviceId,
    runtimeDir,
    envSecret: params.envSecret,
    envPasscode: params.envPasscode,
    nowMs: now,
  });

  return {
    status: 200,
    body: {
      ok: true,
      verified: true,
      email: record.email,
      name: record.name,
      room: record.room,
      deviceId: stableDeviceId,
      token: session.token,
      expiresAt: session.expiresAt,
    },
  };
}
