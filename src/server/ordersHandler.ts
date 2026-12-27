import type { PaymentMethod, RoommateOrderItem, SessionStatus } from '../types/orders.ts';
import {
  canUserModifyOrder,
  validateOrderItemInput,
} from '../utils/orderAggregator.ts';
import { sanitizeTextInput, toEnglishDigits } from '../utils/emailOtpService.ts';
import {
  DEFAULT_RUNTIME_DATA_DIR,
  extractBearerToken,
  resolveAuthSession,
  verifySupervisorSessionToken,
} from './supervisorAuth.ts';
import {
  loadFullAppState,
  savePersistedClearEpoch,
  savePersistedDeletedIds,
  savePersistedDeliveryState,
  savePersistedLockState,
  savePersistedOrders,
  savePersistedSessionStatus,
  savePersistedSyrianMenuState,
  savePersistedVodafoneCashState,
  type PersistedAppState,
} from './ordersStore.ts';

export type OrderBroadcastEventType =
  | 'orders:updated'
  | 'orders:cleared'
  | 'lock:changed'
  | 'session_status:changed'
  | 'delivery:changed'
  | 'syrian_menu:changed'
  | 'vodafone_cash:changed';

export interface HandlerOptions {
  runtimeDir?: string;
  envPasscode?: string;
  envSecret?: string;
  onBroadcast?: (eventType: OrderBroadcastEventType, state: PersistedAppState) => void;
  onBroadcastPush?: (
    locked: boolean,
    excludeEndpoint?: string,
    customStatus?: SessionStatus
  ) => void;
}

export interface HandlerResult {
  status: number;
  body: Record<string, unknown>;
}

export function extractClientIp(
  headers?: Record<string, string | string[] | undefined>,
  fallbackIp?: string
): string {
  const fwd =
    headers?.['x-vercel-forwarded-for'] ||
    headers?.['x-forwarded-for'] ||
    headers?.['x-real-ip'];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  const firstIp = typeof raw === 'string' ? raw.split(',')[0].trim() : '';
  return firstIp || fallbackIp || 'unknown';
}

export function isSupervisorRequest(
  headers?: Record<string, string | string[] | undefined>,
  options?: HandlerOptions
): boolean {
  const token = extractBearerToken(headers);
  if (!token) return false;
  const check = verifySupervisorSessionToken(token, {
    runtimeDir: options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR,
    envSecret: options?.envSecret,
    envPasscode: options?.envPasscode,
  });
  return check.valid;
}

function unauthorizedSupervisorResult(): HandlerResult {
  return {
    status: 401,
    body: {
      ok: false,
      error: 'غير مصرح — يرجى تسجيل الدخول بحساب المشرف أولاً.',
    },
  };
}

function unauthorizedUserResult(): HandlerResult {
  return {
    status: 401,
    body: {
      ok: false,
      error: 'غير مصرح — يرجى تأكيد بريدك الإلكتروني أو تسجيل الدخول أولاً.',
    },
  };
}

function buildPublicStateSlice(state: PersistedAppState) {
  return {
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
    vodafoneCashUpdatedAt: state.vodafoneCashUpdatedAt,
    lastClearedAtMs: state.lastClearedAtMs,
  };
}

function buildAuthenticatedStateSlice(state: PersistedAppState) {
  return {
    ...buildPublicStateSlice(state),
    vodafoneCashNumber: state.vodafoneCashNumber,
    vodafoneCashName: state.vodafoneCashName,
    deletedOrderIds: state.deletedOrderIds,
  };
}

function mergeMissingSupervisorSnapshots(
  state: PersistedAppState,
  snapshotsRaw: unknown,
  isSyrianMenuEnabled: boolean
): RoommateOrderItem[] {
  if (!Array.isArray(snapshotsRaw) || snapshotsRaw.length === 0) {
    return state.orders;
  }
  const existingIds = new Set(state.orders.map((o) => o.id));
  const deletedSet = new Set(state.deletedOrderIds);
  const additions: RoommateOrderItem[] = [];

  for (const raw of snapshotsRaw) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const id = sanitizeTextInput(String(item.id || ''), 100).trim();
    if (!id || existingIds.has(id) || deletedSet.has(id)) continue;

    const createdAtIso =
      typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt))
        ? item.createdAt
        : new Date().toISOString();
    const createdMs = Date.parse(createdAtIso);
    if (state.lastClearedAtMs > 0 && Number.isFinite(createdMs) && createdMs <= state.lastClearedAtMs) {
      continue;
    }

    const validation = validateOrderItemInput(
      {
        roommateName: String(item.roommateName || ''),
        roomNumber: String(item.roomNumber || ''),
        itemName: String(item.itemName || ''),
        category:
          item.category === 'meals' ||
          item.category === 'drinks' ||
          item.category === 'groceries' ||
          item.category === 'other'
            ? item.category
            : 'snacks',
        quantity: Number(item.quantity) || 1,
        unitPrice: Number(item.unitPrice) || 1,
        paymentMethod: item.paymentMethod === 'wallet' ? 'wallet' : 'cash',
        cashPaidAmount: Number(item.cashPaidAmount) || 0,
        notes: String(item.notes || ''),
      },
      { isSyrianMenuEnabled: false }
    );
    if (!validation.valid || !validation.sanitized) continue;
    const s = validation.sanitized;
    const deviceId = sanitizeTextInput(String(item.deviceId || 'restored_device'), 160).trim() || 'restored_device';
    existingIds.add(id);
    additions.push({
      id,
      deviceId,
      sessionId: 'sakan_shared_session',
      sessionOwnerId: 'sakan_default_owner',
      authorUid: 'sakan_default_owner',
      memberUids: ['sakan_default_owner'],
      roommateName: s.roommateName,
      roomNumber: s.roomNumber,
      itemName: s.itemName,
      normalizedItemKey:
        typeof item.normalizedItemKey === 'string' && item.normalizedItemKey.trim()
          ? sanitizeTextInput(item.normalizedItemKey.trim(), 100)
          : s.normalizedItemKey,
      category: s.category,
      quantity: s.quantity,
      unitPrice: s.unitPrice,
      paymentMethod: s.paymentMethod,
      cashPaidAmount: s.cashPaidAmount,
      isPaid: Boolean(item.isPaid),
      isChangeReturned: typeof item.isChangeReturned === 'boolean' ? item.isChangeReturned : undefined,
      isPurchased: Boolean(item.isPurchased),
      isDelivered: typeof item.isDelivered === 'boolean' ? item.isDelivered : undefined,
      isDeliveryExempt: Boolean(item.isDeliveryExempt),
      notes: s.notes,
      createdAt: createdAtIso,
      updatedAt:
        typeof item.updatedAt === 'string' && Number.isFinite(Date.parse(item.updatedAt))
          ? item.updatedAt
          : createdAtIso,
    });
  }

  void isSyrianMenuEnabled;
  return additions.length > 0 ? [...additions, ...state.orders] : state.orders;
}

