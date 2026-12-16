import type { PaymentMethod, RoommateOrderItem, SessionStatus } from '../types/orders.ts';
import {
  canUserModifyOrder,
  validateOrderItemInput,
} from '../utils/orderAggregator.ts';
import { sanitizeTextInput } from '../utils/emailOtpService.ts';
import {
  DEFAULT_RUNTIME_DATA_DIR,
  extractBearerToken,
  verifySupervisorSessionToken,
} from './supervisorAuth.ts';
import {
  loadFullAppState,
  savePersistedClearEpoch,
  savePersistedDeliveryState,
  savePersistedLockState,
  savePersistedOrders,
  savePersistedSessionStatus,
  savePersistedSyrianMenuState,
  type PersistedAppState,
} from './ordersStore.ts';

export type OrderBroadcastEventType =
  | 'orders:updated'
  | 'orders:cleared'
  | 'lock:changed'
  | 'session_status:changed'
  | 'delivery:changed'
  | 'syrian_menu:changed';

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
    lastClearedAtMs: state.lastClearedAtMs,
  };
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

  if (mode === 'master') {
    if (!isSupervisorRequest(params.headers, params.options)) {
      return unauthorizedSupervisorResult();
    }
    return {
      status: 200,
      body: {
        orders: state.orders,
        ...buildPublicStateSlice(state),
      },
    };
  }

  const rawDeviceId = Array.isArray(params.query.deviceId)
    ? params.query.deviceId[0]
    : params.query.deviceId;
  const deviceId = sanitizeTextInput(String(rawDeviceId || ''), 160).trim();

  const myDeviceOrders = deviceId
    ? state.orders.filter((order) => order.deviceId && order.deviceId === deviceId)
    : [];

  // Strictly omit other students' orders/PII in student mode
  return {
    status: 200,
    body: {
      orders: myDeviceOrders,
      ...buildPublicStateSlice(state),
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
  const isSupervisor = isSupervisorRequest(params.headers, params.options);

  if (!isSupervisor && (state.isOrdersLocked || state.sessionStatus !== 'open')) {
    return {
      status: 403,
      body: {
        error: 'الطلبات مقفولة حالياً من المشرف — لا يمكن إضافة طلبات جديدة.',
      },
    };
  }

  const body = params.body || {};
  const deviceId = sanitizeTextInput(String(body.deviceId || ''), 160).trim();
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

  if (existing && !isSupervisor && existing.deviceId !== deviceId) {
    return {
      status: 403,
      body: { error: 'غير مسموح بتعديل طلب طالب آخر' },
    };
  }

  const createdAtIso =
    typeof body.createdAt === 'string' && Number.isFinite(Date.parse(body.createdAt))
      ? body.createdAt
      : existing?.createdAt || new Date().toISOString();

  const newOrder: RoommateOrderItem = {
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
  const nextOrdersUpdatedAt = Math.max(Date.now(), state.ordersUpdatedAt + 1);
  savePersistedOrders(nextOrders, runtimeDir, nextOrdersUpdatedAt);
  const nextState: PersistedAppState = {
    ...state,
    orders: nextOrders,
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
  const isSupervisor = isSupervisorRequest(params.headers, params.options);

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

  const deviceId = sanitizeTextInput(String(params.body?.deviceId || ''), 160).trim();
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
  const isSupervisor = isSupervisorRequest(params.headers, params.options);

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
    return { status: 200, body: { ok: true } };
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

  const deviceId = sanitizeTextInput(
    String(rawQueryDevice || params.body?.deviceId || ''),
    160
  ).trim();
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

export function handleOrderActionRequest(params: {
  action: string;
  body: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  options?: HandlerOptions;
}): HandlerResult {
  const runtimeDir = params.options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const state = loadFullAppState(runtimeDir);
  const body = params.body || {};

  if (params.action === 'student-payment') {
    if (state.isOrdersLocked || state.sessionStatus !== 'open') {
      return {
        status: 403,
        body: { error: 'الطلبات مقفولة حالياً من المشرف.' },
      };
    }
    const deviceId = sanitizeTextInput(String(body.deviceId || ''), 160).trim();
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
      const nowIso = new Date().toISOString();
      let assignedFirst = false;

      const nextOrders = state.orders.map((o) => {
        if (!orderIds.includes(o.id)) return o;
        if (action === 'mark_paid') {
          return { ...o, isPaid: true, updatedAt: nowIso };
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
      const nextOrders = state.orders.map((o) =>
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
      const nextOrders = state.orders.map((o) =>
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

    case 'clear': {
      const nextClearedAtMs = Math.max(
        Date.now(),
        Number(body.clearedAtMs) || 0,
        state.ordersUpdatedAt + 1,
        state.lastClearedAtMs + 1
      );
      savePersistedOrders([], runtimeDir, nextClearedAtMs);
      savePersistedSessionStatus('open', runtimeDir, nextClearedAtMs);
      savePersistedLockState(false, runtimeDir, nextClearedAtMs);
      savePersistedClearEpoch(nextClearedAtMs, runtimeDir);
      const nextState: PersistedAppState = {
        ...state,
        orders: [],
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
        },
      };
    }

    default:
      return { status: 404, body: { error: 'Endpoint not found' } };
  }
}
