import { applySecurityHeaders } from '../../src/server/securityHeaders.ts';
import { loadFullAppState, loadPushSubscriptions } from '../../src/server/ordersStore.ts';
import {
  broadcastWebPushStatusNotification,
  mergeIncomingSubscriptionsList,
} from '../../src/server/pushService.ts';
import {
  handleDeleteOrderRequest,
  handleOrderActionRequest,
  handlePatchOrderRequest,
} from '../../src/server/ordersHandler.ts';
import {
  pullSharedSnapshotToDisk,
  pushDiskSnapshotToSharedKv,
} from '../../src/server/sharedKvStore.ts';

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
  send: (body: string) => void;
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

function resolveActionParam(req: ServerlessRequest): string {
  const q = req.query?.action;
  const fromQuery = Array.isArray(q) ? q[0] : q;
  if (typeof fromQuery === 'string' && fromQuery.trim()) {
    return fromQuery.trim();
  }
  const urlPath = (req.url || '').split('?')[0];
  const parts = urlPath.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  applySecurityHeaders((n, v) => res.setHeader(n, v));

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const action = resolveActionParam(req);

  if (req.method === 'GET' && action === 'stream') {
    await pullSharedSnapshotToDisk();
    const state = loadFullAppState();
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache');
    res.setHeader('Connection', 'keep-alive');
    const payload =
      `retry: 15000\ndata: ${JSON.stringify({
        type: 'connected',
        ordersUpdatedAt: state.ordersUpdatedAt,
        hasPersistedOrdersMutation: state.hasPersistedOrdersMutation,
        sessionStatus: state.sessionStatus,
        isOrdersLocked: state.isOrdersLocked,
        sessionStatusUpdatedAt: state.sessionStatusUpdatedAt,
        isDeliveryEnabled: state.isDeliveryEnabled,
        deliveryFee: state.deliveryFee,
        deliveryUpdatedAt: state.deliveryUpdatedAt,
        isSyrianMenuEnabled: state.isSyrianMenuEnabled,
        syrianMenuUpdatedAt: state.syrianMenuUpdatedAt,
        vodafoneCashNumber: state.vodafoneCashNumber,
        vodafoneCashName: state.vodafoneCashName,
        vodafoneCashUpdatedAt: state.vodafoneCashUpdatedAt,
        lastClearedAtMs: state.lastClearedAtMs,
        deletedOrderIds: state.deletedOrderIds,
      })}\n\n`;
    res.status(200).send(payload);
    return;
  }

  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'PATCH') {
    try {
      await pullSharedSnapshotToDisk();
      const result = handlePatchOrderRequest({
        id: action,
        body: parseBody(req.body),
        headers: req.headers,
      });
      if (result.status >= 200 && result.status < 300) {
        await pushDiskSnapshotToSharedKv();
      }
      res.status(result.status).json(result.body);
    } catch {
      res.status(400).json({ error: 'بيانات التعديل غير صالحة.' });
    }
    return;
  }

  if (req.method === 'DELETE') {
    let body: Record<string, unknown> = {};
    try {
      body = parseBody(req.body);
    } catch {
      body = {};
    }
    await pullSharedSnapshotToDisk();
    const result = handleDeleteOrderRequest({
      id: action,
      query: req.query || {},
      body,
      headers: req.headers,
    });
    if (result.status >= 200 && result.status < 300) {
      await pushDiskSnapshotToSharedKv();
    }
    res.status(result.status).json(result.body);
    return;
  }

  if (req.method === 'POST') {
    try {
      await pullSharedSnapshotToDisk();
      const body = parseBody(req.body);
      if (Array.isArray(body.subscriptions)) {
        mergeIncomingSubscriptionsList(body.subscriptions);
      }

      let pushPromise: Promise<number> | null = null;
      const result = handleOrderActionRequest({
        action,
        body,
        headers: req.headers,
        options: {
          onBroadcastPush: (locked, excludeEndpoint, customStatus) => {
            pushPromise = broadcastWebPushStatusNotification(
              locked,
              excludeEndpoint,
              customStatus
            ).catch(() => 0);
          },
        },
      });

      if (result.status >= 200 && result.status < 300) {
        await pushDiskSnapshotToSharedKv();
      }

      if (pushPromise) {
        await Promise.race([
          pushPromise,
          new Promise<void>((resolve) => setTimeout(resolve, 1200)),
        ]);
      }

      if (result.status === 200 && (action === 'lock' || action === 'session-status')) {
        res.status(200).json({ ...result.body, notifiedCount: loadPushSubscriptions().length });
        return;
      }

      res.status(result.status).json(result.body);
    } catch {
      res.status(400).json({ error: 'طلب غير صالح.' });
    }
    return;
  }

  res.status(405).json({ error: 'Method Not Allowed' });
}
