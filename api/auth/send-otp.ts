import { applySecurityHeaders } from '../../src/server/securityHeaders.ts';
import { OTP_EXPIRY_MS, OTP_RESEND_COOLDOWN_SECONDS, sanitizeTextInput, validateEmailInput } from '../../src/utils/emailOtpService.ts';
import { loadOtpStoreMap, saveOtpStoreMap } from '../../src/server/ordersStore.ts';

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

const DEFAULT_EMAILJS_SERVICE_ID = 'service_740ewfp';
const DEFAULT_EMAILJS_TEMPLATE_ID = 'template_dzloey5';
const DEFAULT_EMAILJS_PUBLIC_KEY = '_SN178QkGFdMU8a4u';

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
    const rawBody =
      typeof req.body === 'string'
        ? (JSON.parse(req.body || '{}') as Record<string, unknown>)
        : req.body || {};

    const emailCheck = validateEmailInput(String(rawBody.email || ''));
    if (!emailCheck.valid) {
      res.status(400).json({ ok: false, error: emailCheck.errorAr || 'يرجى إدخال بريد إلكتروني صحيح.' });
      return;
    }

    const email = emailCheck.sanitized;
    const name = sanitizeTextInput(String(rawBody.name || ''), 60);
    const room = sanitizeTextInput(String(rawBody.room || ''), 30);

    const otpStore = loadOtpStoreMap();
    const existing = otpStore[email];
    const now = Date.now();
    if (existing && now - existing.lastSentAt < OTP_RESEND_COOLDOWN_SECONDS * 1000) {
      const remainingSec = Math.ceil(
        (OTP_RESEND_COOLDOWN_SECONDS * 1000 - (now - existing.lastSentAt)) / 1000
      );
      res.status(429).json({
        ok: false,
        error: `يرجى الانتظار ${remainingSec} ثانية قبل طلب إرسال كود جديد.`,
        cooldownRemainingSeconds: remainingSec,
      });
      return;
    }

    const requestedCode = String(rawBody.code || rawBody.passcode || '').trim();
    const code = /^\d{6}$/.test(requestedCode)
      ? requestedCode
      : Math.floor(100000 + Math.random() * 900000).toString();
    const requestedExpiresAt = Number(rawBody.expiresAt);
    const expiresAt =
      Number.isFinite(requestedExpiresAt) && requestedExpiresAt > now
        ? requestedExpiresAt
        : now + OTP_EXPIRY_MS;
    const time =
      String(rawBody.time || '').trim() ||
      new Date(expiresAt).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
      });
    const sendViaServerProxy = Boolean(rawBody.sendViaServerProxy);

    if (sendViaServerProxy) {
      const serviceId =
        (process.env.VITE_EMAILJS_SERVICE_ID || process.env.EMAILJS_SERVICE_ID || '').trim() ||
        DEFAULT_EMAILJS_SERVICE_ID;
      const templateId =
        (process.env.VITE_EMAILJS_TEMPLATE_ID || process.env.EMAILJS_TEMPLATE_ID || '').trim() ||
        DEFAULT_EMAILJS_TEMPLATE_ID;
      const publicKey =
        (process.env.VITE_EMAILJS_PUBLIC_KEY || process.env.EMAILJS_PUBLIC_KEY || '').trim() ||
        DEFAULT_EMAILJS_PUBLIC_KEY;

      const hostHeader = Array.isArray(req.headers?.host)
        ? req.headers?.host[0]
        : req.headers?.host;
      const originHeader = Array.isArray(req.headers?.origin)
        ? req.headers?.origin[0]
        : req.headers?.origin;
      const effectiveOrigin =
        originHeader || (hostHeader ? `https://${hostHeader}` : 'https://localhost');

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
        res.status(emailJsResponse.status >= 400 ? emailJsResponse.status : 502).json({
          ok: false,
          emailSent: false,
          status: emailJsResponse.status,
          error: responseText || 'فشل إرسال البريد عبر EmailJS.',
        });
        return;
      }
    }

    otpStore[email] = {
      code,
      email,
      name,
      room,
      expiresAt,
      lastSentAt: now,
    };
    saveOtpStoreMap(otpStore);

    res.status(200).json({
      ok: true,
      emailSent: true,
      provider: sendViaServerProxy ? 'emailjs-proxy' : 'emailjs',
      email,
      expiresAt,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unexpected error';
    res.status(502).json({
      ok: false,
      emailSent: false,
      error: `تعذر الاتصال بخدمة EmailJS عبر الخادم (${msg}).`,
    });
  }
}
