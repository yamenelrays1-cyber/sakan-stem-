import fs from 'node:fs';
import path from 'node:path';
import type webpush from 'web-push';
import type { RoommateOrderItem, SessionStatus } from '../types/orders.ts';
import { DEFAULT_RUNTIME_DATA_DIR } from './supervisorAuth.ts';

export interface StoredOtpChallenge {
  code: string;
  email: string;
  name: string;
  room: string;
  expiresAt: number;
  lastSentAt: number;
}

export interface PersistedAppState {
  orders: RoommateOrderItem[];
  sessionStatus: SessionStatus;
  isOrdersLocked: boolean;
  sessionStatusUpdatedAt: number;
  isDeliveryEnabled: boolean;
  deliveryFee: number;
  deliveryUpdatedAt: number;
  isSyrianMenuEnabled: boolean;
  syrianMenuUpdatedAt: number;
  lastClearedAtMs: number;
}

function getPaths(runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR) {
  return {
    runtimeDir,
    orders: path.join(runtimeDir, 'orders.json'),
    lock: path.join(runtimeDir, 'lock.json'),
    sessionStatus: path.join(runtimeDir, 'session-status.json'),
    delivery: path.join(runtimeDir, 'delivery.json'),
    syrianMenu: path.join(runtimeDir, 'syrian-menu.json'),
    clearEpoch: path.join(runtimeDir, 'clear-epoch.json'),
    vapid: path.join(runtimeDir, 'vapid.json'),
    subscriptions: path.join(runtimeDir, 'push-subscriptions.json'),
    otpStore: path.join(runtimeDir, 'otp-store.json'),
    otpAttempts: path.join(runtimeDir, 'otp-attempts.json'),
    ownerMasterOtp: path.join(runtimeDir, 'owner-master-otp.json'),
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
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
  } catch {
    // ignore disk errors
  }
}

export function loadPersistedOrders(runtimeDir?: string): RoommateOrderItem[] {
  const parsed = readJson<unknown>(getPaths(runtimeDir).orders, []);
  return Array.isArray(parsed) ? (parsed as RoommateOrderItem[]) : [];
}

export function savePersistedOrders(orders: RoommateOrderItem[], runtimeDir?: string): void {
  writeJson(getPaths(runtimeDir).orders, orders);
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

export function loadPersistedClearEpoch(runtimeDir?: string): number {
  const parsed = readJson<{ clearedAtMs?: unknown }>(getPaths(runtimeDir).clearEpoch, {});
  const ts = Number(parsed?.clearedAtMs);
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

export function savePersistedClearEpoch(clearedAtMs: number, runtimeDir?: string): void {
  writeJson(getPaths(runtimeDir).clearEpoch, { clearedAtMs });
}

export function loadFullAppState(runtimeDir?: string): PersistedAppState {
  const statusRec = loadPersistedSessionStatusRecord(runtimeDir);
  const lockRec = loadPersistedLockRecord(runtimeDir);
  const sessionStatus = statusRec.status;
  const isOrdersLocked = sessionStatus !== 'open' ? true : lockRec.locked;
  const sessionStatusUpdatedAt = Math.max(statusRec.updatedAt, lockRec.updatedAt);
  const delivery = loadPersistedDeliveryState(runtimeDir);
  const syrian = loadPersistedSyrianMenuState(runtimeDir);
  return {
    orders: loadPersistedOrders(runtimeDir),
    sessionStatus,
    isOrdersLocked,
    sessionStatusUpdatedAt,
    isDeliveryEnabled: delivery.enabled,
    deliveryFee: delivery.fee,
    deliveryUpdatedAt: delivery.updatedAt,
    isSyrianMenuEnabled: syrian.enabled,
    syrianMenuUpdatedAt: syrian.updatedAt,
    lastClearedAtMs: loadPersistedClearEpoch(runtimeDir),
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
  writeJson(getPaths(runtimeDir).otpStore, map);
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
  writeJson(getPaths(runtimeDir).otpAttempts, map);
}
