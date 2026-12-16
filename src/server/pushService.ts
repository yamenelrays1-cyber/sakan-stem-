import webpush from 'web-push';
import type { SessionStatus } from '../types/orders.ts';
import {
  loadPushSubscriptions,
  loadVapidKeysFromDisk,
  savePushSubscriptions,
  saveVapidKeysToDisk,
} from './ordersStore.ts';

let configuredVapid: { publicKey: string; privateKey: string } | null = null;

export function ensureVapidConfigured(): { publicKey: string; privateKey: string } {
  if (!configuredVapid) {
    const envPublic = (process.env.VAPID_PUBLIC_KEY || '').trim();
    const envPrivate = (process.env.VAPID_PRIVATE_KEY || '').trim();
    if (envPublic && envPrivate) {
      configuredVapid = { publicKey: envPublic, privateKey: envPrivate };
    } else {
      const fromDisk = loadVapidKeysFromDisk();
      if (fromDisk) {
        configuredVapid = fromDisk;
      } else {
        configuredVapid = webpush.generateVAPIDKeys();
        saveVapidKeysToDisk(configuredVapid);
      }
    }
  }

  const vapidSubject =
    (process.env.VAPID_SUBJECT || '').trim() || 'mailto:yamenelrays1@gmail.com';
  try {
    webpush.setVapidDetails(
      vapidSubject,
      configuredVapid.publicKey,
      configuredVapid.privateKey
    );
  } catch {
    // ignore VAPID configuration errors
  }

  return configuredVapid;
}

export function mergeIncomingSubscriptionsList(rawList: unknown[]): webpush.PushSubscription[] {
  const existing = loadPushSubscriptions();
  let changed = false;

  for (const item of rawList) {
    const sub = item as webpush.PushSubscription | undefined;
    if (sub && typeof sub.endpoint === 'string' && sub.endpoint.startsWith('http') && sub.keys) {
      const idx = existing.findIndex((s) => s.endpoint === sub.endpoint);
      if (idx >= 0) {
        existing[idx] = sub;
      } else {
        existing.push(sub);
      }
      changed = true;
    }
  }

  if (changed) {
    savePushSubscriptions(existing);
  }
  return existing;
}

export async function broadcastWebPushStatusNotification(
  locked: boolean,
  excludeEndpoint?: string,
  customSessionStatus?: SessionStatus
): Promise<number> {
  ensureVapidConfigured();
  const subscriptions = loadPushSubscriptions();
  if (subscriptions.length === 0) return 0;

  const activeStatus = customSessionStatus || (locked ? 'sent' : 'open');
  const title =
    activeStatus === 'arrived'
      ? '🎉 الطلب وصل السكن دلوقتي!'
      : activeStatus === 'open'
        ? '🟢 تم فتح طلب جديد في السكن!'
        : '🛵 الطلب اتبعت للمطعم (تم قفل التعديل)';
  const body =
    activeStatus === 'arrived'
      ? 'الأوردر وصل السكن — انزل استلم طلبك من المشرف!'
      : activeStatus === 'open'
        ? 'المشرف فتح جلسة طلب جديدة — تقدر تسجل طلبك فوراً!'
        : 'المشرف بعت الطلب للمطعم وقفل التعديل والإضافة.';

  const payload = JSON.stringify({
    locked,
    sessionStatus: activeStatus,
    title,
    body,
    timestamp: Date.now(),
  });

  const validSubs: webpush.PushSubscription[] = [];
  await Promise.all(
    subscriptions.map(async (sub) => {
      if (excludeEndpoint && sub.endpoint === excludeEndpoint) {
        validSubs.push(sub);
        return;
      }
      try {
        await webpush.sendNotification(sub, payload, {
          urgency: 'high',
          TTL: 86400,
          timeout: 3000,
        });
        validSubs.push(sub);
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode !== 404 && statusCode !== 410) {
          validSubs.push(sub);
        }
      }
    })
  );

  savePushSubscriptions(validSubs);
  return validSubs.length;
}
