import { applySecurityHeaders } from '../../src/server/securityHeaders.ts';
import { handleVerifyOtpRequest } from '../../src/server/otpService.ts';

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
    const result = await handleVerifyOtpRequest({ body: parseBody(req.body) });
    res.status(result.status).json(result.body);
  } catch {
    res.status(400).json({ ok: false, error: 'طلب غير صالح' });
  }
}
