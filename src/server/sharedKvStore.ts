import Redis from 'ioredis';
import type webpush from 'web-push';
import {
  loadFullAppState,
  loadOtpAttemptMap,
  loadOtpStoreMap,
  loadPushSubscriptions,
  loadStudentAccountsMap,
  saveOtpAttemptMap,
  saveOtpStoreMap,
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
  type StoredOtpChallenge,
  type StoredStudentAccountRecord,
} from './ordersStore.ts';
import { DEFAULT_RUNTIME_DATA_DIR } from './supervisorAuth.ts';

const SHARED_SNAPSHOT_KEY = 'sakan:shared:snapshot:v1';
const SHARED_STUDENT_ACCOUNTS_KEY = 'sakan:shared:student-accounts:v1';
const SHARED_OTP_STORE_KEY = 'sakan:shared:otp-store:v1';
const SHARED_OTP_ATTEMPTS_KEY = 'sakan:shared:otp-attempts:v1';

interface SharedKvConfig {
  url: string;
  token: string;
}

export interface SharedKvClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<boolean>;
  del(key: string): Promise<boolean>;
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

const OPTIONAL_REDIS_URL_KEYS = [['REDIS', 'URL'].join('_')];

const KV_TIMEOUT_MS = 2500;

let singletonRedisClient: Redis | null = null;
let singletonRedisUrl = '';
let pendingRedisConnect: Promise<void> | null = null;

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

export function getSharedRedisUrl(): string | null {
  const raw = readOptionalProcessEnv(OPTIONAL_REDIS_URL_KEYS);
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export async function disconnectSharedRedisClient(): Promise<void> {
  const client = singletonRedisClient;
  singletonRedisClient = null;
  singletonRedisUrl = '';
  pendingRedisConnect = null;
  if (!client) return;
  try {
    await client.quit();
  } catch {
    try {
      client.disconnect();
    } catch {
      // ignore cleanup errors
    }
  }
}

function getOrCreateSingletonRedisClient(redisUrl: string): Redis {
  if (
    singletonRedisClient &&
    singletonRedisUrl === redisUrl &&
    singletonRedisClient.status !== 'end'
  ) {
    return singletonRedisClient;
  }

  if (singletonRedisClient) {
    try {
      singletonRedisClient.disconnect();
    } catch {
      // ignore cleanup errors
    }
    singletonRedisClient = null;
    singletonRedisUrl = '';
    pendingRedisConnect = null;
  }

  const client = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: KV_TIMEOUT_MS,
    commandTimeout: KV_TIMEOUT_MS,
    maxRetriesPerRequest: 1,
    enableReadyCheck: false,
    protocol: 2,
    disableClientInfo: true,
  });

  // Prevent unhandled 'error' events from crashing the Node process if Redis is unreachable.
  client.on('error', () => {});

  singletonRedisClient = client;
  singletonRedisUrl = redisUrl;
  return client;
}

