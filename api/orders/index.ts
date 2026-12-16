import { applySecurityHeaders } from '../../src/server/securityHeaders.ts';
import {
  handleCreateOrderRequest,
  handleGetOrdersRequest,
} from '../../src/server/ordersHandler.ts';
import {
  pullSharedSnapshotToDisk,
  pushDiskSnapshotToSharedKv,
} from '../../src/server/sharedKvStore.ts';

interface ServerlessRequest {
  method?: string;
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

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  applySecurityHeaders((n, v) => res.setHeader(n, v));
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method === 'GET') {
    await pullSharedSnapshotToDisk();
    const result = handleGetOrdersRequest({
      query: req.query || {},
      headers: req.headers,
    });
    res.status(result.status).json(result.body);
    return;
  }

  if (req.method === 'POST') {
    try {
      await pullSharedSnapshotToDisk();
      const result = handleCreateOrderRequest({
        body: parseBody(req.body),
        headers: req.headers,
      });
      if (result.status >= 200 && result.status < 300) {
        await pushDiskSnapshotToSharedKv();
      }
      res.status(result.status).json(result.body);
    } catch {
      res.status(400).json({ error: 'بيانات الطلب غير صالحة.' });
    }
    return;
  }

  res.status(405).json({ error: 'Method Not Allowed' });
}