export function handleGetOrdersRequest(params: {
  query: Record<string, string | string[] | undefined>;
  headers?: Record<string, string | string[] | undefined>;
  options?: HandlerOptions;
}): HandlerResult {
  const runtimeDir = params.options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const state = loadFullAppState(runtimeDir);
  const rawMode = Array.isArray(params.query.mode)
    ? params.query.mode[0]
    : params.query.mode;
  const mode = String(rawMode || 'student').trim();

  const authSession = resolveAuthSession(params.headers, {
    runtimeDir,
    envSecret: params.options?.envSecret,
    envPasscode: params.options?.envPasscode,
  });

  if (mode === 'master') {
    if (authSession.role !== 'supervisor') {
      return unauthorizedSupervisorResult();
    }
    return {
      status: 200,
      body: {
        orders: state.orders,
        ...buildAuthenticatedStateSlice(state),
      },
    };
  }

  // Unauthenticated callers only receive non-sensitive public session flags (never Vodafone Cash details, deletedOrderIds, or orders)
  if (authSession.role === 'none') {
    return {
      status: 200,
      body: {
        orders: [],
        ...buildPublicStateSlice(state),
      },
    };
  }

  const rawDeviceId = Array.isArray(params.query.deviceId)
    ? params.query.deviceId[0]
    : params.query.deviceId;
  const requestedDeviceId = sanitizeTextInput(String(rawDeviceId || ''), 160).trim();
  const effectiveDeviceId =
    authSession.role === 'student' && authSession.payload.deviceId
      ? authSession.payload.deviceId
      : requestedDeviceId;

  const myDeviceOrders = effectiveDeviceId
    ? state.orders.filter((order) => order.deviceId && order.deviceId === effectiveDeviceId)
    : [];

  // Strictly omit other students' orders/PII in student mode
  return {
    status: 200,
    body: {
      orders: myDeviceOrders,
      ...buildAuthenticatedStateSlice(state),
    },
  };
}

