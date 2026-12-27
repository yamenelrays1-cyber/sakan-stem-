import crypto from 'node:crypto';
import { applySecurityHeaders } from '../../src/server/securityHeaders.ts';
import { sanitizeTextInput } from '../../src/utils/emailOtpService.ts';
import { signStudentSessionToken } from '../../src/server/supervisorAuth.ts';
import {
  loadOtpAttemptMap,
  loadOtpStoreMap,
  saveOtpAttemptMap,
  saveOtpStoreMap,
} from '../../src/server/ordersStore.ts';
import {
  pullOtpAttemptsFromKv,
  pullOtpStoreFromKv,
  pushOtpAttemptsToKv,
  pushOtpStoreToKv,
} from '../../src/server/sharedKvStore.ts';

interface ServerlessRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: Record<string, unknown> | string | Buffer;
}

interface ServerlessResponse {
  status: (code: number) => ServerlessResponse;
  json: (payload: unknown) => void;
  setHeader: (name: string, value: string) => void;
  end: () => void;
}

function normalizeSixDigits(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/^['"]|['"]$/g, '')
    .trim();
}

function timingSafeSixDigitEqual(candidate: string, target: string): boolean {
  const bufA = Buffer.from(candidate, 'utf8');
  const bufB = Buffer.from(target, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  applySecurityHeaders((n, v) => res.setHeader(n, v));
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, verified: false, error: 'Method Not Allowed' });
    return;
  }

  try {
    let rawBody: Record<string, unknown> = {};
    if (typeof req.body === 'string') {
      rawBody = (JSON.parse(req.body || '{}') as Record<string, unknown>) || {};
    } else if (Buffer.isBuffer(req.body)) {
      rawBody = (JSON.parse(req.body.toString('utf8') || '{}') as Record<string, unknown>) || {};
    } else if (req.body && typeof req.body === 'object') {
      rawBody = req.body;
    }

    const rawCode = normalizeSixDigits(rawBody.code);
    const forwardedHeader =
      req.headers?.['x-vercel-forwarded-for'] ||
      req.headers?.['x-forwarded-for'] ||
      req.headers?.['x-real-ip'];
    const clientIp =
      (Array.isArray(forwardedHeader) ? forwardedHeader[0] : forwardedHeader)
        ?.split(',')[0]
        ?.trim() || 'unknown';

    await Promise.all([pullOtpStoreFromKv(), pullOtpAttemptsFromKv()]);

    const now = Date.now();
    const ipKey = `master_otp_ip:${clientIp}`;
    const attemptMap = loadOtpAttemptMap();
    const state = attemptMap[ipKey] || { failedAttempts: 0, lockoutUntilMs: 0 };
    if (state.lockoutUntilMs > now) {
      const rem = Math.max(1, Math.ceil((state.lockoutUntilMs - now) / 1000));
      res.status(429).json({
        ok: false,
        verified: false,
        error: `تم إيقاف المحاولة مؤقتاً لمدة ${rem} ثانية لتجاوز الحد المسموح من المحاولات الخاطئة.`,
      });
      return;
    }

    const envMasterOtp = normalizeSixDigits(
      process.env.OWNER_MASTER_OTP || process.env.MASTER_OTP || ''
    );
    const isMatched =
      /^\d{6}$/.test(rawCode) &&
      /^\d{6}$/.test(envMasterOtp) &&
      timingSafeSixDigitEqual(rawCode, envMasterOtp);

    if (!isMatched) {
      const nextFailed =
        (state.lockoutUntilMs > 0 && state.lockoutUntilMs <= now ? 0 : state.failedAttempts) + 1;
      const lockedUntilMs = nextFailed >= 10 ? now + 60_000 : 0;
      attemptMap[ipKey] = { failedAttempts: nextFailed, lockoutUntilMs: lockedUntilMs };
      saveOtpAttemptMap(attemptMap);
      await pushOtpAttemptsToKv();
      res.status(lockedUntilMs > 0 ? 429 : 400).json({
        ok: false,
        verified: false,
        error: 'رمز التحقق غير صحيح — يرجى إدخال الكود المكون من 6 أرقام المرسل لبريدك',
      });
      return;
    }

    delete attemptMap[ipKey];
    const rawEmail = sanitizeTextInput(String(rawBody.email || ''), 120).toLowerCase();
    const otpStore = loadOtpStoreMap();
    if (rawEmail) {
      delete otpStore[rawEmail];
      delete attemptMap[rawEmail];
      saveOtpStoreMap(otpStore);
    }
    saveOtpAttemptMap(attemptMap);
    await Promise.all([pushOtpStoreToKv(), pushOtpAttemptsToKv()]);
    const rawDeviceId = sanitizeTextInput(String(rawBody.deviceId || ''), 160).trim();
    const rawName = sanitizeTextInput(String(rawBody.name || ''), 60).trim();
    const rawRoom = sanitizeTextInput(String(rawBody.room || ''), 30).trim();
    const studentSession = rawEmail
      ? signStudentSessionToken({
          email: rawEmail,
          name: rawName,
          room: rawRoom,
          deviceId: rawDeviceId || `master_${now}`,
          nowMs: now,
        })
      : null;

    res.status(200).json({
      ok: true,
      verified: true,
      ...(studentSession ? { token: studentSession.token, expiresAt: studentSession.expiresAt } : {}),
    });
  } catch {
    res.status(400).json({ ok: false, verified: false, error: 'طلب غير صالح' });
  }
}
