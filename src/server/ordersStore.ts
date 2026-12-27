import fs from 'node:fs';
import path from 'node:path';
import type webpush from 'web-push';
import type { RoommateOrderItem, SessionStatus } from '../types/orders.ts';
import { DEFAULT_RUNTIME_DATA_DIR } from './supervisorAuth.ts';

export interface StoredOtpChallenge {
  codeHash?: string;
  code?: string;
  email: string;
  name: string;
  room: string;
  expiresAt: number;
  lastSentAt: number;
}

export interface StoredStudentAccountRecord {
  email: string;
  name: string;
  room: string;
  deviceId: string;
  salt: string;
  hash: string;
  updatedAt: number;
}

export interface PersistedAppState {
  orders: RoommateOrderItem[];
  ordersUpdatedAt: number;
  hasPersistedOrdersMutation: boolean;
  sessionStatus: SessionStatus;
  isOrdersLocked: boolean;
  sessionStatusUpdatedAt: number;
  isDeliveryEnabled: boolean;
  deliveryFee: number;
  deliveryUpdatedAt: number;
  isSyrianMenuEnabled: boolean;
  syrianMenuUpdatedAt: number;
  vodafoneCashNumber: string;
  vodafoneCashName: string;
  vodafoneCashUpdatedAt: number;
  lastClearedAtMs: number;
  deletedOrderIds: string[];
}

function getPaths(runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR) {
  return {
    runtimeDir,
    orders: path.join(runtimeDir, 'orders.json'),
    lock: path.join(runtimeDir, 'lock.json'),
    sessionStatus: path.join(runtimeDir, 'session-status.json'),
    delivery: path.join(runtimeDir, 'delivery.json'),
    syrianMenu: path.join(runtimeDir, 'syrian-menu.json'),
    vodafoneCash: path.join(runtimeDir, 'vodafone-cash.json'),
    clearEpoch: path.join(runtimeDir, 'clear-epoch.json'),
    deletedIds: path.join(runtimeDir, 'deleted-ids.json'),
    vapid: path.join(runtimeDir, 'vapid.json'),
    subscriptions: path.join(runtimeDir, 'push-subscriptions.json'),
    otpStore: path.join(runtimeDir, 'otp-store.json'),
    otpAttempts: path.join(runtimeDir, 'otp-attempts.json'),
    ownerMasterOtp: path.join(runtimeDir, 'owner-master-otp.json'),
    studentAccounts: path.join(runtimeDir, 'student-accounts.json'),
  };
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(raw) as T;
    }
  } catch {
    // ignore read/parse error
  }
  return fallback;
}

function writeJson(filePath: string, value: unknown): void {
  let tmpPath = '';
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    if (tmpPath) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
    try {
      fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
    } catch {
      // ignore disk errors
    }
  }
}

export function loadPersistedOrdersRecord(runtimeDir?: string): {
  orders: RoommateOrderItem[];
  updatedAt: number;
  exists: boolean;
} {
  const ordersPath = getPaths(runtimeDir).orders;
  if (!fs.existsSync(ordersPath)) {
    return { orders: [], updatedAt: 0, exists: false };
  }
  const parsed = readJson<unknown>(ordersPath, null);
  if (Array.isArray(parsed)) {
    const orders = parsed as RoommateOrderItem[];
    return {
      orders,
      updatedAt: orders.length > 0 ? Date.now() : 0,
      exists: true,
    };
  }
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as { orders?: unknown; updatedAt?: unknown };
    const orders = Array.isArray(obj.orders) ? (obj.orders as RoommateOrderItem[]) : [];
    const updatedAt = Number.isFinite(Number(obj.updatedAt)) ? Number(obj.updatedAt) : 0;
    return {
      orders,
      updatedAt,
      exists: true,
    };
  }
  return { orders: [], updatedAt: 0, exists: false };
}

export function loadPersistedOrders(runtimeDir?: string): RoommateOrderItem[] {
  return loadPersistedOrdersRecord(runtimeDir).orders;
}

export function savePersistedOrders(
  orders: RoommateOrderItem[],
  runtimeDir?: string,
  updatedAt: number = Date.now()
): void {
  const cleanUpdatedAt = Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : Date.now();
  writeJson(getPaths(runtimeDir).orders, { orders, updatedAt: cleanUpdatedAt });
}

export function loadPersistedSessionStatusRecord(runtimeDir?: string): {
  status: SessionStatus;
  updatedAt: number;
} {
  const parsed = readJson<{ status?: unknown; updatedAt?: unknown }>(
    getPaths(runtimeDir).sessionStatus,
    {}
  );
  const status: SessionStatus =
    parsed?.status === 'sent' || parsed?.status === 'arrived' ? parsed.status : 'open';
  const updatedAt = Number.isFinite(Number(parsed?.updatedAt)) ? Number(parsed.updatedAt) : 0;
  return { status, updatedAt };
}

