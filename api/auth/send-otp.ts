import { applySecurityHeaders } from '../../src/server/securityHeaders.ts';
import { handleSendOtpRequest } from '../../src/server/otpService.ts';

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

    const result = await handleSendOtpRequest({
      body: rawBody,
      headers: req.headers,
    });
    res.status(result.status).json(result.body);
  } catch {
    res.status(400).json({ ok: false, emailSent: false, error: 'طلب غير صالح.' });
  }
}
