import { applySecurityHeaders } from '../../src/server/securityHeaders.ts';
import {
  evaluateAttemptRateLimit,
  sanitizeTextInput,
} from '../../src/utils/emailOtpService.ts';
import {
  loadOtpAttemptMap,
  loadOtpStoreMap,
  saveOtpAttemptMap,
  saveOtpStoreMap,
} from '../../src/server/ordersStore.ts';

interface ServerlessRequest {
  method?: string;
  body?: Record<string, unknown> | string | Buffer;
}

interface ServerlessResponse {
  status: (code: number) => ServerlessResponse;
  json: (payload: unknown) => void;
  setHeader: (name: string, value: string) => void;
  end: () => void;
}

function parseBody(raw: ServerlessRequest['body']): Record<string, unknown> {
  if (typeof raw === 'string') {
    return (JSON.parse(raw || '{}') as Record<string, unknown>) || {};
  }
  if (Buffer.isBuffer(raw)) {
    return (JSON.parse(raw.toString('utf8') || '{}') as Record<string, unknown>) || {};
  }
  return raw && typeof raw === 'object' ? raw : {};
}

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  applySecurityHeaders((n, v) => res.setHeader(n, v));
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  try {
    const body = parseBody(req.body);
    const email = sanitizeTextInput(String(body.email || ''), 120).toLowerCase();
    const code = sanitizeTextInput(String(body.code || ''), 10);

    if (!email || !code) {
      res.status(400).json({ ok: false, error: 'بيانات التحقق غير مكتملة' });
      return;
    }

    const now = Date.now();
    const attemptMap = loadOtpAttemptMap();
    const attemptState = attemptMap[email] || { failedAttempts: 0, lockoutUntilMs: 0 };
    if (attemptState.lockoutUntilMs > now) {
      const remainingSec = Math.ceil((attemptState.lockoutUntilMs - now) / 1000);
      res.status(429).json({
        ok: false,
        error: `تم إيقاف المحاولة مؤقتاً بعد عدة محاولات خاطئة. يرجى الانتظار ${remainingSec} ثانية.`,
      });
      return;
    }

    const otpStore = loadOtpStoreMap();
    const record = otpStore[email];
    if (!record) {
      res.status(400).json({ ok: false, error: 'لم يتم العثور على كود نشط — اضغط إعادة إرسال الكود' });
      return;
    }

    if (now > record.expiresAt) {
      delete otpStore[email];
      saveOtpStoreMap(otpStore);
      res.status(400).json({ ok: false, error: 'انتهت صلاحية كود التحقق (15 دقيقة) — اضغط إعادة إرسال الكود' });
      return;
    }

    if (record.code !== code) {
      const nextRate = evaluateAttemptRateLimit(
        attemptState.failedAttempts,
        attemptState.lockoutUntilMs,
        now
      );
      attemptMap[email] = {
        failedAttempts: nextRate.nextFailedAttempts,
        lockoutUntilMs: nextRate.nextLockedUntilMs,
      };
      saveOtpAttemptMap(attemptMap);
      res.status(nextRate.isLocked ? 429 : 400).json({
        ok: false,
        error: nextRate.errorAr || 'رمز التحقق غير صحيح',
      });
      return;
    }

    delete otpStore[email];
    delete attemptMap[email];
    saveOtpStoreMap(otpStore);
    saveOtpAttemptMap(attemptMap);
    res.status(200).json({
      ok: true,
      verified: true,
      email: record.email,
      name: record.name,
      room: record.room,
    });
  } catch {
    res.status(400).json({ ok: false, error: 'طلب غير صالح' });
  }
}
