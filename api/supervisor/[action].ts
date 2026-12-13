import { applySecurityHeaders } from '../../src/server/securityHeaders.ts';
import {
  getSupervisorConfigStatus,
  setupInitialSupervisorPasscode,
  verifySupervisorPasscodeLogin,
} from '../../src/server/supervisorAuth.ts';
import { extractClientIp } from '../../src/server/ordersHandler.ts';

interface ServerlessRequest {
  method?: string;
  url?: string;
  query?: Record<string, string | string[] | undefined>;
  headers?: Record<string, string | string[] | undefined>;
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

function resolveAction(req: ServerlessRequest): string {
  const q = req.query?.action;
  const fromQ = Array.isArray(q) ? q[0] : q;
  if (typeof fromQ === 'string' && fromQ.trim()) return fromQ.trim();
  const urlPath = (req.url || '').split('?')[0];
  const parts = urlPath.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  applySecurityHeaders((n, v) => res.setHeader(n, v));
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const action = resolveAction(req);

  if (req.method === 'GET' && action === 'status') {
    const status = getSupervisorConfigStatus();
    res.status(200).json({ ok: true, ...status });
    return;
  }

  if (req.method === 'POST' && action === 'setup') {
    try {
      const body = parseBody(req.body);
      const result = setupInitialSupervisorPasscode(String(body.passcode || ''));
      res.status(result.status).json({
        ok: result.ok,
        token: result.token,
        expiresAt: result.expiresAt,
        error: result.errorAr,
      });
    } catch {
      res.status(400).json({ ok: false, error: 'طلب غير صالح.' });
    }
    return;
  }

  if (req.method === 'POST' && action === 'login') {
    try {
      const body = parseBody(req.body);
      const clientIp = extractClientIp(req.headers);
      const result = verifySupervisorPasscodeLogin(String(body.passcode || ''), clientIp);
      res.status(result.status).json({
        ok: result.ok,
        token: result.token,
        expiresAt: result.expiresAt,
        needsSetup: result.needsSetup,
        error: result.errorAr,
      });
    } catch {
      res.status(400).json({ ok: false, error: 'طلب غير صالح.' });
    }
    return;
  }

  if (req.method === 'POST' && action === 'logout') {
    res.status(200).json({ ok: true });
    return;
  }

  res.status(404).json({ ok: false, error: 'Endpoint not found' });
}