export function loadPersistedSessionStatus(runtimeDir?: string): SessionStatus {
  return loadPersistedSessionStatusRecord(runtimeDir).status;
}

export function savePersistedSessionStatus(
  status: SessionStatus,
  runtimeDir?: string,
  updatedAt: number = Date.now()
): void {
  writeJson(getPaths(runtimeDir).sessionStatus, { status, updatedAt });
}

export function loadPersistedLockRecord(runtimeDir?: string): {
  locked: boolean;
  updatedAt: number;
} {
  const parsed = readJson<{ locked?: unknown; updatedAt?: unknown }>(
    getPaths(runtimeDir).lock,
    {}
  );
  const updatedAt = Number.isFinite(Number(parsed?.updatedAt)) ? Number(parsed.updatedAt) : 0;
  return { locked: Boolean(parsed?.locked), updatedAt };
}

export function loadPersistedLockState(runtimeDir?: string): boolean {
  return loadPersistedLockRecord(runtimeDir).locked;
}

export function savePersistedLockState(
  locked: boolean,
  runtimeDir?: string,
  updatedAt: number = Date.now()
): void {
  writeJson(getPaths(runtimeDir).lock, { locked, updatedAt });
}

export function loadPersistedDeliveryState(runtimeDir?: string): {
  enabled: boolean;
  fee: number;
  updatedAt: number;
} {
  const parsed = readJson<{ enabled?: unknown; fee?: unknown; updatedAt?: unknown }>(
    getPaths(runtimeDir).delivery,
    {}
  );
  return {
    enabled: Boolean(parsed?.enabled),
    fee: Math.max(0, Math.round((Number(parsed?.fee) || 5) * 100) / 100),
    updatedAt: Number.isFinite(Number(parsed?.updatedAt)) ? Number(parsed.updatedAt) : 0,
  };
}

export function savePersistedDeliveryState(
  enabled: boolean,
  fee: number,
  updatedAt: number,
  runtimeDir?: string
): void {
  writeJson(getPaths(runtimeDir).delivery, { enabled, fee, updatedAt });
}

export function loadPersistedSyrianMenuState(runtimeDir?: string): {
  enabled: boolean;
  updatedAt: number;
} {
  const parsed = readJson<{ enabled?: unknown; updatedAt?: unknown }>(
    getPaths(runtimeDir).syrianMenu,
    {}
  );
  return {
    enabled: Boolean(parsed?.enabled),
    updatedAt: Number.isFinite(Number(parsed?.updatedAt)) ? Number(parsed.updatedAt) : 0,
  };
}

export function savePersistedSyrianMenuState(
  enabled: boolean,
  updatedAt: number,
  runtimeDir?: string
): void {
  writeJson(getPaths(runtimeDir).syrianMenu, { enabled: Boolean(enabled), updatedAt });
}

export function loadPersistedVodafoneCashState(runtimeDir?: string): {
  number: string;
  name: string;
  updatedAt: number;
} {
  const parsed = readJson<{ number?: unknown; name?: unknown; updatedAt?: unknown }>(
    getPaths(runtimeDir).vodafoneCash,
    {}
  );
  return {
    number: typeof parsed?.number === 'string' ? parsed.number.trim() : '',
    name: typeof parsed?.name === 'string' ? parsed.name.trim() : '',
    updatedAt: Number.isFinite(Number(parsed?.updatedAt)) ? Number(parsed.updatedAt) : 0,
  };
}

export function savePersistedVodafoneCashState(
  number: string,
  name: string,
  updatedAt: number,
  runtimeDir?: string
): void {
  writeJson(getPaths(runtimeDir).vodafoneCash, {
    number: typeof number === 'string' ? number.trim() : '',
    name: typeof name === 'string' ? name.trim() : '',
    updatedAt,
  });
}

export function loadPersistedClearEpoch(runtimeDir?: string): number {
  const parsed = readJson<{ clearedAtMs?: unknown }>(getPaths(runtimeDir).clearEpoch, {});
  const ts = Number(parsed?.clearedAtMs);
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

export function savePersistedClearEpoch(clearedAtMs: number, runtimeDir?: string): void {
  writeJson(getPaths(runtimeDir).clearEpoch, { clearedAtMs });
}

export function loadPersistedDeletedIds(runtimeDir?: string): string[] {
  const parsed = readJson<{ ids?: unknown }>(getPaths(runtimeDir).deletedIds, {});
  if (!Array.isArray(parsed?.ids)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of parsed.ids) {
    const id = typeof raw === 'string' ? raw.trim() : String(raw || '').trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      clean.push(id);
    }
  }
  return clean.slice(-500);
}

