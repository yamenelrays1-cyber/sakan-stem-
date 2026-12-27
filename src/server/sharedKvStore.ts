import type webpush from 'web-push';
import {
  loadFullAppState,
  loadPushSubscriptions,
  loadStudentAccountsMap,
  savePersistedClearEpoch,
  savePersistedDeletedIds,
  savePersistedDeliveryState,
  savePersistedLockState,
  savePersistedOrders,
  savePersistedSessionStatus,
  savePersistedSyrianMenuState,
  savePersistedVodafoneCashState,
  savePushSubscriptions,
  saveStudentAccountsMap,
  type PersistedAppState,
  type StoredStudentAccountRecord,
} from './ordersStore.ts';
import { DEFAULT_RUNTIME_DATA_DIR } from './supervisorAuth.ts';

const SHARED_SNAPSHOT_KEY = 'sakan:shared:snapshot:v1';
const SHARED_STUDENT_ACCOUNTS_KEY = 'sakan:shared:student-accounts:v1';

interface SharedKvConfig {
  url: string;
  token: string;
}

export interface SharedAppSnapshot {
  orders: PersistedAppState['orders'];
  ordersUpdatedAt: number;
  hasPersistedOrdersMutation: boolean;
  sessionStatus: PersistedAppState['sessionStatus'];
  isOrdersLocked: boolean;
  sessionStatusUpdatedAt: number;
  isDeliveryEnabled: boolean;
  deliveryFee: number;
  deliveryUpdatedAt: number;
  isSyrianMenuEnabled: boolean;
  syrianMenuUpdatedAt: number;
  vodafoneCashNumber?: string;
  vodafoneCashName?: string;
  vodafoneCashUpdatedAt?: number;
  lastClearedAtMs: number;
  deletedOrderIds?: string[];
  subscriptions?: webpush.PushSubscription[];
}

const OPTIONAL_KV_URL_KEYS = [
  ['KV', 'REST', 'API', 'URL'].join('_'),
  ['UPSTASH', 'REDIS', 'REST', 'URL'].join('_'),
  ['REDIS', 'REST', 'URL'].join('_'),
];

const OPTIONAL_KV_TOKEN_KEYS = [
  ['KV', 'REST', 'API', 'TOKEN'].join('_'),
  ['UPSTASH', 'REDIS', 'REST', 'TOKEN'].join('_'),
  ['REDIS', 'REST', 'TOKEN'].join('_'),
];