export function handleCreateOrderRequest(params: {
  body: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  options?: HandlerOptions;
}): HandlerResult {
  const runtimeDir = params.options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const state = loadFullAppState(runtimeDir);
  const authSession = resolveAuthSession(params.headers, {
    runtimeDir,
    envSecret: params.options?.envSecret,
    envPasscode: params.options?.envPasscode,
  });
  if (authSession.role === 'none') {
    return unauthorizedUserResult();
  }
  const isSupervisor = authSession.role === 'supervisor';

  if (!isSupervisor && (state.isOrdersLocked || state.sessionStatus !== 'open')) {
    return {
      status: 403,
      body: {
        error: 'الطلبات مقفولة حالياً من المشرف — لا يمكن إضافة طلبات جديدة.',
      },
    };
  }

  const body = params.body || {};
  const requestedDeviceId = sanitizeTextInput(String(body.deviceId || ''), 160).trim();
  const deviceId =
    authSession.role === 'student' && authSession.payload.deviceId
      ? authSession.payload.deviceId
      : requestedDeviceId;
  if (!deviceId) {
    return {
      status: 400,
      body: { error: 'معرف الجهاز مطلوب لإضافة الطلب.' },
    };
  }

  const validation = validateOrderItemInput(
    {
      roommateName: String(body.roommateName || ''),
      roomNumber: String(body.roomNumber || ''),
      itemName: String(body.itemName || ''),
      category:
        body.category === 'meals' ||
        body.category === 'drinks' ||
        body.category === 'groceries' ||
        body.category === 'other'
          ? body.category
          : 'snacks',
      quantity: Number(body.quantity) || 1,
      unitPrice: Number(body.unitPrice) || 15,
      paymentMethod: body.paymentMethod === 'wallet' ? 'wallet' : 'cash',
      cashPaidAmount: Number(body.cashPaidAmount) || 0,
      notes: String(body.notes || ''),
    },
    { isSyrianMenuEnabled: isSupervisor ? false : state.isSyrianMenuEnabled }
  );

  if (!validation.valid || !validation.sanitized) {
    return {
      status: 400,
      body: { error: validation.error || 'بيانات الطلب غير صالحة.' },
    };
  }

  const s = validation.sanitized;
  const orderId = sanitizeTextInput(
    String(body.id || `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
    100
  );
  const existing = state.orders.find((o) => o.id === orderId);

  if (
    existing &&
    !isSupervisor &&
    !canUserModifyOrder(existing, {
      deviceId,
      name: s.roommateName,
      room: s.roomNumber,
      isSupervisorUnlocked: false,
    })
  ) {
    return {
      status: 403,
      body: { error: 'غير مسموح بتعديل طلب طالب آخر' },
    };
  }

  const serverNowMs = Date.now();
  const minValidNewCreatedMs = Math.max(
    serverNowMs,
    state.lastClearedAtMs > 0 ? state.lastClearedAtMs + 1 : 0
  );
  const parsedBodyCreatedMs =
    typeof body.createdAt === 'string' ? Date.parse(body.createdAt) : NaN;
  const createdAtIso = existing
    ? existing.createdAt
    : Number.isFinite(parsedBodyCreatedMs) && parsedBodyCreatedMs > state.lastClearedAtMs
      ? new Date(parsedBodyCreatedMs).toISOString()
      : new Date(minValidNewCreatedMs).toISOString();

  const newOrder: RoommateOrderItem = {
    id: orderId,
    deviceId: existing ? existing.deviceId || deviceId : deviceId,
    sessionId: 'sakan_shared_session',
    sessionOwnerId: existing?.sessionOwnerId || 'sakan_default_owner',
    authorUid: existing?.authorUid || 'sakan_default_owner',
    memberUids: existing?.memberUids || ['sakan_default_owner'],
    roommateName: s.roommateName,
    roomNumber: s.roomNumber,
    itemName: s.itemName,
    normalizedItemKey: s.normalizedItemKey,
    category: s.category,
    quantity: s.quantity,
    unitPrice: s.unitPrice,
    paymentMethod: s.paymentMethod,
    cashPaidAmount: s.cashPaidAmount,
    isPaid: isSupervisor && typeof body.isPaid === 'boolean' ? body.isPaid : existing?.isPaid ?? false,
    isChangeReturned:
      isSupervisor && typeof body.isChangeReturned === 'boolean'
        ? body.isChangeReturned
        : existing?.isChangeReturned,
    isPurchased:
      isSupervisor && typeof body.isPurchased === 'boolean'
        ? body.isPurchased
        : existing?.isPurchased ?? false,
    isDelivered:
      isSupervisor && typeof body.isDelivered === 'boolean'
        ? body.isDelivered
        : existing?.isDelivered,
    isDeliveryExempt: Boolean(body.isDeliveryExempt || existing?.isDeliveryExempt),
    notes: s.notes,
    createdAt: createdAtIso,
    updatedAt: new Date().toISOString(),
  };

  const nextOrders = [newOrder, ...state.orders.filter((o) => o.id !== newOrder.id)];
  const nextDeletedIds = state.deletedOrderIds.filter((id) => id !== newOrder.id);
  if (nextDeletedIds.length !== state.deletedOrderIds.length) {
    savePersistedDeletedIds(nextDeletedIds, runtimeDir);
  }
  const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
  savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
  const nextState: PersistedAppState = {
    ...state,
    orders: nextOrders,
    deletedOrderIds: nextDeletedIds,
    ordersUpdatedAt: nextOrdersUpdatedAt,
    hasPersistedOrdersMutation: true,
  };
  params.options?.onBroadcast?.('orders:updated', nextState);

  return {
    status: 201,
    body: {
      order: newOrder,
      ordersUpdatedAt: nextOrdersUpdatedAt,
      hasPersistedOrdersMutation: true,
      deletedOrderIds: nextDeletedIds,
    },
  };
}

export function handlePatchOrderRequest(params: {
  id: string;
  body: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  options?: HandlerOptions;
}): HandlerResult {
  const runtimeDir = params.options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const state = loadFullAppState(runtimeDir);
  const authSession = resolveAuthSession(params.headers, {
    runtimeDir,
    envSecret: params.options?.envSecret,
    envPasscode: params.options?.envPasscode,
  });
  if (authSession.role === 'none') {
    return unauthorizedUserResult();
  }
  const isSupervisor = authSession.role === 'supervisor';

  if (!isSupervisor && (state.isOrdersLocked || state.sessionStatus !== 'open')) {
    return {
      status: 403,
      body: {
        error: 'تم إرسال الطلب وتقفيل التعديل — لا يمكن تعديل الأصناف بعد مرحلة "اتبعت".',
      },
    };
  }

  const target = state.orders.find((o) => o.id === params.id);
  if (!target) {
    return { status: 404, body: { error: 'الطلب غير موجود' } };
  }

  const requestedDeviceId = sanitizeTextInput(String(params.body?.deviceId || ''), 160).trim();
  const deviceId =
    authSession.role === 'student' && authSession.payload.deviceId
      ? authSession.payload.deviceId
      : requestedDeviceId;
  const roommateName = sanitizeTextInput(String(params.body?.roommateName || ''), 60);
  const roomNumber = sanitizeTextInput(String(params.body?.roomNumber || ''), 30);

  const isAuthorized = canUserModifyOrder(target, {
    deviceId,
    name: roommateName || undefined,
    room: roomNumber || undefined,
    isSupervisorUnlocked: isSupervisor,
  });

  if (!isAuthorized) {
    return { status: 403, body: { error: 'غير مسموح بتعديل طلب طالب آخر' } };
  }

  const newQuantity =
    params.body?.quantity !== undefined
      ? Math.max(1, Math.min(100, Math.floor(Number(params.body.quantity)) || 1))
      : target.quantity;

  const oldTotal = Math.round(target.quantity * target.unitPrice * 100) / 100;
  const newTotal = Math.round(newQuantity * target.unitPrice * 100) / 100;
  const updatedCashPaid =
    params.body?.cashPaidAmount !== undefined
      ? Math.max(0, Math.min(50000, Number(params.body.cashPaidAmount) || 0))
      : target.paymentMethod === 'cash' && target.cashPaidAmount === oldTotal
        ? newTotal
        : target.cashPaidAmount;

  const updatedPaymentMethod =
    params.body?.paymentMethod === 'wallet'
      ? 'wallet'
      : params.body?.paymentMethod === 'cash'
        ? 'cash'
        : target.paymentMethod;

  const updatedItemName =
    isSupervisor && typeof params.body?.itemName === 'string' && params.body.itemName.trim()
      ? sanitizeTextInput(params.body.itemName.trim(), 100)
      : target.itemName;
  const updatedNormalizedKey =
    isSupervisor &&
    typeof params.body?.normalizedItemKey === 'string' &&
    params.body.normalizedItemKey.trim()
      ? sanitizeTextInput(params.body.normalizedItemKey.trim(), 100)
      : target.normalizedItemKey;
  const rawUnitPrice = Number(params.body?.unitPrice);
  const updatedUnitPrice =
    isSupervisor &&
    params.body?.unitPrice !== undefined &&
    Number.isFinite(rawUnitPrice) &&
    rawUnitPrice > 0
      ? Math.min(10000, Math.round(rawUnitPrice * 100) / 100)
      : target.unitPrice;
  const updatedRoommateName =
    isSupervisor && roommateName.length >= 2 ? roommateName : target.roommateName;
  const updatedRoomNumber =
    isSupervisor && roomNumber.length >= 2 ? roomNumber : target.roomNumber;
  const updatedIsPaid =
    isSupervisor && typeof params.body?.isPaid === 'boolean' ? params.body.isPaid : target.isPaid;
  const updatedIsChangeReturned =
    isSupervisor && typeof params.body?.isChangeReturned === 'boolean'
      ? params.body.isChangeReturned
      : target.isChangeReturned;

  const nextOrders = state.orders.map((o) =>
    o.id === params.id
      ? {
          ...o,
          roommateName: updatedRoommateName,
          roomNumber: updatedRoomNumber,
          itemName: updatedItemName,
          normalizedItemKey: updatedNormalizedKey,
          quantity: newQuantity,
          unitPrice: updatedUnitPrice,
          paymentMethod: updatedPaymentMethod,
          cashPaidAmount: updatedCashPaid,
          isPaid: updatedIsPaid,
          isChangeReturned: updatedIsChangeReturned,
          updatedAt: new Date().toISOString(),
        }
      : o
  );
  const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
  savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
  params.options?.onBroadcast?.('orders:updated', {
    ...state,
    orders: nextOrders,
    ordersUpdatedAt: nextOrdersUpdatedAt,
    hasPersistedOrdersMutation: true,
  });
  return { status: 200, body: { ok: true, ordersUpdatedAt: nextOrdersUpdatedAt } };
}

export function handleDeleteOrderRequest(params: {
  id: string;
  query: Record<string, string | string[] | undefined>;
  body?: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  options?: HandlerOptions;
}): HandlerResult {
  const runtimeDir = params.options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const state = loadFullAppState(runtimeDir);
  const authSession = resolveAuthSession(params.headers, {
    runtimeDir,
    envSecret: params.options?.envSecret,
    envPasscode: params.options?.envPasscode,
  });
  if (authSession.role === 'none') {
    return unauthorizedUserResult();
  }
  const isSupervisor = authSession.role === 'supervisor';

  if (!isSupervisor && (state.isOrdersLocked || state.sessionStatus !== 'open')) {
    return {
      status: 403,
      body: {
        error: 'تم إرسال الطلب وتقفيل الحذف — لا يمكن حذف الأصناف بعد مرحلة "اتبعت".',
      },
    };
  }

  const target = state.orders.find((o) => o.id === params.id);
  if (!target) {
    const nextDeletedIds = isSupervisor
      ? Array.from(new Set([...state.deletedOrderIds, params.id])).slice(-500)
      : state.deletedOrderIds;
    if (isSupervisor && nextDeletedIds.length !== state.deletedOrderIds.length) {
      savePersistedDeletedIds(nextDeletedIds, runtimeDir);
    }
    const nextOrdersUpdatedAt = isSupervisor
      ? Math.max(Date.now(), state.ordersUpdatedAt + 1)
      : state.ordersUpdatedAt;
    if (isSupervisor) {
      savePersistedOrders(state.orders, runtimeDir, nextOrdersUpdatedAt);
      params.options?.onBroadcast?.('orders:updated', {
        ...state,
        deletedOrderIds: nextDeletedIds,
        ordersUpdatedAt: nextOrdersUpdatedAt,
        hasPersistedOrdersMutation: true,
      });
    }
    return {
      status: 200,
      body: { ok: true, ordersUpdatedAt: nextOrdersUpdatedAt, deletedOrderIds: nextDeletedIds },
    };
  }

  const rawQueryDevice = Array.isArray(params.query.deviceId)
    ? params.query.deviceId[0]
    : params.query.deviceId;
  const rawQueryName = Array.isArray(params.query.roommateName)
    ? params.query.roommateName[0]
    : params.query.roommateName;
  const rawQueryRoom = Array.isArray(params.query.roomNumber)
    ? params.query.roomNumber[0]
    : params.query.roomNumber;

  const requestedDeviceId = sanitizeTextInput(
    String(rawQueryDevice || params.body?.deviceId || ''),
    160
  ).trim();
  const deviceId =
    authSession.role === 'student' && authSession.payload.deviceId
      ? authSession.payload.deviceId
      : requestedDeviceId;
  const roommateName = sanitizeTextInput(
    String(rawQueryName || params.body?.roommateName || ''),
    60
  );
  const roomNumber = sanitizeTextInput(
    String(rawQueryRoom || params.body?.roomNumber || ''),
    30
  );

  const isAuthorized = canUserModifyOrder(target, {
    deviceId,
    name: roommateName || undefined,
    room: roomNumber || undefined,
    isSupervisorUnlocked: isSupervisor,
  });

  if (!isAuthorized) {
    return { status: 403, body: { error: 'غير مسموح بحذف طلب طالب آخر' } };
  }

  const nextOrders = state.orders.filter((o) => o.id !== params.id);
  const nextDeletedIds = Array.from(new Set([...state.deletedOrderIds, params.id])).slice(-500);
  const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
  savePersistedDeletedIds(nextDeletedIds, runtimeDir);
  savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
  params.options?.onBroadcast?.('orders:updated', {
    ...state,
    orders: nextOrders,
    deletedOrderIds: nextDeletedIds,
    ordersUpdatedAt: nextOrdersUpdatedAt,
    hasPersistedOrdersMutation: true,
  });
  return {
    status: 200,
    body: { ok: true, ordersUpdatedAt: nextOrdersUpdatedAt, deletedOrderIds: nextDeletedIds },
  };
}

export function handleOrderActionRequest(params: {
  action: string;
  body: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  options?: HandlerOptions;
}): HandlerResult {
  const runtimeDir = params.options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const state = loadFullAppState(runtimeDir);
  const body = params.body || {};

  if (params.action === 'batch') {
    const authSession = resolveAuthSession(params.headers, {
      runtimeDir,
      envSecret: params.options?.envSecret,
      envPasscode: params.options?.envPasscode,
    });
    if (authSession.role === 'none') {
      return unauthorizedUserResult();
    }
    const isSupervisor = authSession.role === 'supervisor';
    if (!isSupervisor && (state.isOrdersLocked || state.sessionStatus !== 'open')) {
      return {
        status: 403,
        body: {
          error: 'الطلبات مقفولة حالياً من المشرف — لا يمكن إضافة طلبات جديدة.',
        },
      };
    }

    const requestedDeviceId = sanitizeTextInput(String(body.deviceId || ''), 160).trim();
    const deviceId =
      authSession.role === 'student' && authSession.payload.deviceId
        ? authSession.payload.deviceId
        : requestedDeviceId;
    if (!deviceId) {
      return { status: 400, body: { error: 'معرف الجهاز مطلوب لإضافة الطلبات.' } };
    }

    const rawOrders = Array.isArray(body.orders) ? body.orders : [];
    if (rawOrders.length === 0) {
      return { status: 400, body: { error: 'لا توجد أصناف لإرسالها.' } };
    }

    const hasPaymentMethod = body.paymentMethod === 'cash' || body.paymentMethod === 'wallet';
    const batchPaymentMethod: PaymentMethod | null = hasPaymentMethod
      ? (body.paymentMethod as PaymentMethod)
      : null;
    const rawTotalCash = Number(body.totalCashPaidAmount);
    const hasTotalCash =
      batchPaymentMethod === 'cash' && Number.isFinite(rawTotalCash) && rawTotalCash >= 0;
    const totalCashPaidAmount = hasTotalCash
      ? Math.min(50000, Math.round(rawTotalCash * 100) / 100)
      : 0;

    const existingById = new Map(state.orders.map((o) => [o.id, o]));
    const upsertedMap = new Map<string, RoommateOrderItem>();
    const serverNowMs = Date.now();
    const minValidNewCreatedMs = Math.max(
      serverNowMs,
      state.lastClearedAtMs > 0 ? state.lastClearedAtMs + 1 : 0
    );
    const nowIso = new Date(minValidNewCreatedMs).toISOString();

    for (let idx = 0; idx < rawOrders.length; idx++) {
      const rawItem = (rawOrders[idx] || {}) as Record<string, unknown>;
      const orderId = sanitizeTextInput(
        String(rawItem.id || `ord_${serverNowMs}_${idx}_${Math.random().toString(36).slice(2, 6)}`),
        100
      );
      const existing = existingById.get(orderId);
      const rawRoommateName = String(rawItem.roommateName || '');
      const rawRoomNumber = String(rawItem.roomNumber || '');

      if (
        existing &&
        !isSupervisor &&
        !canUserModifyOrder(existing, {
          deviceId,
          name: rawRoommateName,
          room: rawRoomNumber,
          isSupervisorUnlocked: false,
        })
      ) {
        return { status: 403, body: { error: 'غير مسموح بتعديل طلب طالب آخر' } };
      }

      // Enforce Syrian menu strictly on NEW student items, while allowing existing/edited items to remain valid in batch updates
      const enforceSyrianForItem = isSupervisor ? false : existing ? false : state.isSyrianMenuEnabled;

      const validation = validateOrderItemInput(
        {
          roommateName: rawRoommateName,
          roomNumber: rawRoomNumber,
          itemName: String(rawItem.itemName || ''),
          category:
            rawItem.category === 'meals' ||
            rawItem.category === 'drinks' ||
            rawItem.category === 'groceries' ||
            rawItem.category === 'other'
              ? rawItem.category
              : 'snacks',
          quantity: Number(rawItem.quantity) || 1,
          unitPrice: Number(rawItem.unitPrice) || 15,
          paymentMethod:
            batchPaymentMethod || (rawItem.paymentMethod === 'wallet' ? 'wallet' : 'cash'),
          cashPaidAmount: Number(rawItem.cashPaidAmount) || 0,
          notes: String(rawItem.notes || ''),
        },
        { isSyrianMenuEnabled: enforceSyrianForItem }
      );

      if (!validation.valid || !validation.sanitized) {
        return {
          status: 400,
          body: { error: validation.error || 'بيانات أحد الأصناف غير صالحة.' },
        };
      }

      const s = validation.sanitized;

      const existingCreatedMs = existing ? Date.parse(existing.createdAt || '') : NaN;
      const createdAtIso = existing
        ? Number.isFinite(existingCreatedMs) && existingCreatedMs > state.lastClearedAtMs
          ? existing.createdAt
          : nowIso
        : nowIso;

      const resolvedCashPaid = existing?.isPaid
        ? existing.cashPaidAmount
        : batchPaymentMethod
          ? batchPaymentMethod === 'cash' && idx === 0 && hasTotalCash
            ? totalCashPaidAmount
            : 0
          : s.cashPaidAmount;

      const resolvedPaymentMethod = existing?.isPaid
        ? existing.paymentMethod
        : batchPaymentMethod || s.paymentMethod;

      const itemOrder: RoommateOrderItem = {
        id: orderId,
        deviceId,
        sessionId: 'sakan_shared_session',
        sessionOwnerId: existing?.sessionOwnerId || 'sakan_default_owner',
        authorUid: existing?.authorUid || 'sakan_default_owner',
        memberUids: existing?.memberUids || ['sakan_default_owner'],
        roommateName: s.roommateName,
        roomNumber: s.roomNumber,
        itemName: s.itemName,
        normalizedItemKey: s.normalizedItemKey,
        category: s.category,
        quantity: existing?.isPaid ? existing.quantity : s.quantity,
        unitPrice: existing ? existing.unitPrice : s.unitPrice,
        paymentMethod: resolvedPaymentMethod,
        cashPaidAmount: resolvedCashPaid,
        isPaid:
          isSupervisor && typeof rawItem.isPaid === 'boolean'
            ? rawItem.isPaid
            : existing?.isPaid ?? false,
        isChangeReturned:
          isSupervisor && typeof rawItem.isChangeReturned === 'boolean'
            ? rawItem.isChangeReturned
            : existing?.isChangeReturned,
        isPurchased:
          isSupervisor && typeof rawItem.isPurchased === 'boolean'
            ? rawItem.isPurchased
            : existing?.isPurchased ?? false,
        isDelivered:
          isSupervisor && typeof rawItem.isDelivered === 'boolean'
            ? rawItem.isDelivered
            : existing?.isDelivered,
        isDeliveryExempt: Boolean(rawItem.isDeliveryExempt || existing?.isDeliveryExempt),
        notes: s.notes,
        createdAt: createdAtIso,
        updatedAt: nowIso,
      };
      upsertedMap.set(orderId, itemOrder);
    }

    const upsertedList = Array.from(upsertedMap.values());
    const preservedExisting = state.orders.filter((o) => !upsertedMap.has(o.id));
    const nextOrders = [...upsertedList, ...preservedExisting];
    const nextDeletedIds = state.deletedOrderIds.filter((id) => !upsertedMap.has(id));
    if (nextDeletedIds.length !== state.deletedOrderIds.length) {
      savePersistedDeletedIds(nextDeletedIds, runtimeDir);
    }
    const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
    savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
    const nextState: PersistedAppState = {
      ...state,
      orders: nextOrders,
      deletedOrderIds: nextDeletedIds,
      ordersUpdatedAt: nextOrdersUpdatedAt,
      hasPersistedOrdersMutation: true,
    };
    params.options?.onBroadcast?.('orders:updated', nextState);
    return {
      status: 200,
      body: {
        ok: true,
        orders: upsertedList,
        ordersUpdatedAt: nextOrdersUpdatedAt,
        hasPersistedOrdersMutation: true,
        deletedOrderIds: nextDeletedIds,
      },
    };
  }

  if (params.action === 'student-payment') {
    const authSession = resolveAuthSession(params.headers, {
      runtimeDir,
      envSecret: params.options?.envSecret,
      envPasscode: params.options?.envPasscode,
    });
    if (authSession.role === 'none') {
      return unauthorizedUserResult();
    }
    if (authSession.role !== 'supervisor' && (state.isOrdersLocked || state.sessionStatus !== 'open')) {
      return {
        status: 403,
        body: { error: 'الطلبات مقفولة حالياً من المشرف.' },
      };
    }
    const requestedDeviceId = sanitizeTextInput(String(body.deviceId || ''), 160).trim();
    const deviceId =
      authSession.role === 'student' && authSession.payload.deviceId
        ? authSession.payload.deviceId
        : requestedDeviceId;
    if (!deviceId) {
      return { status: 400, body: { error: 'معرف الجهاز مطلوب' } };
    }
    const paymentMethod: PaymentMethod = body.paymentMethod === 'wallet' ? 'wallet' : 'cash';
    const rawTotalCash = Number(body.totalCashPaidAmount);
    const totalCashPaidAmount =
      paymentMethod === 'cash' && Number.isFinite(rawTotalCash) && rawTotalCash >= 0
        ? Math.min(50000, Math.round(rawTotalCash * 100) / 100)
        : 0;

    let assignedFirst = false;
    const nowIso = new Date().toISOString();
    const nextOrders = state.orders.map((o) => {
      if (o.deviceId !== deviceId) return o;
      const cashForThisOrder = !assignedFirst && paymentMethod === 'cash' ? totalCashPaidAmount : 0;
      assignedFirst = true;
      return {
        ...o,
        paymentMethod,
        cashPaidAmount: cashForThisOrder,
        updatedAt: nowIso,
      };
    });

    const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
    savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
    params.options?.onBroadcast?.('orders:updated', {
      ...state,
      orders: nextOrders,
      ordersUpdatedAt: nextOrdersUpdatedAt,
      hasPersistedOrdersMutation: true,
    });
    return { status: 200, body: { ok: true, ordersUpdatedAt: nextOrdersUpdatedAt } };
  }

  // All remaining actions require Supervisor authentication
  if (!isSupervisorRequest(params.headers, params.options)) {
    return unauthorizedSupervisorResult();
  }

  switch (params.action) {
    case 'settle-roommate': {
      const orderIds: string[] = Array.isArray(body.orderIds)
        ? body.orderIds.map(String)
        : [];
      const action = String(body.action || 'return_change').trim();
      const rawTotalRequired = Number(body.totalRequired);
      const rawChangeAmount = Number(body.changeAmount);
      const cleanChange =
        Number.isFinite(rawChangeAmount) && rawChangeAmount > 0
          ? Math.min(50000, Math.round(rawChangeAmount * 100) / 100)
          : 0;
      const hasExplicitChangeReturned = typeof body.isChangeReturned === 'boolean';
      const nowIso = new Date().toISOString();
      let assignedFirst = false;

      const baseOrders = mergeMissingSupervisorSnapshots(
        state,
        body.orderSnapshots,
        state.isSyrianMenuEnabled
      );

      const nextOrders = baseOrders.map((o) => {
        if (!orderIds.includes(o.id)) return o;
        if (action === 'mark_paid') {
          return {
            ...o,
            isPaid: true,
            ...(hasExplicitChangeReturned
              ? { isChangeReturned: Boolean(body.isChangeReturned) }
              : {}),
            updatedAt: nowIso,
          };
        }
        const itemSubtotal = Math.round(o.quantity * o.unitPrice * 100) / 100;
        const baseRequired =
          Number.isFinite(rawTotalRequired) && rawTotalRequired >= 0
            ? Math.round(rawTotalRequired * 100) / 100
            : itemSubtotal;
        const isFirst = !assignedFirst;
        assignedFirst = true;
        const nextCash =
          o.paymentMethod === 'cash'
            ? isFirst
              ? Math.round((baseRequired + (action === 'set_change' ? cleanChange : 0)) * 100) / 100
              : 0
            : 0;
        return {
          ...o,
          cashPaidAmount: nextCash,
          isPaid: true,
          isChangeReturned: action !== 'set_change' || cleanChange === 0,
          updatedAt: nowIso,
        };
      });

      const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
      savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
      params.options?.onBroadcast?.('orders:updated', {
        ...state,
        orders: nextOrders,
        ordersUpdatedAt: nextOrdersUpdatedAt,
        hasPersistedOrdersMutation: true,
      });
      return { status: 200, body: { ok: true, ordersUpdatedAt: nextOrdersUpdatedAt } };
    }

    case 'deliver-roommate': {
      const orderIds: string[] = Array.isArray(body.orderIds)
        ? body.orderIds.map(String)
        : [];
      const targetDeliveredState = Boolean(body.targetDeliveredState);
      const nowIso = new Date().toISOString();
      const baseOrders = mergeMissingSupervisorSnapshots(
        state,
        body.orderSnapshots,
        state.isSyrianMenuEnabled
      );
      const nextOrders = baseOrders.map((o) =>
        orderIds.includes(o.id) ? { ...o, isDelivered: targetDeliveredState, updatedAt: nowIso } : o
      );
      const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
      savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
      params.options?.onBroadcast?.('orders:updated', {
        ...state,
        orders: nextOrders,
        ordersUpdatedAt: nextOrdersUpdatedAt,
        hasPersistedOrdersMutation: true,
      });
      return { status: 200, body: { ok: true, ordersUpdatedAt: nextOrdersUpdatedAt } };
    }

    case 'toggle-group': {
      const normalizedKey = sanitizeTextInput(String(body.normalizedKey || ''), 100);
      const targetPurchasedState = Boolean(body.targetPurchasedState);
      const nowIso = new Date().toISOString();
      const baseOrders = mergeMissingSupervisorSnapshots(
        state,
        body.orderSnapshots,
        state.isSyrianMenuEnabled
      );
      const nextOrders = baseOrders.map((o) =>
        o.normalizedItemKey === normalizedKey
          ? { ...o, isPurchased: targetPurchasedState, updatedAt: nowIso }
          : o
      );
      const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
      savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
      params.options?.onBroadcast?.('orders:updated', {
        ...state,
        orders: nextOrders,
        ordersUpdatedAt: nextOrdersUpdatedAt,
        hasPersistedOrdersMutation: true,
      });
      return { status: 200, body: { ok: true, ordersUpdatedAt: nextOrdersUpdatedAt } };
    }

    case 'supervisor-edit': {
      const deletedOrderIds = Array.isArray(body.deletedOrderIds)
        ? body.deletedOrderIds.map((x) => sanitizeTextInput(String(x || ''), 100)).filter(Boolean)
        : [];
      const updatedOrdersRaw = Array.isArray(body.updatedOrders) ? body.updatedOrders : [];
      const addedOrdersRaw = Array.isArray(body.addedOrders) ? body.addedOrders : [];

      const deletedSet = new Set(deletedOrderIds);
      const nowIso = new Date().toISOString();
      const updatedById = new Map<string, RoommateOrderItem>();

      const baseOrders = mergeMissingSupervisorSnapshots(
        state,
        updatedOrdersRaw,
        state.isSyrianMenuEnabled
      );
      const existingById = new Map(baseOrders.map((o) => [o.id, o]));

      for (const raw of updatedOrdersRaw) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        const id = sanitizeTextInput(String(item.id || ''), 100);
        const target = existingById.get(id);
        if (!id || !target || deletedSet.has(id)) continue;

        const cleanName = sanitizeTextInput(String(item.roommateName || target.roommateName), 60);
        const cleanRoom = sanitizeTextInput(String(item.roomNumber || target.roomNumber), 30);
        const cleanItemName = sanitizeTextInput(String(item.itemName || target.itemName), 100);
        const cleanKey = sanitizeTextInput(
          String(item.normalizedItemKey || target.normalizedItemKey || cleanItemName),
          100
        );
        const rawQty = Number(item.quantity);
        const cleanQty = Number.isFinite(rawQty)
          ? Math.max(1, Math.min(100, Math.floor(rawQty)))
          : target.quantity;
        const rawPrice = Number(item.unitPrice);
        const cleanPrice =
          Number.isFinite(rawPrice) && rawPrice > 0
            ? Math.min(10000, Math.round(rawPrice * 100) / 100)
            : target.unitPrice;
        const cleanMethod: PaymentMethod = item.paymentMethod === 'wallet' ? 'wallet' : 'cash';
        const rawCash = Number(item.cashPaidAmount);
        const cleanCash =
          cleanMethod === 'cash' && Number.isFinite(rawCash) && rawCash >= 0
            ? Math.min(50000, Math.round(rawCash * 100) / 100)
            : 0;

        updatedById.set(id, {
          ...target,
          roommateName: cleanName.length >= 2 ? cleanName : target.roommateName,
          roomNumber: cleanRoom.length >= 2 ? cleanRoom : target.roomNumber,
          itemName: cleanItemName || target.itemName,
          normalizedItemKey: cleanKey || target.normalizedItemKey,
          quantity: cleanQty,
          unitPrice: cleanPrice,
          paymentMethod: cleanMethod,
          cashPaidAmount: cleanCash,
          isPaid: typeof item.isPaid === 'boolean' ? item.isPaid : target.isPaid,
          isChangeReturned:
            typeof item.isChangeReturned === 'boolean'
              ? item.isChangeReturned
              : target.isChangeReturned,
          updatedAt: nowIso,
        });
      }

      const addedList: RoommateOrderItem[] = [];
      for (const raw of addedOrdersRaw) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        const validation = validateOrderItemInput(
          {
            roommateName: String(item.roommateName || ''),
            roomNumber: String(item.roomNumber || ''),
            itemName: String(item.itemName || ''),
            category:
              item.category === 'meals' ||
              item.category === 'drinks' ||
              item.category === 'groceries' ||
              item.category === 'other'
                ? item.category
                : 'snacks',
            quantity: Number(item.quantity) || 1,
            unitPrice: Number(item.unitPrice) || 1,
            paymentMethod: item.paymentMethod === 'wallet' ? 'wallet' : 'cash',
            cashPaidAmount: Number(item.cashPaidAmount) || 0,
            notes: String(item.notes || ''),
          },
          { isSyrianMenuEnabled: false }
        );
        if (!validation.valid || !validation.sanitized) continue;
        const s = validation.sanitized;
        const id = sanitizeTextInput(
          String(item.id || `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
          100
        );
        addedList.push({
          id,
          deviceId: sanitizeTextInput(String(item.deviceId || 'supervisor_edit'), 160) || 'supervisor_edit',
          sessionId: 'sakan_shared_session',
          sessionOwnerId: 'sakan_default_owner',
          authorUid: 'sakan_default_owner',
          memberUids: ['sakan_default_owner'],
          roommateName: s.roommateName,
          roomNumber: s.roomNumber,
          itemName: s.itemName,
          normalizedItemKey: s.normalizedItemKey,
          category: s.category,
          quantity: s.quantity,
          unitPrice: s.unitPrice,
          paymentMethod: s.paymentMethod,
          cashPaidAmount: s.cashPaidAmount,
          isPaid: Boolean(item.isPaid),
          isChangeReturned:
            typeof item.isChangeReturned === 'boolean' ? item.isChangeReturned : undefined,
          isPurchased: Boolean(item.isPurchased),
          isDelivered: typeof item.isDelivered === 'boolean' ? item.isDelivered : undefined,
          isDeliveryExempt: Boolean(item.isDeliveryExempt),
          notes: s.notes,
          createdAt:
            typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt))
              ? item.createdAt
              : nowIso,
          updatedAt: nowIso,
        });
      }

      const nextOrders = [
        ...addedList,
        ...baseOrders
          .filter((o) => !deletedSet.has(o.id))
          .map((o) => updatedById.get(o.id) || o),
      ];
      const nextDeletedIds = Array.from(
        new Set([
          ...state.deletedOrderIds.filter((id) => !addedList.some((a) => a.id === id)),
          ...deletedOrderIds,
        ])
      ).slice(-500);
      savePersistedDeletedIds(nextDeletedIds, runtimeDir);

      const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
      savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
      params.options?.onBroadcast?.('orders:updated', {
        ...state,
        orders: nextOrders,
        deletedOrderIds: nextDeletedIds,
        ordersUpdatedAt: nextOrdersUpdatedAt,
        hasPersistedOrdersMutation: true,
      });
      return {
        status: 200,
        body: { ok: true, ordersUpdatedAt: nextOrdersUpdatedAt, deletedOrderIds: nextDeletedIds },
      };
    }

    case 'delete-batch': {
      const orderIds = Array.isArray(body.orderIds)
        ? body.orderIds.map((x) => sanitizeTextInput(String(x || ''), 100)).filter(Boolean)
        : [];
      const deleteSet = new Set(orderIds);
      const nextOrders = state.orders.filter((o) => !deleteSet.has(o.id));
      const nextDeletedIds = Array.from(new Set([...state.deletedOrderIds, ...orderIds])).slice(-500);
      const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
      savePersistedDeletedIds(nextDeletedIds, runtimeDir);
      savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
      params.options?.onBroadcast?.('orders:updated', {
        ...state,
        orders: nextOrders,
        deletedOrderIds: nextDeletedIds,
        ordersUpdatedAt: nextOrdersUpdatedAt,
        hasPersistedOrdersMutation: true,
      });
      return {
        status: 200,
        body: { ok: true, ordersUpdatedAt: nextOrdersUpdatedAt, deletedOrderIds: nextDeletedIds },
      };
    }

    case 'lock': {
      const requestedUpdatedAt = Number(body.updatedAtMs);
      if (
        Number.isFinite(requestedUpdatedAt) &&
        requestedUpdatedAt > 0 &&
        state.sessionStatusUpdatedAt > 0 &&
        requestedUpdatedAt < state.sessionStatusUpdatedAt
      ) {
        return {
          status: 200,
          body: {
            ok: true,
            isOrdersLocked: state.isOrdersLocked,
            sessionStatus: state.sessionStatus,
            sessionStatusUpdatedAt: state.sessionStatusUpdatedAt,
          },
        };
      }
      const nextLocked = Boolean(body.locked);
      const nextStatus: SessionStatus = nextLocked ? 'sent' : 'open';
      const nextUpdatedAt = Math.max(
        Date.now(),
        Number.isFinite(requestedUpdatedAt) ? requestedUpdatedAt : 0,
        state.sessionStatusUpdatedAt
      );
      const excludeEndpoint =
        typeof body.excludeEndpoint === 'string' ? body.excludeEndpoint : undefined;
      savePersistedLockState(nextLocked, runtimeDir, nextUpdatedAt);
      savePersistedSessionStatus(nextStatus, runtimeDir, nextUpdatedAt);
      const nextState: PersistedAppState = {
        ...state,
        isOrdersLocked: nextLocked,
        sessionStatus: nextStatus,
        sessionStatusUpdatedAt: nextUpdatedAt,
      };
      params.options?.onBroadcast?.('lock:changed', nextState);
      params.options?.onBroadcastPush?.(nextLocked, excludeEndpoint, nextStatus);
      return {
        status: 200,
        body: {
          ok: true,
          isOrdersLocked: nextLocked,
          sessionStatus: nextStatus,
          sessionStatusUpdatedAt: nextUpdatedAt,
        },
      };
    }

    case 'session-status': {
      const requestedUpdatedAt = Number(body.updatedAtMs);
      if (
        Number.isFinite(requestedUpdatedAt) &&
        requestedUpdatedAt > 0 &&
        state.sessionStatusUpdatedAt > 0 &&
        requestedUpdatedAt < state.sessionStatusUpdatedAt
      ) {
        return {
          status: 200,
          body: {
            ok: true,
            sessionStatus: state.sessionStatus,
            isOrdersLocked: state.isOrdersLocked,
            sessionStatusUpdatedAt: state.sessionStatusUpdatedAt,
          },
        };
      }
      const rawStatus = String(body.status || 'open');
      const nextStatus: SessionStatus =
        rawStatus === 'sent' || rawStatus === 'arrived' ? rawStatus : 'open';
      const nextLocked = nextStatus !== 'open';
      const nextUpdatedAt = Math.max(
        Date.now(),
        Number.isFinite(requestedUpdatedAt) ? requestedUpdatedAt : 0,
        state.sessionStatusUpdatedAt
      );
      const excludeEndpoint =
        typeof body.excludeEndpoint === 'string' ? body.excludeEndpoint : undefined;
      savePersistedSessionStatus(nextStatus, runtimeDir, nextUpdatedAt);
      savePersistedLockState(nextLocked, runtimeDir, nextUpdatedAt);
      const nextState: PersistedAppState = {
        ...state,
        sessionStatus: nextStatus,
        isOrdersLocked: nextLocked,
        sessionStatusUpdatedAt: nextUpdatedAt,
      };
      params.options?.onBroadcast?.('session_status:changed', nextState);
      params.options?.onBroadcastPush?.(nextLocked, excludeEndpoint, nextStatus);
      return {
        status: 200,
        body: {
          ok: true,
          sessionStatus: nextStatus,
          isOrdersLocked: nextLocked,
          sessionStatusUpdatedAt: nextUpdatedAt,
        },
      };
    }

    case 'delivery': {
      const requestedUpdatedAt = Number(body.updatedAtMs);
      if (
        Number.isFinite(requestedUpdatedAt) &&
        requestedUpdatedAt > 0 &&
        state.deliveryUpdatedAt > 0 &&
        requestedUpdatedAt < state.deliveryUpdatedAt
      ) {
        return {
          status: 200,
          body: {
            ok: true,
            isDeliveryEnabled: state.isDeliveryEnabled,
            deliveryFee: state.deliveryFee,
            deliveryUpdatedAt: state.deliveryUpdatedAt,
          },
        };
      }
      const nextEnabled =
        typeof body.enabled === 'boolean' ? body.enabled : state.isDeliveryEnabled;
      let nextFee = state.deliveryFee;
      if (body.fee !== undefined) {
        const parsedFee = Number(body.fee);
        if (Number.isFinite(parsedFee) && parsedFee >= 0) {
          nextFee = Math.min(5000, Math.round(parsedFee * 100) / 100);
        }
      }
      const nextUpdatedAt = Math.max(
        Date.now(),
        Number.isFinite(requestedUpdatedAt) ? requestedUpdatedAt : 0,
        state.deliveryUpdatedAt
      );
      savePersistedDeliveryState(nextEnabled, nextFee, nextUpdatedAt, runtimeDir);
      const nextState: PersistedAppState = {
        ...state,
        isDeliveryEnabled: nextEnabled,
        deliveryFee: nextFee,
        deliveryUpdatedAt: nextUpdatedAt,
      };
      params.options?.onBroadcast?.('delivery:changed', nextState);
      return {
        status: 200,
        body: {
          ok: true,
          isDeliveryEnabled: nextEnabled,
          deliveryFee: nextFee,
          deliveryUpdatedAt: nextUpdatedAt,
        },
      };
    }

    case 'syrian-menu': {
      const requestedUpdatedAt = Number(body.updatedAtMs);
      if (
        Number.isFinite(requestedUpdatedAt) &&
        requestedUpdatedAt > 0 &&
        state.syrianMenuUpdatedAt > 0 &&
        requestedUpdatedAt < state.syrianMenuUpdatedAt
      ) {
        return {
          status: 200,
          body: {
            ok: true,
            isSyrianMenuEnabled: state.isSyrianMenuEnabled,
            syrianMenuUpdatedAt: state.syrianMenuUpdatedAt,
          },
        };
      }
      const nextEnabled =
        typeof body.enabled === 'boolean' ? body.enabled : state.isSyrianMenuEnabled;
      const nextUpdatedAt = Math.max(
        Date.now(),
        Number.isFinite(requestedUpdatedAt) ? requestedUpdatedAt : 0,
        state.syrianMenuUpdatedAt
      );
      savePersistedSyrianMenuState(nextEnabled, nextUpdatedAt, runtimeDir);
      const nextState: PersistedAppState = {
        ...state,
        isSyrianMenuEnabled: nextEnabled,
        syrianMenuUpdatedAt: nextUpdatedAt,
      };
      params.options?.onBroadcast?.('syrian_menu:changed', nextState);
      return {
        status: 200,
        body: {
          ok: true,
          isSyrianMenuEnabled: nextEnabled,
          syrianMenuUpdatedAt: nextUpdatedAt,
        },
      };
    }

    case 'vodafone-cash': {
      const requestedUpdatedAt = Number(body.updatedAtMs);
      if (
        Number.isFinite(requestedUpdatedAt) &&
        requestedUpdatedAt > 0 &&
        state.vodafoneCashUpdatedAt > 0 &&
        requestedUpdatedAt < state.vodafoneCashUpdatedAt
      ) {
        return {
          status: 200,
          body: {
            ok: true,
            vodafoneCashNumber: state.vodafoneCashNumber,
            vodafoneCashName: state.vodafoneCashName,
            vodafoneCashUpdatedAt: state.vodafoneCashUpdatedAt,
          },
        };
      }
      const rawNumber = toEnglishDigits(String(body.number ?? state.vodafoneCashNumber ?? ''));
      const cleanNumber = sanitizeTextInput(rawNumber.replace(/[^0-9+\-\s]/g, ''), 24).trim();
      const cleanName = sanitizeTextInput(String(body.name ?? state.vodafoneCashName ?? ''), 60).trim();
      const nextUpdatedAt = Math.max(
        Date.now(),
        Number.isFinite(requestedUpdatedAt) ? requestedUpdatedAt : 0,
        state.vodafoneCashUpdatedAt
      );
      savePersistedVodafoneCashState(cleanNumber, cleanName, nextUpdatedAt, runtimeDir);
      const nextState: PersistedAppState = {
        ...state,
        vodafoneCashNumber: cleanNumber,
        vodafoneCashName: cleanName,
        vodafoneCashUpdatedAt: nextUpdatedAt,
      };
      params.options?.onBroadcast?.('vodafone_cash:changed', nextState);
      return {
        status: 200,
        body: {
          ok: true,
          vodafoneCashNumber: cleanNumber,
          vodafoneCashName: cleanName,
          vodafoneCashUpdatedAt: nextUpdatedAt,
        },
      };
    }

    case 'clear': {
      const serverNow = Date.now();
      const rawClientCleared = Number(body.clearedAtMs);
      const boundedClientCleared =
        Number.isFinite(rawClientCleared) && rawClientCleared > 0
          ? Math.min(rawClientCleared, serverNow + 2000)
          : 0;
      const nextClearedAtMs = Math.max(
        serverNow,
        boundedClientCleared,
        state.ordersUpdatedAt + 1,
        state.lastClearedAtMs + 1
      );
      savePersistedOrders([], runtimeDir, nextClearedAtMs);
      savePersistedDeletedIds([], runtimeDir);
      savePersistedSessionStatus('open', runtimeDir, nextClearedAtMs);
      savePersistedLockState(false, runtimeDir, nextClearedAtMs);
      savePersistedClearEpoch(nextClearedAtMs, runtimeDir);
      const nextState: PersistedAppState = {
        ...state,
        orders: [],
        deletedOrderIds: [],
        ordersUpdatedAt: nextClearedAtMs,
        hasPersistedOrdersMutation: true,
        sessionStatus: 'open',
        isOrdersLocked: false,
        sessionStatusUpdatedAt: nextClearedAtMs,
        lastClearedAtMs: nextClearedAtMs,
      };
      params.options?.onBroadcast?.('orders:cleared', nextState);
      return {
        status: 200,
        body: {
          ok: true,
          ordersUpdatedAt: nextClearedAtMs,
          hasPersistedOrdersMutation: true,
          sessionStatus: 'open',
          isOrdersLocked: false,
          sessionStatusUpdatedAt: nextClearedAtMs,
          lastClearedAtMs: nextClearedAtMs,
          deletedOrderIds: [],
        },
      };
    }

    default:
      return { status: 404, body: { error: 'Endpoint not found' } };
  }
}
