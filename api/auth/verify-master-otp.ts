import crypto from 'node:crypto';

interface ServerlessRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: Record<string, unknown> | string;
}

interface ServerlessResponse {
  status: (code: number) => ServerlessResponse;
  json: (payload: unknown) => void;
  setHeader: (name: string, value: string) => void;
  end: () => void;
}

const attemptMap = new Map<string, { failedAttempts: number; lockoutUntilMs: number }>();

function timingSafeSixDigitEqual(candidate: string, target: string): boolean {
  const bufA = Buffer.from(candidate, 'utf8');
  const bufB = Buffer.from(target, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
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
    const rawBody =
      typeof req.body === 'string'
        ? (JSON.parse(req.body) as Record<string, unknown>)
        : req.body || {};

    const rawCode = String(rawBody.code || '').trim();
    const forwardedFor = req.headers?.['x-forwarded-for'];
    const clientIp =
      (Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor)?.split(',')[0]?.trim() ||
      'unknown';

    const now = Date.now();
    const state = attemptMap.get(clientIp) || { failedAttempts: 0, lockoutUntilMs: 0 };
    if (state.lockoutUntilMs > now) {
      const rem = Math.max(1, Math.ceil((state.lockoutUntilMs - now) / 1000));
      res.status(429).json({
        ok: false,
        verified: false,
        error: `تم إيقاف المحاولة مؤقتاً لمدة ${rem} ثانية لتجاوز الحد المسموح من المحاولات الخاطئة.`,
      });
      return;
    }

    const envMasterOtp = String(process.env.OWNER_MASTER_OTP || '').trim();
    const isMatched =
      /^\d{6}$/.test(rawCode) &&
      /^\d{6}$/.test(envMasterOtp) &&
      timingSafeSixDigitEqual(rawCode, envMasterOtp);

    if (!isMatched) {
      const nextFailed = (state.lockoutUntilMs > 0 && state.lockoutUntilMs <= now ? 0 : state.failedAttempts) + 1;
      const lockedUntilMs = nextFailed >= 10 ? now + 60_000 : 0;
      attemptMap.set(clientIp, { failedAttempts: nextFailed, lockoutUntilMs: lockedUntilMs });
      res.status(lockedUntilMs > 0 ? 429 : 400).json({
        ok: false,
        verified: false,
        error: 'رمز التحقق غير صحيح — يرجى إدخال الكود المكون من 6 أرقام المرسل لبريدك',
      });
      return;
    }

    attemptMap.delete(clientIp);
    res.status(200).json({ ok: true, verified: true });
  } catch {
    res.status(400).json({ ok: false, verified: false, error: 'طلب غير صالح' });
  }
}
