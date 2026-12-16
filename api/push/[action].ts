import webpush from 'web-push';
import { applySecurityHeaders } from '../../src/server/securityHeaders.ts';
import { loadPushSubscriptions } from '../../src/server/ordersStore.ts';
import {
  ensureVapidConfigured,
  mergeIncomingSubscriptionsList,
} from '../../src/server/pushService.ts';
import {
  pullSharedSnapshotToDisk,
  pushDiskSnapshotToSharedKv,
} from '../../src/server/sharedKvStore.ts';

interface ServerlessRequest {
  method?: string;
  url?: string;
  query?: Record<string, string | string[] | undefined>;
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

  if (req.method === 'GET' && action === 'vapid-public-key') {
    const keys = ensureVapidConfigured();
    res.status(200).json({ publicKey: keys.publicKey });
    return;
  }

  if (req.method === 'POST' && action === 'subscribe') {
    try {
      await pullSharedSnapshotToDisk();
      const body = parseBody(req.body);
      const sub = body.subscription as webpush.PushSubscription | undefined;
      const subs = Array.isArray(body.subscriptions) ? body.subscriptions : [];
      const listToMerge = sub ? [sub, ...subs] : subs;
      if (listToMerge.length === 0) {
        res.status(400).json({ error: 'Invalid subscription' });
        return;
      }
      const merged = mergeIncomingSubscriptionsList(listToMerge);
      await pushDiskSnapshotToSharedKv();
      res.status(200).json({ ok: true, totalSubscriptions: merged.length });
    } catch {
      res.status(400).json({ error: 'Invalid subscription payload' });
    }
    return;
  }

  if (req.method === 'POST' && action === 'test-background') {
    try {
      await pullSharedSnapshotToDisk();
      ensureVapidConfigured();
      const body = parseBody(req.body);
      const sub = body.subscription as webpush.PushSubscription | undefined;
      const subs = Array.isArray(body.subscriptions) ? body.subscriptions : [];
      const locked = Boolean(body.locked);
      const delayMs = Math.max(0, Math.min(4000, Number(body.delayMs) || 1500));

      mergeIncomingSubscriptionsList(sub ? [sub, ...subs] : subs);
      await pushDiskSnapshotToSharedKv();
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      const payload = JSON.stringify({
        locked,
        title: locked
          ? '🔒 تنبيه من المشرف: تم قفل الطلبات'
          : '🔓 تنبيه من المشرف: تم فتح الطلبات الآن',
        body: locked
          ? 'المشرف قفل استقبال الطلبات الحالية.'
          : 'المشرف فتح الطلبات دلوقتي — تقدر تسجل طلبك فوراً!',
        timestamp: Date.now(),
      });

      const targets = sub && sub.endpoint ? [sub] : loadPushSubscriptions();
      await Promise.all(
        targets.map((targetSub) =>
          webpush
            .sendNotification(targetSub, payload, { urgency: 'high', TTL: 86400 })
            .catch(() => {})
        )
      );

      res.status(200).json({ ok: true, scheduledInMs: delayMs });
    } catch {
      res.status(400).json({ error: 'Invalid push test request' });
    }
    return;
  }

  res.status(404).json({ error: 'Endpoint not found' });
}