async function ensureRedisConnected(client: Redis): Promise<void> {
  if (client.status === 'ready' || client.status === 'connect') return;
  if (pendingRedisConnect) {
    await pendingRedisConnect;
    return;
  }
  if (client.status === 'wait') {
    pendingRedisConnect = client.connect().finally(() => {
      pendingRedisConnect = null;
    });
    await pendingRedisConnect;
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = KV_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function createRestKvClient(cfg: SharedKvConfig): SharedKvClient {
  return {
    async get(key: string): Promise<string | null> {
      const res = await fetchWithTimeout(`${cfg.url}/get/${encodeURIComponent(key)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
        },
      });
      if (!res.ok) return null;
      const payload = (await res.json()) as { result?: string | null };
      if (!payload || typeof payload.result !== 'string' || !payload.result.trim()) {
        return null;
      }
      return payload.result;
    },
    async set(key: string, value: string): Promise<boolean> {
      const res = await fetchWithTimeout(cfg.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['SET', key, value]),
      });
      return res.ok;
    },
    async del(key: string): Promise<boolean> {
      const res = await fetchWithTimeout(cfg.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['DEL', key]),
      });
      return res.ok;
    },
  };
}

function createRedisKvClient(redisUrl: string): SharedKvClient {
  return {
    async get(key: string): Promise<string | null> {
      const client = getOrCreateSingletonRedisClient(redisUrl);
      await ensureRedisConnected(client);
      const val = await client.get(key);
      if (typeof val !== 'string' || !val.trim()) return null;
      return val;
    },
    async set(key: string, value: string): Promise<boolean> {
      const client = getOrCreateSingletonRedisClient(redisUrl);
      await ensureRedisConnected(client);
      const result = await client.set(key, value);
      return result === 'OK';
    },
    async del(key: string): Promise<boolean> {
      const client = getOrCreateSingletonRedisClient(redisUrl);
      await ensureRedisConnected(client);
      const deleted = await client.del(key);
      return deleted >= 0;
    },
  };
}

export function getSharedKvClient(): SharedKvClient | null {
  const restCfg = getSharedKvConfig();
  if (restCfg) {
    return createRestKvClient(restCfg);
  }
  const redisUrl = getSharedRedisUrl();
  if (redisUrl) {
    return createRedisKvClient(redisUrl);
  }
  return null;
}

export async function pullSharedSnapshotToDisk(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const kv = getSharedKvClient();
  if (!kv) return false;

  try {
    const raw = await kv.get(SHARED_SNAPSHOT_KEY);
    if (!raw) return false;

    const remote = JSON.parse(raw) as Partial<SharedAppSnapshot>;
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
  const kv = getSharedKvClient();
  if (!kv) return false;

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

    return await kv.set(SHARED_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    return false;
  }
}

export async function pullStudentAccountsFromKv(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const kv = getSharedKvClient();
  if (!kv) return false;

  try {
    const raw = await kv.get(SHARED_STUDENT_ACCOUNTS_KEY);
    if (!raw) return false;

    const remote = JSON.parse(raw) as Record<string, StoredStudentAccountRecord>;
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
  const kv = getSharedKvClient();
  if (!kv) return false;

  try {
    const accounts = loadStudentAccountsMap(runtimeDir);
    return await kv.set(SHARED_STUDENT_ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {
    return false;
  }
}

function pruneExpiredOtpChallenges(
  rawMap: Record<string, StoredOtpChallenge>,
  nowMs: number = Date.now()
): Record<string, StoredOtpChallenge> {
  const clean: Record<string, StoredOtpChallenge> = {};
  for (const [email, rec] of Object.entries(rawMap)) {
    if (!rec || typeof rec !== 'object') continue;
    const expiresAt = Number(rec.expiresAt);
    const hasHashOrCode =
      (typeof rec.codeHash === 'string' && rec.codeHash.length > 0) ||
      (typeof rec.code === 'string' && rec.code.length > 0);
    if (!hasHashOrCode || !Number.isFinite(expiresAt) || nowMs > expiresAt) {
      continue;
    }
    clean[email] = rec;
  }
  return clean;
}

function pruneStaleOtpAttempts(
  rawMap: Record<string, { failedAttempts: number; lockoutUntilMs: number }>,
  nowMs: number = Date.now()
): Record<string, { failedAttempts: number; lockoutUntilMs: number }> {
  const clean: Record<string, { failedAttempts: number; lockoutUntilMs: number }> = {};
  for (const [key, rec] of Object.entries(rawMap)) {
    if (!rec || typeof rec !== 'object') continue;
    const failedAttempts = Number(rec.failedAttempts) || 0;
    const lockoutUntilMs = Number(rec.lockoutUntilMs) || 0;
    if (lockoutUntilMs > 0 && lockoutUntilMs <= nowMs) {
      continue;
    }
    if (failedAttempts <= 0 && lockoutUntilMs <= nowMs) {
      continue;
    }
    clean[key] = { failedAttempts, lockoutUntilMs };
  }
  return clean;
}

export async function pullOtpStoreFromKv(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const kv = getSharedKvClient();
  if (!kv) return false;

  try {
    const raw = await kv.get(SHARED_OTP_STORE_KEY);
    if (!raw) return false;

    const remote = JSON.parse(raw) as Record<string, StoredOtpChallenge>;
    if (!remote || typeof remote !== 'object' || Array.isArray(remote)) return false;

    // KV is authoritative for OTP challenges so consumed/deleted codes cannot be resurrected
    const pruned = pruneExpiredOtpChallenges(remote);
    saveOtpStoreMap(pruned, runtimeDir);
    return true;
  } catch {
    return false;
  }
}

export async function pushOtpStoreToKv(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const kv = getSharedKvClient();
  if (!kv) return false;

  try {
    const pruned = pruneExpiredOtpChallenges(loadOtpStoreMap(runtimeDir));
    return await kv.set(SHARED_OTP_STORE_KEY, JSON.stringify(pruned));
  } catch {
    return false;
  }
}

export async function pullOtpAttemptsFromKv(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const kv = getSharedKvClient();
  if (!kv) return false;

  try {
    const raw = await kv.get(SHARED_OTP_ATTEMPTS_KEY);
    if (!raw) return false;

    const remote = JSON.parse(raw) as Record<
      string,
      { failedAttempts: number; lockoutUntilMs: number }
    >;
    if (!remote || typeof remote !== 'object' || Array.isArray(remote)) return false;

    const pruned = pruneStaleOtpAttempts(remote);
    saveOtpAttemptMap(pruned, runtimeDir);
    return true;
  } catch {
    return false;
  }
}

export async function pushOtpAttemptsToKv(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): Promise<boolean> {
  const kv = getSharedKvClient();
  if (!kv) return false;

  try {
    const pruned = pruneStaleOtpAttempts(loadOtpAttemptMap(runtimeDir));
    return await kv.set(SHARED_OTP_ATTEMPTS_KEY, JSON.stringify(pruned));
  } catch {
    return false;
  }
}