function readOptionalProcessEnv(keys: readonly string[]): string {
  const envMap = process.env as Record<string, string | undefined>;
  for (const key of keys) {
    const val = envMap[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

export function getSharedKvConfig(): SharedKvConfig | null {
  const url = readOptionalProcessEnv(OPTIONAL_KV_URL_KEYS).replace(/\/+$/, '');
  const token = readOptionalProcessEnv(OPTIONAL_KV_TOKEN_KEYS);
  if (!url || !token) return null;
  return { url, token };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 2500
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function pullSharedSnapshotToDisk(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const cfg = getSharedKvConfig();
  if (!cfg) return false;

  try {
    const res = await fetchWithTimeout(
      `${cfg.url}/get/${encodeURIComponent(SHARED_SNAPSHOT_KEY)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
        },
      }
    );
    if (!res.ok) return false;
    const payload = (await res.json()) as { result?: string | null };
    if (!payload || typeof payload.result !== 'string' || !payload.result.trim()) {
      return false;
    }

    const remote = JSON.parse(payload.result) as Partial<SharedAppSnapshot>;
    if (!remote || typeof remote !== 'object') return false;

    const local = loadFullAppState(runtimeDir);

    const remoteClearedAt =
      Number.isFinite(Number(remote.lastClearedAtMs)) && Number(remote.lastClearedAtMs) > 0
        ? Number(remote.lastClearedAtMs)
        : 0;
    const isRemoteNewClear = remoteClearedAt > local.lastClearedAtMs;
    if (isRemoteNewClear) {
      savePersistedClearEpoch(remoteClearedAt, runtimeDir);
    }

    const remoteDeletedIds = Array.isArray(remote.deletedOrderIds)
      ? remote.deletedOrderIds.map(String).filter(Boolean)
      : [];
    const nextDeletedIds = isRemoteNewClear
      ? remoteDeletedIds
      : Array.from(new Set([...local.deletedOrderIds, ...remoteDeletedIds])).slice(-500);
    if (remoteDeletedIds.length > 0 || isRemoteNewClear) {
      savePersistedDeletedIds(nextDeletedIds, runtimeDir);
    }
    const deletedSet = new Set(nextDeletedIds);

    const remoteOrdersUpdatedAt =
      Number.isFinite(Number(remote.ordersUpdatedAt)) && Number(remote.ordersUpdatedAt) > 0
        ? Number(remote.ordersUpdatedAt)
        : 0;

    if (
      remote.hasPersistedOrdersMutation &&
      Array.isArray(remote.orders) &&
      (remoteOrdersUpdatedAt > local.ordersUpdatedAt ||
        isRemoteNewClear ||
        !local.hasPersistedOrdersMutation)
    ) {
      savePersistedOrders(
        remote.orders.filter((o) => !deletedSet.has(o.id)),
        runtimeDir,
        Math.max(remoteOrdersUpdatedAt, remoteClearedAt)
      );
    }

    const remoteSessionTs =
      Number.isFinite(Number(remote.sessionStatusUpdatedAt)) &&
      Number(remote.sessionStatusUpdatedAt) > 0
        ? Number(remote.sessionStatusUpdatedAt)
        : 0;
    if (remoteSessionTs > local.sessionStatusUpdatedAt) {
      const nextStatus =
        remote.sessionStatus === 'sent' || remote.sessionStatus === 'arrived'
          ? remote.sessionStatus
          : 'open';
      const nextLocked = nextStatus !== 'open' ? true : Boolean(remote.isOrdersLocked);
      savePersistedSessionStatus(nextStatus, runtimeDir, remoteSessionTs);
      savePersistedLockState(nextLocked, runtimeDir, remoteSessionTs);
    }

    const remoteDeliveryTs =
      Number.isFinite(Number(remote.deliveryUpdatedAt)) && Number(remote.deliveryUpdatedAt) > 0
        ? Number(remote.deliveryUpdatedAt)
        : 0;
    if (remoteDeliveryTs > local.deliveryUpdatedAt) {
      const fee = Math.max(0, Math.round((Number(remote.deliveryFee) || 0) * 100) / 100);
      savePersistedDeliveryState(
        Boolean(remote.isDeliveryEnabled),
        fee,
        remoteDeliveryTs,
        runtimeDir
      );
    }

    const remoteSyrianTs =
      Number.isFinite(Number(remote.syrianMenuUpdatedAt)) &&
      Number(remote.syrianMenuUpdatedAt) > 0
        ? Number(remote.syrianMenuUpdatedAt)
        : 0;
    if (remoteSyrianTs > local.syrianMenuUpdatedAt) {
      savePersistedSyrianMenuState(
        Boolean(remote.isSyrianMenuEnabled),
        remoteSyrianTs,
        runtimeDir
      );
    }

    const remoteVodafoneTs =
      Number.isFinite(Number(remote.vodafoneCashUpdatedAt)) &&
      Number(remote.vodafoneCashUpdatedAt) > 0
        ? Number(remote.vodafoneCashUpdatedAt)
        : 0;
    if (remoteVodafoneTs > local.vodafoneCashUpdatedAt) {
      savePersistedVodafoneCashState(
        String(remote.vodafoneCashNumber || ''),
        String(remote.vodafoneCashName || ''),
        remoteVodafoneTs,
        runtimeDir
      );
    }

    if (Array.isArray(remote.subscriptions) && remote.subscriptions.length > 0) {
      const localSubs = loadPushSubscriptions(runtimeDir);
      const map = new Map<string, webpush.PushSubscription>();
      for (const s of localSubs) {
        if (s && typeof s.endpoint === 'string') map.set(s.endpoint, s);
      }
      for (const s of remote.subscriptions) {
        if (s && typeof s.endpoint === 'string' && !map.has(s.endpoint)) {
          map.set(s.endpoint, s);
        }
      }
      savePushSubscriptions(Array.from(map.values()), runtimeDir);
    }

    return true;
  } catch {
    return false;
  }
}

export async function pushDiskSnapshotToSharedKv(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const cfg = getSharedKvConfig();
  if (!cfg) return false;

  try {
    const state = loadFullAppState(runtimeDir);
    const subscriptions = loadPushSubscriptions(runtimeDir);
    const snapshot: SharedAppSnapshot = {
      orders: state.orders,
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
      subscriptions,
    };

    const res = await fetchWithTimeout(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SET', SHARED_SNAPSHOT_KEY, JSON.stringify(snapshot)]),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function pullStudentAccountsFromKv(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const cfg = getSharedKvConfig();
  if (!cfg) return false;

  try {
    const res = await fetchWithTimeout(
      `${cfg.url}/get/${encodeURIComponent(SHARED_STUDENT_ACCOUNTS_KEY)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
        },
      }
    );
    if (!res.ok) return false;
    const payload = (await res.json()) as { result?: string | null };
    if (!payload || typeof payload.result !== 'string' || !payload.result.trim()) {
      return false;
    }

    const remote = JSON.parse(payload.result) as Record<string, StoredStudentAccountRecord>;
    if (!remote || typeof remote !== 'object' || Array.isArray(remote)) return false;

    const local = loadStudentAccountsMap(runtimeDir);
    const merged: Record<string, StoredStudentAccountRecord> = { ...local };
    for (const [email, rec] of Object.entries(remote)) {
      if (
        !rec ||
        typeof rec !== 'object' ||
        typeof rec.email !== 'string' ||
        typeof rec.salt !== 'string' ||
        typeof rec.hash !== 'string'
      ) {
        continue;
      }
      const existing = merged[email];
      if (!existing || (Number(rec.updatedAt) || 0) >= (Number(existing.updatedAt) || 0)) {
        merged[email] = rec;
      }
    }
    saveStudentAccountsMap(merged, runtimeDir);
    return true;
  } catch {
    return false;
  }
}

export async function pushStudentAccountsToKv(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const cfg = getSharedKvConfig();
  if (!cfg) return false;

  try {
    const accounts = loadStudentAccountsMap(runtimeDir);
    const res = await fetchWithTimeout(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SET', SHARED_STUDENT_ACCOUNTS_KEY, JSON.stringify(accounts)]),
    });
    return res.ok;
  } catch {
    return false;
  }
}