export function savePersistedDeletedIds(ids: string[], runtimeDir?: string): void {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of ids) {
    const id = typeof raw === 'string' ? raw.trim() : String(raw || '').trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      clean.push(id);
    }
  }
  writeJson(getPaths(runtimeDir).deletedIds, { ids: clean.slice(-500) });
}

export function loadFullAppState(runtimeDir?: string): PersistedAppState {
  const ordersRec = loadPersistedOrdersRecord(runtimeDir);
  const statusRec = loadPersistedSessionStatusRecord(runtimeDir);
  const lockRec = loadPersistedLockRecord(runtimeDir);
  const sessionStatus = statusRec.status;
  const isOrdersLocked = sessionStatus !== 'open' ? true : lockRec.locked;
  const sessionStatusUpdatedAt = Math.max(statusRec.updatedAt, lockRec.updatedAt);
  const delivery = loadPersistedDeliveryState(runtimeDir);
  const syrian = loadPersistedSyrianMenuState(runtimeDir);
  const vodafone = loadPersistedVodafoneCashState(runtimeDir);
  const clearEpoch = loadPersistedClearEpoch(runtimeDir);
  const deletedOrderIds = loadPersistedDeletedIds(runtimeDir);
  const deletedSet = new Set(deletedOrderIds);
  const activeOrders = ordersRec.orders.filter((o) => !deletedSet.has(o.id));
  const ordersUpdatedAt = Math.max(ordersRec.updatedAt, clearEpoch);
  return {
    orders: activeOrders,
    ordersUpdatedAt,
    hasPersistedOrdersMutation: ordersRec.exists || clearEpoch > 0 || deletedOrderIds.length > 0,
    sessionStatus,
    isOrdersLocked,
    sessionStatusUpdatedAt,
    isDeliveryEnabled: delivery.enabled,
    deliveryFee: delivery.fee,
    deliveryUpdatedAt: delivery.updatedAt,
    isSyrianMenuEnabled: syrian.enabled,
    syrianMenuUpdatedAt: syrian.updatedAt,
    vodafoneCashNumber: vodafone.number,
    vodafoneCashName: vodafone.name,
    vodafoneCashUpdatedAt: vodafone.updatedAt,
    lastClearedAtMs: clearEpoch,
    deletedOrderIds,
  };
}

export function loadPushSubscriptions(runtimeDir?: string): webpush.PushSubscription[] {
  const parsed = readJson<unknown>(getPaths(runtimeDir).subscriptions, []);
  return Array.isArray(parsed) ? (parsed as webpush.PushSubscription[]) : [];
}

export function savePushSubscriptions(
  subs: webpush.PushSubscription[],
  runtimeDir?: string
): void {
  writeJson(getPaths(runtimeDir).subscriptions, subs);
}

export function loadVapidKeysFromDisk(
  runtimeDir?: string
): { publicKey: string; privateKey: string } | null {
  const parsed = readJson<{ publicKey?: string; privateKey?: string }>(
    getPaths(runtimeDir).vapid,
    {}
  );
  if (parsed?.publicKey && parsed?.privateKey) {
    return { publicKey: parsed.publicKey, privateKey: parsed.privateKey };
  }
  return null;
}

export function saveVapidKeysToDisk(
  keys: { publicKey: string; privateKey: string },
  runtimeDir?: string
): void {
  writeJson(getPaths(runtimeDir).vapid, keys);
}

export function loadOtpStoreMap(runtimeDir?: string): Record<string, StoredOtpChallenge> {
  return readJson<Record<string, StoredOtpChallenge>>(getPaths(runtimeDir).otpStore, {});
}

export function saveOtpStoreMap(
  map: Record<string, StoredOtpChallenge>,
  runtimeDir?: string
): void {
  const filePath = getPaths(runtimeDir).otpStore;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmpPath, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // ignore disk errors
    }
  }
}

export function loadOtpAttemptMap(
  runtimeDir?: string
): Record<string, { failedAttempts: number; lockoutUntilMs: number }> {
  return readJson<Record<string, { failedAttempts: number; lockoutUntilMs: number }>>(
    getPaths(runtimeDir).otpAttempts,
    {}
  );
}

export function saveOtpAttemptMap(
  map: Record<string, { failedAttempts: number; lockoutUntilMs: number }>,
  runtimeDir?: string
): void {
  const filePath = getPaths(runtimeDir).otpAttempts;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmpPath, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // ignore disk errors
    }
  }
}

export function loadStudentAccountsMap(
  runtimeDir?: string
): Record<string, StoredStudentAccountRecord> {
  const parsed = readJson<unknown>(getPaths(runtimeDir).studentAccounts, {});
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed as Record<string, StoredStudentAccountRecord>;
}

export function saveStudentAccountsMap(
  map: Record<string, StoredStudentAccountRecord>,
  runtimeDir?: string
): void {
  const filePath = getPaths(runtimeDir).studentAccounts;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmpPath, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // ignore disk errors
    }
  }
}
