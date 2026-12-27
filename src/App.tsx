import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  DORM_ROOMS,
  type DormRoom,
  type OrderCategory,
  type PaymentMethod,
  type RoommateFinancialSummary,
  type RoommateOrderItem,
  type SessionStatus,
  type SupervisorStudentEditDraft,
} from './types/orders';
import {
  aggregateOrdersForMaster,
  applySupervisorStudentEdits,
  calculateRoommateSummaries,
  calculateSessionFinancials,
  normalizeArabicItemName,
  canUserModifyOrder,
  canModifyOrdersInSession,
  getNextSessionStatus,
  getSessionStatusLabelAr,
  compareOrderItemsBySectionAndPrice,
  countSandwichesAndSauces,
  shouldApplyRemoteToggleUpdate,
  filterOrdersAfterClearEpoch,
  clampClearEpochMs,
  resolveEffectiveClearEpoch,
  mergeDraftItemIntoCart,
  prepareOrdersForSupervisorSubmission,
  reconcileMasterOrdersFromServer,
  reconcileStudentOrdersFromServer,
} from './utils/orderAggregator';
import {
  sanitizeTextInput,
  normalizeDormRoomInput,
  toEnglishDigits,
  verifySessionPayload,
  createVerifiedSessionPayload,
  validateStudentProfileInput,
  isReservedPlaceholderName,
  isOwnerAccountEmail,
  PROFILE_LAST_EDITED_AT_KEY,
} from './utils/emailOtpService';
import { TopBar, type AppEdition, type ThemeMode } from './components/TopBar';
import { SessionToolbar } from './components/SessionToolbar';
import { SessionStatusStepper } from './components/SessionStatusStepper';
import { OrderSummaryModal } from './components/OrderSummaryModal';
import { StudentProfileModal } from './components/StudentProfileModal';
import {
  OrderFormCard,
  SAVED_STUDENT_NAME_KEY,
  SAVED_STUDENT_ROOM_KEY,
  SAVED_STUDENT_EMAIL_KEY,
} from './components/OrderFormCard';
import { MasterAggregatedView } from './components/MasterAggregatedView';
import { CashSettlementView } from './components/CashSettlementView';
import { StudentDeliveryView } from './components/StudentDeliveryView';
import { PWAInstallModal } from './components/PWAInstallModal';
import {
  EntryScreen,
  REGISTERED_ACCOUNTS_KEY,
  VERIFIED_SESSION_STORAGE_KEY,
  SAVED_STUDENT_PASSWORD_KEY,
} from './components/EntryScreen';
import { Footer } from './components/Footer';
import { usePWAInstall } from './hooks/usePWAInstall';
import {
  ensureNotificationPermission,
  playSupervisorLockSound,
  registerBackgroundPushSubscription,
  scheduleDelayedBackgroundPushTest,
  triggerSupervisorLockNotification,
  triggerSessionStatusNotification,
  unlockNotificationAudioOnInteraction,
} from './utils/supervisorNotifications';

const DEFAULT_SESSION_ID = 'sakan-orders-2026-clean-v10';
const FIREBASE_OPTED_IN_KEY = 'sakan_firebase_opted_in_v1';
type FirebaseModule = typeof import('./lib/firebase');

const LOCAL_STORAGE_DEVICE_ID_KEY = 'sakan_phone_device_id_v1';
const LOCAL_STORAGE_BASE_PHONE_ID_KEY = 'sakan_base_phone_id_v1';
const STUDENT_DRAFT_ORDERS_KEY = 'sakan_student_draft_orders_v1';
const STUDENT_SENT_ORDERS_KEY = 'sakan_student_sent_orders_v1';
const MASTER_ALL_ORDERS_KEY = 'sakan_master_all_orders_v1';
const SUPERVISOR_CLEAR_EPOCH_KEY = 'sakan_supervisor_clear_epoch_v1';
const DELETED_ORDER_IDS_KEY = 'sakan_deleted_order_ids_v1';
const STUDENT_AUTH_TOKEN_KEY = 'sakan_student_auth_token_v1';

function readStoredOrdersList(storageKey: string): RoommateOrderItem[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RoommateOrderItem[]) : [];
  } catch {
    return [];
  }
}

function readStoredClearEpoch(): number {
  try {
    const v = Number(localStorage.getItem(SUPERVISOR_CLEAR_EPOCH_KEY));
    if (!Number.isFinite(v) || v <= 0) return 0;
    const clamped = clampClearEpochMs(v, Date.now());
    if (clamped !== v) {
      localStorage.setItem(SUPERVISOR_CLEAR_EPOCH_KEY, String(clamped));
    }
    return clamped;
  } catch {
    return 0;
  }
}

function readStoredDeletedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(DELETED_ORDER_IDS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function getOrCreateBasePhoneId(): string {
  if (typeof window === 'undefined') return 'dev_server';
  const params = new URLSearchParams(window.location.search);
  const queryDevice = params.get('device');
  if (queryDevice && queryDevice.trim()) {
    return sanitizeTextInput(queryDevice, 64);
  }
  try {
    const existingBase = localStorage.getItem(LOCAL_STORAGE_BASE_PHONE_ID_KEY);
    if (existingBase && existingBase.trim()) {
      return sanitizeTextInput(existingBase, 64);
    }
    const generated = `phone_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(LOCAL_STORAGE_BASE_PHONE_ID_KEY, generated);
    return generated;
  } catch {
    return `phone_${Date.now()}`;
  }
}

function computeProfileDeviceId(name: string, room: string): string {
  const baseId = getOrCreateBasePhoneId();
  const cleanName = normalizeArabicItemName(name) || sanitizeTextInput(name, 60);
  const cleanRoom = sanitizeTextInput(room, 10);
  if (!cleanName || !cleanRoom) return baseId;
  return `${baseId}__${cleanName}__${cleanRoom}`;
}

function getOrCreatePhoneDeviceId(): string {
  if (typeof window === 'undefined') return 'dev_server';
  try {
    const savedName = sanitizeTextInput(localStorage.getItem(SAVED_STUDENT_NAME_KEY) || '', 60);
    const savedRoom = sanitizeTextInput(localStorage.getItem(SAVED_STUDENT_ROOM_KEY) || '', 10);
    if (savedName && savedRoom) {
      const profileId = computeProfileDeviceId(savedName, savedRoom);
      localStorage.setItem(LOCAL_STORAGE_DEVICE_ID_KEY, profileId);
      return profileId;
    }
    const existing = localStorage.getItem(LOCAL_STORAGE_DEVICE_ID_KEY);
    if (existing && existing.trim()) {
      return sanitizeTextInput(existing, 160);
    }
    const generated = getOrCreateBasePhoneId();
    localStorage.setItem(LOCAL_STORAGE_DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return `phone_${Date.now()}`;
  }
}

const STANDALONE_LOGIN_DONE_KEY = 'sakan_standalone_login_completed_v20';
const BROWSER_LOGIN_DONE_KEY = 'sakan_browser_login_completed_v20';

// One-time cleanup of legacy student profile keys and unverified login flags
if (typeof window !== 'undefined') {
  try {
    localStorage.removeItem('sakan_saved_student_name_v1');
    localStorage.removeItem('sakan_saved_student_room_v1');
    localStorage.removeItem('sakan_saved_student_name_v2');
    localStorage.removeItem('sakan_saved_student_room_v2');
    localStorage.removeItem('sakan_saved_student_email_v2');
    localStorage.removeItem('sakan_registered_student_accounts_v1');
    localStorage.removeItem('sakan_registered_student_accounts_v2');
    localStorage.removeItem('sakan_registered_student_accounts_v3');
    localStorage.removeItem('sakan_verified_session_v8');
    localStorage.removeItem('sakan_standalone_login_completed_v3');
    localStorage.removeItem('sakan_browser_login_completed_v3');
    localStorage.removeItem('sakan_standalone_login_completed_v4');
    localStorage.removeItem('sakan_browser_login_completed_v4');
    localStorage.removeItem('sakan_standalone_login_completed_v5');
    localStorage.removeItem('sakan_browser_login_completed_v5');
    localStorage.removeItem('sakan_standalone_login_completed_v6');
    localStorage.removeItem('sakan_browser_login_completed_v6');
    localStorage.removeItem('sakan_standalone_login_completed_v7');
    localStorage.removeItem('sakan_browser_login_completed_v7');
    localStorage.removeItem('sakan_standalone_login_completed_v8');
    localStorage.removeItem('sakan_browser_login_completed_v8');
  } catch {
    // ignore
  }
}

function isStandaloneAppMode(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    Boolean((window.navigator as unknown as { standalone?: boolean }).standalone) ||
    params.get('source') === 'pwa'
  );
}

/**
 * Authentication (1):
 * Verifies that login was genuinely completed after OTP verification,
 * with a valid signed session payload and non-empty student profile.
 */
function hasCompletedFirstLogin(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const key = isStandaloneAppMode()
      ? STANDALONE_LOGIN_DONE_KEY
      : BROWSER_LOGIN_DONE_KEY;
    if (localStorage.getItem(key) !== 'true') {
      return false;
    }
    const rawSession = localStorage.getItem(VERIFIED_SESSION_STORAGE_KEY);
    if (!rawSession) return false;
    const parsed = JSON.parse(rawSession);
    const verified = verifySessionPayload(parsed);
    return verified.valid;
  } catch {
    return false;
  }
}

function getInitialEditionFromUrl(): AppEdition {
  if (typeof window === 'undefined') return 'student';
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') || params.get('view');
  if (mode === 'master') return 'master';
  return 'student';
}

function getSavedStudentName(): string {
  try {
    const cleaned = sanitizeTextInput(localStorage.getItem(SAVED_STUDENT_NAME_KEY) || '', 60);
    if (!cleaned || isReservedPlaceholderName(cleaned)) return '';
    return cleaned;
  } catch {
    return '';
  }
}

function getSavedStudentRoom(): DormRoom | '' {
  try {
    const val = sanitizeTextInput(localStorage.getItem(SAVED_STUDENT_ROOM_KEY) || '', 20);
    return (normalizeDormRoomInput(val) as DormRoom) || '';
  } catch {
    return '';
  }
}

function getSavedStudentEmail(): string {
  try {
    return sanitizeTextInput(localStorage.getItem(SAVED_STUDENT_EMAIL_KEY) || '', 120).toLowerCase();
  } catch {
    return '';
  }
}

export default function App() {
  const [deviceId, setDeviceId] = useState<string>(getOrCreatePhoneDeviceId);
  const [lastClearedAtMs, setLastClearedAtMs] = useState<number>(readStoredClearEpoch);
  const lastClearedAtMsRef = useRef<number>(lastClearedAtMs);
  lastClearedAtMsRef.current = lastClearedAtMs;
  const deletedOrderIdsRef = useRef<Set<string>>(readStoredDeletedIds());

  const [draftStudentOrders, setDraftStudentOrders] = useState<RoommateOrderItem[]>(() =>
    filterOrdersAfterClearEpoch(readStoredOrdersList(STUDENT_DRAFT_ORDERS_KEY), readStoredClearEpoch())
  );
  const [persistedSentOrders, setPersistedSentOrders] = useState<RoommateOrderItem[]>(() => {
    const deleted = readStoredDeletedIds();
    return filterOrdersAfterClearEpoch(
      readStoredOrdersList(STUDENT_SENT_ORDERS_KEY),
      readStoredClearEpoch()
    ).filter((o) => !deleted.has(o.id));
  });
  const [myStudentOrders, setMyStudentOrders] = useState<RoommateOrderItem[]>(() => {
    const deleted = readStoredDeletedIds();
    return filterOrdersAfterClearEpoch(
      readStoredOrdersList(STUDENT_SENT_ORDERS_KEY),
      readStoredClearEpoch()
    ).filter((o) => !deleted.has(o.id));
  });
  const [masterAllOrders, setMasterAllOrders] = useState<RoommateOrderItem[]>(() => {
    const deleted = readStoredDeletedIds();
    return filterOrdersAfterClearEpoch(
      readStoredOrdersList(MASTER_ALL_ORDERS_KEY),
      readStoredClearEpoch()
    ).filter((o) => !deleted.has(o.id));
  });
  const masterAllOrdersRef = useRef<RoommateOrderItem[]>(masterAllOrders);
  masterAllOrdersRef.current = masterAllOrders;
  const [firestoreMasterOrders, setFirestoreMasterOrders] = useState<RoommateOrderItem[]>([]);

  const [savedStudentName, setSavedStudentName] = useState<string>(getSavedStudentName);
  const [savedStudentRoom, setSavedStudentRoom] = useState<DormRoom | ''>(getSavedStudentRoom);
  const [savedStudentEmail, setSavedStudentEmail] = useState<string>(getSavedStudentEmail);
  const [studentOrderSubmittedMsg, setStudentOrderSubmittedMsg] = useState<string | null>(null);
  const [submitOrderError, setSubmitOrderError] = useState<string | null>(null);

  const [edition, setEdition] = useState<AppEdition>(getInitialEditionFromUrl);
  const [showEntryScreen, setShowEntryScreen] = useState<boolean>(() => {
    if (getInitialEditionFromUrl() === 'master') return false;
    const existingName = getSavedStudentName();
    const existingRoom = getSavedStudentRoom();
    if (!hasCompletedFirstLogin() || !existingName || !existingRoom) {
      return true;
    }
    return false;
  });
  const [isMasterUnlocked, setIsMasterUnlocked] = useState(false);
  const [isSupervisorNeedsSetup, setIsSupervisorNeedsSetup] = useState(false);
  const [supervisorConfirmPasscode, setSupervisorConfirmPasscode] = useState('');
  const [supervisorToken, setSupervisorToken] = useState<string | null>(null);
  const supervisorTokenRef = useRef<string | null>(null);
  supervisorTokenRef.current = supervisorToken;
  const [studentToken, setStudentToken] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem(STUDENT_AUTH_TOKEN_KEY);
      return saved && saved.trim() ? saved.trim() : null;
    } catch {
      return null;
    }
  });
  const studentTokenRef = useRef<string | null>(studentToken);
  studentTokenRef.current = studentToken;
  const [isSupervisorAuthLoading, setIsSupervisorAuthLoading] = useState(false);
  const [sessionStatus, setSessionStatus] = useState<SessionStatus>('open');
  const [isOrdersLocked, setIsOrdersLocked] = useState(false);
  const [isSummaryModalOpen, setIsSummaryModalOpen] = useState(false);
  const [firebaseOptedIn, setFirebaseOptedIn] = useState<boolean>(() => {
    try {
      return localStorage.getItem(FIREBASE_OPTED_IN_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [isFirebaseConnected, setIsFirebaseConnected] = useState<boolean>(false);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [isDeliveryEnabled, setIsDeliveryEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sakan_delivery_enabled_v1') === 'true';
    } catch {
      return false;
    }
  });
  const [deliveryFee, setDeliveryFee] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('sakan_delivery_fee_v1'));
      return Number.isFinite(saved) && saved >= 0 ? saved : 5;
    } catch {
      return 5;
    }
  });
  const [isSyrianMenuEnabled, setIsSyrianMenuEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sakan_syrian_menu_enabled_v1') === 'true';
    } catch {
      return false;
    }
  });
  const [vodafoneCashNumber, setVodafoneCashNumber] = useState<string>(() => {
    try {
      return localStorage.getItem('sakan_vodafone_cash_number_v1') || '';
    } catch {
      return '';
    }
  });
  const [vodafoneCashName, setVodafoneCashName] = useState<string>(() => {
    try {
      return localStorage.getItem('sakan_vodafone_cash_name_v1') || '';
    } catch {
      return '';
    }
  });
  const [copiedVodafoneRecently, setCopiedVodafoneRecently] = useState<boolean>(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState<boolean>(false);
  const [profileLastEditedAtMs, setProfileLastEditedAtMs] = useState<number | null>(() => {
    try {
      const raw = Number(localStorage.getItem(PROFILE_LAST_EDITED_AT_KEY));
      if (Number.isFinite(raw) && raw > 0) return raw;
    } catch {
      // ignore
    }
    return null;
  });
  const [passcodeInput, setPasscodeInput] = useState('');
  const [passcodeError, setPasscodeError] = useState<string | null>(null);
  const [copiedSummaryRecently, setCopiedSummaryRecently] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [deleteOrderSignal, setDeleteOrderSignal] = useState<number>(0);
  const [isNotifBannerDismissed, setIsNotifBannerDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sakan_dismissed_notif_banner_v1') === 'true';
    } catch {
      return false;
    }
  });
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });
  const [backgroundTestPending, setBackgroundTestPending] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('sakan_theme_mode_v1');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore
    }
    return 'dark';
  });

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode = prev === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem('sakan_theme_mode_v1', next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.style.colorScheme = theme;
      document.body.style.backgroundColor = theme === 'dark' ? '#090b10' : '#f8fafc';
      document.body.style.color = theme === 'dark' ? '#f8fafc' : '#0f172a';
    }
  }, [theme]);

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const { isInstallable, isInstalled, install } = usePWAInstall();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const myPushSubRef = useRef<PushSubscriptionJSON | null>(null);
  const firebaseModuleRef = useRef<FirebaseModule | null>(null);
  const firebaseUidRef = useRef<string>('sakan_default_owner');
  const lastKnownLockRef = useRef<boolean | null>(null);
  const lastKnownSessionStatusRef = useRef<SessionStatus | null>(null);
  const initialSyncSettledRef = useRef<boolean>(false);
  const lastLocalDeliveryWriteMsRef = useRef<number>(0);
  const lastDeliveryUpdatedAtMsRef = useRef<number>(0);
  const lastLocalSyrianWriteMsRef = useRef<number>(0);
  const lastSyrianUpdatedAtMsRef = useRef<number>(0);
  const lastLocalVodafoneWriteMsRef = useRef<number>(0);
  const lastVodafoneUpdatedAtMsRef = useRef<number>(0);
  const lastLocalLockWriteMsRef = useRef<number>(0);
  const lastLockUpdatedAtMsRef = useRef<number>(0);
  const lastMasterOrdersUpdatedAtRef = useRef<number>(0);
  const lastLocalMasterOrdersWriteMsRef = useRef<number>(0);
  const lastLocalStudentOrdersWriteMsRef = useRef<number>(0);
  const masterFetchSeqRef = useRef<number>(0);
  const studentFetchSeqRef = useRef<number>(0);
  const sessionStatusRef = useRef<SessionStatus>(sessionStatus);
  sessionStatusRef.current = sessionStatus;
  const isOrdersLockedRef = useRef<boolean>(isOrdersLocked);
  isOrdersLockedRef.current = isOrdersLocked;
  const editionRef = useRef<AppEdition>(edition);
  editionRef.current = edition;
  const deliveryFeeRef = useRef<number>(deliveryFee);
  deliveryFeeRef.current = deliveryFee;

  const applyIncomingDeliveryState = useCallback(
    (enabled: boolean, fee: number, incomingUpdatedAtMs: number = 0) => {
      if (
        !shouldApplyRemoteToggleUpdate({
          incomingUpdatedAtMs,
          lastKnownUpdatedAtMs: lastDeliveryUpdatedAtMsRef.current,
          lastLocalWriteMs: lastLocalDeliveryWriteMsRef.current,
        })
      ) {
        return;
      }
      const cleanFee = Math.max(0, Math.round((Number(fee) || 0) * 100) / 100);
      if (incomingUpdatedAtMs > lastDeliveryUpdatedAtMsRef.current) {
        lastDeliveryUpdatedAtMsRef.current = incomingUpdatedAtMs;
      }
      setIsDeliveryEnabled(enabled);
      setDeliveryFee(cleanFee);
      try {
        localStorage.setItem('sakan_delivery_enabled_v1', enabled ? 'true' : 'false');
        localStorage.setItem('sakan_delivery_fee_v1', String(cleanFee));
        if (incomingUpdatedAtMs > 0) {
          localStorage.setItem('sakan_delivery_updated_at_v1', String(incomingUpdatedAtMs));
        }
      } catch {
        // ignore
      }
    },
    []
  );

  const applyIncomingSyrianMenuState = useCallback(
    (enabled: boolean, incomingUpdatedAtMs: number = 0) => {
      if (
        !shouldApplyRemoteToggleUpdate({
          incomingUpdatedAtMs,
          lastKnownUpdatedAtMs: lastSyrianUpdatedAtMsRef.current,
          lastLocalWriteMs: lastLocalSyrianWriteMsRef.current,
        })
      ) {
        return;
      }
      if (incomingUpdatedAtMs > lastSyrianUpdatedAtMsRef.current) {
        lastSyrianUpdatedAtMsRef.current = incomingUpdatedAtMs;
      }
      setIsSyrianMenuEnabled(enabled);
      try {
        localStorage.setItem('sakan_syrian_menu_enabled_v1', enabled ? 'true' : 'false');
        if (incomingUpdatedAtMs > 0) {
          localStorage.setItem('sakan_syrian_updated_at_v1', String(incomingUpdatedAtMs));
        }
      } catch {
        // ignore
      }
    },
    []
  );

  const applyIncomingVodafoneCashState = useCallback(
    (number: string, name: string, incomingUpdatedAtMs: number = 0) => {
      if (
        !shouldApplyRemoteToggleUpdate({
          incomingUpdatedAtMs,
          lastKnownUpdatedAtMs: lastVodafoneUpdatedAtMsRef.current,
          lastLocalWriteMs: lastLocalVodafoneWriteMsRef.current,
        })
      ) {
        return;
      }
      const cleanNumber = sanitizeTextInput(toEnglishDigits(number || '').replace(/[^0-9+\-\s]/g, ''), 24).trim();
      const cleanName = sanitizeTextInput(name || '', 60).trim();
      if (incomingUpdatedAtMs > lastVodafoneUpdatedAtMsRef.current) {
        lastVodafoneUpdatedAtMsRef.current = incomingUpdatedAtMs;
      }
      setVodafoneCashNumber(cleanNumber);
      setVodafoneCashName(cleanName);
      try {
        localStorage.setItem('sakan_vodafone_cash_number_v1', cleanNumber);
        localStorage.setItem('sakan_vodafone_cash_name_v1', cleanName);
        if (incomingUpdatedAtMs > 0) {
          localStorage.setItem('sakan_vodafone_cash_updated_at_v1', String(incomingUpdatedAtMs));
        }
      } catch {
        // ignore
      }
    },
    []
  );

  const persistDrafts = useCallback(
    (updater: RoommateOrderItem[] | ((prev: RoommateOrderItem[]) => RoommateOrderItem[])) => {
      setDraftStudentOrders((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        try {
          localStorage.setItem(STUDENT_DRAFT_ORDERS_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    []
  );

  const persistSentVault = useCallback(
    (updater: RoommateOrderItem[] | ((prev: RoommateOrderItem[]) => RoommateOrderItem[])) => {
      setPersistedSentOrders((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        try {
          localStorage.setItem(STUDENT_SENT_ORDERS_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    []
  );

  const persistMasterOrders = useCallback(
    (updater: RoommateOrderItem[] | ((prev: RoommateOrderItem[]) => RoommateOrderItem[])) => {
      setMasterAllOrders((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        try {
          localStorage.setItem(MASTER_ALL_ORDERS_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    []
  );

  const markOrdersDeletedLocally = useCallback((orderIds: string[]) => {
    let added = false;
    for (const orderId of orderIds) {
      if (orderId && !deletedOrderIdsRef.current.has(orderId)) {
        deletedOrderIdsRef.current.add(orderId);
        added = true;
      }
    }
    if (added) {
      try {
        localStorage.setItem(
          DELETED_ORDER_IDS_KEY,
          JSON.stringify(Array.from(deletedOrderIdsRef.current).slice(-500))
        );
      } catch {
        // ignore
      }
    }
  }, []);

  const markOrderDeletedLocally = useCallback(
    (orderId: string) => {
      markOrdersDeletedLocally([orderId]);
    },
    [markOrdersDeletedLocally]
  );

  const syncDeletedIdsFromServer = useCallback(
    (rawIds: unknown) => {
      if (!Array.isArray(rawIds) || rawIds.length === 0) return [] as string[];
      const ids = rawIds.map((x) => String(x || '').trim()).filter(Boolean);
      if (ids.length === 0) return [] as string[];
      markOrdersDeletedLocally(ids);
      const deletedSet = new Set(ids);
      persistSentVault((prev) => prev.filter((o) => !deletedSet.has(o.id)));
      setMyStudentOrders((prev) => prev.filter((o) => !deletedSet.has(o.id)));
      persistMasterOrders((prev) => prev.filter((o) => !deletedSet.has(o.id)));
      setFirestoreMasterOrders((prev) => prev.filter((o) => !deletedSet.has(o.id)));
      return ids;
    },
    [markOrdersDeletedLocally, persistSentVault, persistMasterOrders]
  );

  const applyClearEpoch = useCallback(
    (incomingClearedAtMs: number) => {
      if (!Number.isFinite(incomingClearedAtMs) || incomingClearedAtMs <= 0) return;
      if (incomingClearedAtMs <= lastClearedAtMsRef.current) return;

      lastClearedAtMsRef.current = incomingClearedAtMs;
      setLastClearedAtMs(incomingClearedAtMs);
      lastMasterOrdersUpdatedAtRef.current = Math.max(
        lastMasterOrdersUpdatedAtRef.current,
        incomingClearedAtMs
      );
      deletedOrderIdsRef.current = new Set();
      try {
        localStorage.setItem(SUPERVISOR_CLEAR_EPOCH_KEY, String(incomingClearedAtMs));
        localStorage.removeItem(DELETED_ORDER_IDS_KEY);
      } catch {
        // ignore
      }

      persistDrafts((prev) => filterOrdersAfterClearEpoch(prev, incomingClearedAtMs));
      persistSentVault((prev) => filterOrdersAfterClearEpoch(prev, incomingClearedAtMs));
      setMyStudentOrders((prev) => filterOrdersAfterClearEpoch(prev, incomingClearedAtMs));
      persistMasterOrders((prev) => filterOrdersAfterClearEpoch(prev, incomingClearedAtMs));
      setFirestoreMasterOrders((prev) => filterOrdersAfterClearEpoch(prev, incomingClearedAtMs));
      setStudentOrderSubmittedMsg(null);
    },
    [persistDrafts, persistSentVault, persistMasterOrders]
  );

  const handleSubscribedPush = useCallback((subJson: PushSubscriptionJSON) => {
    myPushSubRef.current = subJson;
  }, []);

  const handleDismissNotifBanner = () => {
    setIsNotifBannerDismissed(true);
    try {
      localStorage.setItem('sakan_dismissed_notif_banner_v1', 'true');
    } catch {
      // ignore
    }
  };

  const applyIncomingLockState = useCallback(
    (
      nextLocked: boolean,
      forceNotify = false,
      fromPushSw = false,
      incomingUpdatedAtMs: number = 0
    ) => {
      if (
        !fromPushSw &&
        !shouldApplyRemoteToggleUpdate({
          incomingUpdatedAtMs,
          lastKnownUpdatedAtMs: lastLockUpdatedAtMsRef.current,
          lastLocalWriteMs: lastLocalLockWriteMsRef.current,
        })
      ) {
        return;
      }
      if (incomingUpdatedAtMs > lastLockUpdatedAtMsRef.current) {
        lastLockUpdatedAtMsRef.current = incomingUpdatedAtMs;
        try {
          localStorage.setItem('sakan_session_status_updated_at_v1', String(incomingUpdatedAtMs));
        } catch {
          // ignore
        }
      }
      const prevLocked = lastKnownLockRef.current;
      lastKnownLockRef.current = nextLocked;
      isOrdersLockedRef.current = nextLocked;
      setIsOrdersLocked(nextLocked);

      if (
        forceNotify ||
        (initialSyncSettledRef.current && prevLocked !== null && prevLocked !== nextLocked)
      ) {
        triggerSupervisorLockNotification(nextLocked, false, {
          isSupervisor: editionRef.current === 'master',
          fromPushSw,
        });
      }
    },
    []
  );

  const applyIncomingSessionStatus = useCallback(
    (
      nextStatus: SessionStatus,
      forceNotify = false,
      fromPushSw = false,
      incomingUpdatedAtMs: number = 0
    ) => {
      if (
        !fromPushSw &&
        !shouldApplyRemoteToggleUpdate({
          incomingUpdatedAtMs,
          lastKnownUpdatedAtMs: lastLockUpdatedAtMsRef.current,
          lastLocalWriteMs: lastLocalLockWriteMsRef.current,
        })
      ) {
        return;
      }
      if (incomingUpdatedAtMs > lastLockUpdatedAtMsRef.current) {
        lastLockUpdatedAtMsRef.current = incomingUpdatedAtMs;
        try {
          localStorage.setItem('sakan_session_status_updated_at_v1', String(incomingUpdatedAtMs));
        } catch {
          // ignore
        }
      }
      const prevStatus = lastKnownSessionStatusRef.current;
      lastKnownSessionStatusRef.current = nextStatus;
      sessionStatusRef.current = nextStatus;
      setSessionStatus(nextStatus);
      const lockedByStatus = nextStatus !== 'open';
      lastKnownLockRef.current = lockedByStatus;
      isOrdersLockedRef.current = lockedByStatus;
      setIsOrdersLocked(lockedByStatus);

      if (
        forceNotify ||
        (initialSyncSettledRef.current && prevStatus !== null && prevStatus !== nextStatus)
      ) {
        triggerSessionStatusNotification(nextStatus, false, {
          isSupervisor: editionRef.current === 'master',
          fromPushSw,
        });
      }
    },
    []
  );

  useEffect(() => {
    registerBackgroundPushSubscription(handleSubscribedPush).catch(() => {});
    const timer = window.setTimeout(() => {
      initialSyncSettledRef.current = true;
    }, 2200);

    // If opened by tapping a closed-app notification, play the lock/open sound on first interaction
    const params = new URLSearchParams(window.location.search);
    const lockSoundParam = params.get('lockSound');
    if (lockSoundParam === 'locked' || lockSoundParam === 'open' || lockSoundParam === 'arrived') {
      playSupervisorLockSound(lockSoundParam === 'locked');
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('lockSound');
        window.history.replaceState({}, '', cleanUrl.toString());
      } catch {
        // ignore
      }
    }

    const handleFirstInteraction = () => {
      unlockNotificationAudioOnInteraction();
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        registerBackgroundPushSubscription(handleSubscribedPush).catch(() => {});
      }
    };

    window.addEventListener('pointerdown', handleFirstInteraction, { once: true, passive: true });

    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as
        | { type?: string; locked?: boolean; sessionStatus?: SessionStatus }
        | undefined;
      if (data && data.type === 'SUPERVISOR_LOCK_PUSH_RECEIVED') {
        if (
          data.sessionStatus === 'open' ||
          data.sessionStatus === 'sent' ||
          data.sessionStatus === 'arrived'
        ) {
          applyIncomingSessionStatus(data.sessionStatus, true, true);
        } else if (typeof data.locked === 'boolean') {
          applyIncomingLockState(data.locked, true, true);
        }
      }
    };

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    const mediaQuery = window.matchMedia?.('(display-mode: standalone)');
    const handleDisplayModeChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        try {
          if (localStorage.getItem(STANDALONE_LOGIN_DONE_KEY) !== 'true') {
            setShowEntryScreen(true);
          }
        } catch {
          setShowEntryScreen(true);
        }
      }
    };
    mediaQuery?.addEventListener?.('change', handleDisplayModeChange);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', handleFirstInteraction);
      mediaQuery?.removeEventListener?.('change', handleDisplayModeChange);
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [applyIncomingLockState, applyIncomingSessionStatus, handleSubscribedPush]);

  const firestoreKnownIdsRef = useRef<Set<string>>(new Set());

  const loadFirebaseModule = useCallback(async (): Promise<FirebaseModule> => {
    if (firebaseModuleRef.current) return firebaseModuleRef.current;
    const mod = await import('./lib/firebase');
    firebaseModuleRef.current = mod;
    return mod;
  }, []);

  const handleConnectFirebase = useCallback(async () => {
    try {
      try {
        localStorage.setItem(FIREBASE_OPTED_IN_KEY, 'true');
      } catch {
        // ignore
      }
      setFirebaseOptedIn(true);
      const mod = await loadFirebaseModule();
      const user = await mod.signInWithGoogle();
      if (user) {
        firebaseUidRef.current = user.uid;
        setIsFirebaseConnected(true);
        await mod.ensureHouseMembershipInFirestore({
          personName: savedStudentName || user.displayName || 'طالب السكن',
          roomNumber: savedStudentRoom || 'غرفة 404',
          isSupervisor: editionRef.current === 'master',
        });
      }
    } catch {
      // User closed popup or blocked third-party auth
    }
  }, [loadFirebaseModule, savedStudentName, savedStudentRoom]);

  // Subscribe to Firebase Firestore real-time updates ONLY when user explicitly opted in
  useEffect(() => {
    if (!firebaseOptedIn) {
      setIsFirebaseConnected(false);
      return;
    }

    let unsubFirestore: (() => void) | null = null;
    let unsubAuth: (() => void) | null = null;
    let isCancelled = false;

    void loadFirebaseModule()
      .then((mod) => {
        if (isCancelled) return;
        unsubAuth = mod.onAuthStateChanged(mod.auth, async (user) => {
          if (unsubFirestore) {
            unsubFirestore();
            unsubFirestore = null;
          }
          if (!user) {
            firebaseUidRef.current = 'sakan_default_owner';
            setIsFirebaseConnected(false);
            return;
          }
          firebaseUidRef.current = user.uid;
          setIsFirebaseConnected(true);
          try {
            await mod.ensureHouseMembershipInFirestore({
              personName: getSavedStudentName() || user.displayName || 'طالب السكن',
              roomNumber: getSavedStudentRoom() || 'غرفة 404',
              isSupervisor: editionRef.current === 'master',
            });
          } catch {
            // ignore initial bootstrap race
          }
          if (isCancelled) return;
          unsubFirestore = mod.subscribeToHouseSessionRealtime({
            onSessionUpdate: (s) => {
              if (s.updatedAtMs > 0) {
                applyIncomingSessionStatus(s.status, false, false, s.updatedAtMs);
                applyIncomingDeliveryState(
                  s.deliveryFee >= 0 ? s.isDeliveryEnabled : false,
                  s.deliveryFee,
                  s.updatedAtMs
                );
                applyIncomingSyrianMenuState(s.isSyrianMenuEnabled, s.updatedAtMs);
                applyIncomingVodafoneCashState(
                  s.vodafoneCashNumber,
                  s.vodafoneCashName,
                  s.updatedAtMs
                );
              }
            },
            onItemsUpdate: (items) => {
              const nextIds = new Set(items.map((i) => i.id));
              const removedIds: string[] = [];
              for (const oldId of firestoreKnownIdsRef.current) {
                if (!nextIds.has(oldId)) {
                  removedIds.push(oldId);
                }
              }
              firestoreKnownIdsRef.current = nextIds;

              setFirestoreMasterOrders(items);

              if (removedIds.length > 0) {
                setMyStudentOrders((prev) => prev.filter((o) => !removedIds.includes(o.id)));
              }
            },
          });
        });
      })
      .catch(() => {
        setIsFirebaseConnected(false);
      });

    return () => {
      isCancelled = true;
      if (unsubAuth) unsubAuth();
      if (unsubFirestore) unsubFirestore();
    };
  }, [
    firebaseOptedIn,
    loadFirebaseModule,
    applyIncomingSessionStatus,
    applyIncomingDeliveryState,
    applyIncomingSyrianMenuState,
    applyIncomingVodafoneCashState,
  ]);

  // Merge server orders (+ optional Firebase onSnapshot orders) cleanly for Master & Summary Modal
  // IMPORTANT: Never includes unsent local student drafts — Supervisor ONLY sees orders after student clicks "إرسال الطلب للمشرف"
  const combinedAllOrders = useMemo(() => {
    const merged = new Map<string, RoommateOrderItem>();
    const epoch = lastClearedAtMs;
    const deletedIds = deletedOrderIdsRef.current;

    for (const ord of filterOrdersAfterClearEpoch(myStudentOrders, epoch)) {
      if (!deletedIds.has(ord.id)) {
        merged.set(ord.id, ord);
      }
    }
    for (const ord of filterOrdersAfterClearEpoch(firestoreMasterOrders, epoch)) {
      if (!deletedIds.has(ord.id)) {
        const existing = merged.get(ord.id);
        if (!existing || ord.updatedAt >= existing.updatedAt) {
          merged.set(ord.id, ord);
        }
      }
    }
    for (const ord of filterOrdersAfterClearEpoch(masterAllOrders, epoch)) {
      if (!deletedIds.has(ord.id)) {
        const existing = merged.get(ord.id);
        if (!existing || ord.updatedAt >= existing.updatedAt) {
          merged.set(ord.id, ord);
        }
      }
    }
    return Array.from(merged.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
  }, [myStudentOrders, firestoreMasterOrders, masterAllOrders, lastClearedAtMs]);

  const matchesActiveStudent = useCallback(
    (ord: RoommateOrderItem) => {
      const activeName = savedStudentName.trim();
      const activeRoom = savedStudentRoom.trim();
      if (ord.deviceId && ord.deviceId !== deviceId) return false;
      if (activeName && ord.roommateName.trim() !== activeName) return false;
      if (activeRoom && ord.roomNumber.trim() !== activeRoom) return false;
      return true;
    },
    [deviceId, savedStudentName, savedStudentRoom]
  );

  // Student's ALREADY-SENT orders (persisted locally in localStorage vault + synced with server until Supervisor clicks "مسح الكل")
  const combinedMySentOrders = useMemo(() => {
    const merged = new Map<string, RoommateOrderItem>();
    const epoch = lastClearedAtMs;
    const deletedIds = deletedOrderIdsRef.current;

    const consider = (ord: RoommateOrderItem) => {
      if (deletedIds.has(ord.id)) return;
      if (!matchesActiveStudent(ord)) return;
      if (filterOrdersAfterClearEpoch([ord], epoch).length === 0) return;
      const existing = merged.get(ord.id);
      if (!existing || ord.updatedAt >= existing.updatedAt) {
        merged.set(ord.id, ord);
      }
    };

    for (const ord of persistedSentOrders) consider(ord);
    for (const ord of myStudentOrders) consider(ord);
    for (const ord of firestoreMasterOrders) consider(ord);
    for (const ord of masterAllOrders) consider(ord);

    return Array.from(merged.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
  }, [
    persistedSentOrders,
    myStudentOrders,
    firestoreMasterOrders,
    masterAllOrders,
    matchesActiveStudent,
    lastClearedAtMs,
  ]);

  // Student's LOCAL UNSENT DRAFTS (never shown to Supervisor until clicking "إرسال الطلب للمشرف")
  const myDraftOrders = useMemo(() => {
    return filterOrdersAfterClearEpoch(draftStudentOrders, lastClearedAtMs)
      .filter(matchesActiveStudent)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [draftStudentOrders, lastClearedAtMs, matchesActiveStudent]);

  const draftOrderIdsSet = useMemo(
    () => new Set(myDraftOrders.map((o) => o.id)),
    [myDraftOrders]
  );

  // Student's combined visible list (unsent drafts on top + persisted sent orders below)
  const combinedMyStudentOrders = useMemo(
    () => [...myDraftOrders, ...combinedMySentOrders],
    [myDraftOrders, combinedMySentOrders]
  );

  const clearSupervisorSession = useCallback(() => {
    supervisorTokenRef.current = null;
    setSupervisorToken(null);
    setIsMasterUnlocked(false);
    setPasscodeInput('');
  }, []);

  const getSupervisorAuthHeaders = useCallback((): Record<string, string> => {
    const token = supervisorTokenRef.current;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, []);

  const getStudentOrSupervisorAuthHeaders = useCallback((): Record<string, string> => {
    const token = supervisorTokenRef.current || studentTokenRef.current;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, []);

  const handleSupervisorUnauthorized = useCallback(() => {
    clearSupervisorSession();
    setPasscodeError('انتهت جلسة المشرف — يرجى إدخال باسورد المشرف مرة أخرى.');
  }, [clearSupervisorSession]);

  // Fetch ONLY this phone's orders for Student Edition
  const fetchMyPhoneOrders = useCallback(async () => {
    const seq = ++studentFetchSeqRef.current;
    const fetchStartedAtMs = Date.now();
    try {
      const res = await fetch(`/api/orders?mode=student&deviceId=${encodeURIComponent(deviceId)}`, {
        headers: {
          ...getStudentOrSupervisorAuthHeaders(),
        },
      });
      if (seq !== studentFetchSeqRef.current) return;
      if (res.ok) {
        const data = await res.json();
        if (seq !== studentFetchSeqRef.current) return;
        const serverEpoch =
          typeof data.lastClearedAtMs === 'number' && data.lastClearedAtMs >= 0
            ? data.lastClearedAtMs
            : 0;
        const effectiveEpoch = resolveEffectiveClearEpoch({
          localEpochMs: lastClearedAtMsRef.current,
          serverEpochMs: serverEpoch,
          serverHasActiveOrders: Array.isArray(data.orders) && data.orders.length > 0,
        });
        if (effectiveEpoch > lastClearedAtMsRef.current) {
          applyClearEpoch(effectiveEpoch);
        } else if (effectiveEpoch < lastClearedAtMsRef.current) {
          lastClearedAtMsRef.current = effectiveEpoch;
          setLastClearedAtMs(effectiveEpoch);
          try {
            if (effectiveEpoch > 0) {
              localStorage.setItem(SUPERVISOR_CLEAR_EPOCH_KEY, String(effectiveEpoch));
            } else {
              localStorage.removeItem(SUPERVISOR_CLEAR_EPOCH_KEY);
            }
          } catch {
            // ignore
          }
        }
        const serverDeletedIds = syncDeletedIdsFromServer(data.deletedOrderIds);
        const latestLocalWriteMs = Math.max(
          lastLocalStudentOrdersWriteMsRef.current,
          lastLocalMasterOrdersWriteMsRef.current
        );
        if (Array.isArray(data.orders) && fetchStartedAtMs >= latestLocalWriteMs) {
          const validServerOrders = filterOrdersAfterClearEpoch(data.orders, effectiveEpoch).filter(
            (o) => !deletedOrderIdsRef.current.has(o.id)
          );
          const nowMs = Date.now();
          setMyStudentOrders((prev) =>
            reconcileStudentOrdersFromServer({
              currentOrders: prev,
              incomingOrders: validServerOrders,
              effectiveClearEpochMs: effectiveEpoch,
              deletedOrderIds: deletedOrderIdsRef.current,
              serverDeletedOrderIds: serverDeletedIds,
              lastLocalWriteMs: latestLocalWriteMs,
              nowMs,
            })
          );
          if (validServerOrders.length > 0 || serverDeletedIds.length > 0) {
            persistSentVault((prev) =>
              reconcileStudentOrdersFromServer({
                currentOrders: prev,
                incomingOrders: validServerOrders,
                effectiveClearEpochMs: effectiveEpoch,
                deletedOrderIds: deletedOrderIdsRef.current,
                serverDeletedOrderIds: serverDeletedIds,
                lastLocalWriteMs: latestLocalWriteMs,
                nowMs,
              })
            );
          }
        }
        const incomingLockTs =
          typeof data.sessionStatusUpdatedAt === 'number' ? data.sessionStatusUpdatedAt : 0;
        if (
          data.sessionStatus === 'open' ||
          data.sessionStatus === 'sent' ||
          data.sessionStatus === 'arrived'
        ) {
          applyIncomingSessionStatus(data.sessionStatus, false, false, incomingLockTs);
        } else if (typeof data.isOrdersLocked === 'boolean') {
          applyIncomingLockState(data.isOrdersLocked, false, false, incomingLockTs);
        }
        if (typeof data.isDeliveryEnabled === 'boolean') {
          applyIncomingDeliveryState(
            data.isDeliveryEnabled,
            typeof data.deliveryFee === 'number' ? data.deliveryFee : deliveryFeeRef.current,
            typeof data.deliveryUpdatedAt === 'number' ? data.deliveryUpdatedAt : 0
          );
        }
        if (typeof data.isSyrianMenuEnabled === 'boolean') {
          applyIncomingSyrianMenuState(
            data.isSyrianMenuEnabled,
            typeof data.syrianMenuUpdatedAt === 'number' ? data.syrianMenuUpdatedAt : 0
          );
        }
        if (
          typeof data.vodafoneCashNumber === 'string' ||
          typeof data.vodafoneCashName === 'string'
        ) {
          applyIncomingVodafoneCashState(
            typeof data.vodafoneCashNumber === 'string' ? data.vodafoneCashNumber : '',
            typeof data.vodafoneCashName === 'string' ? data.vodafoneCashName : '',
            typeof data.vodafoneCashUpdatedAt === 'number' ? data.vodafoneCashUpdatedAt : 0
          );
        }
      }
    } catch {
      // ignore offline fetch errors
    }
  }, [
    deviceId,
    getStudentOrSupervisorAuthHeaders,
    applyClearEpoch,
    syncDeletedIdsFromServer,
    persistSentVault,
    applyIncomingLockState,
    applyIncomingSessionStatus,
    applyIncomingDeliveryState,
    applyIncomingSyrianMenuState,
    applyIncomingVodafoneCashState,
  ]);

  // Fetch ALL phones' orders for Supervisor Edition (authenticated with HMAC Bearer token)
  const fetchMasterOrders = useCallback(async () => {
    if (!isMasterUnlocked || !supervisorTokenRef.current) return;
    const seq = ++masterFetchSeqRef.current;
    const fetchStartedAtMs = Date.now();
    try {
      const res = await fetch('/api/orders?mode=master', {
        headers: {
          ...getSupervisorAuthHeaders(),
        },
      });
      if (seq !== masterFetchSeqRef.current) return;
      if (res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (seq !== masterFetchSeqRef.current) return;
        const serverEpoch =
          typeof data.lastClearedAtMs === 'number' && data.lastClearedAtMs >= 0
            ? data.lastClearedAtMs
            : 0;
        const effectiveEpoch = resolveEffectiveClearEpoch({
          localEpochMs: lastClearedAtMsRef.current,
          serverEpochMs: serverEpoch,
          serverHasActiveOrders: Array.isArray(data.orders) && data.orders.length > 0,
        });
        if (effectiveEpoch > lastClearedAtMsRef.current) {
          applyClearEpoch(effectiveEpoch);
        } else if (effectiveEpoch < lastClearedAtMsRef.current) {
          lastClearedAtMsRef.current = effectiveEpoch;
          setLastClearedAtMs(effectiveEpoch);
          lastMasterOrdersUpdatedAtRef.current = 0;
          try {
            if (effectiveEpoch > 0) {
              localStorage.setItem(SUPERVISOR_CLEAR_EPOCH_KEY, String(effectiveEpoch));
            } else {
              localStorage.removeItem(SUPERVISOR_CLEAR_EPOCH_KEY);
            }
          } catch {
            // ignore
          }
        }
        const serverDeletedIds = syncDeletedIdsFromServer(data.deletedOrderIds);
        const isStaleComparedToLocalWrite =
          fetchStartedAtMs < lastLocalMasterOrdersWriteMsRef.current;
        if (Array.isArray(data.orders) && !isStaleComparedToLocalWrite) {
          const incomingOrdersUpdatedAt =
            typeof data.ordersUpdatedAt === 'number' ? data.ordersUpdatedAt : 0;
          const hasPersistedOrdersMutation =
            typeof data.hasPersistedOrdersMutation === 'boolean'
              ? data.hasPersistedOrdersMutation
              : data.orders.length > 0;
          const nowMs = Date.now();
          const reconciled = reconcileMasterOrdersFromServer({
            currentOrders: masterAllOrdersRef.current,
            incomingOrders: data.orders,
            incomingOrdersUpdatedAt,
            lastSyncedUpdatedAt: lastMasterOrdersUpdatedAtRef.current,
            hasPersistedOrdersMutation,
            effectiveClearEpochMs: effectiveEpoch,
            deletedOrderIds: deletedOrderIdsRef.current,
            serverDeletedOrderIds: serverDeletedIds,
            lastLocalOrdersWriteMs: lastLocalMasterOrdersWriteMsRef.current,
            nowMs,
          });
          lastMasterOrdersUpdatedAtRef.current = reconciled.nextSyncedUpdatedAt;
          persistMasterOrders(reconciled.orders);
        }
        const incomingLockTs =
          typeof data.sessionStatusUpdatedAt === 'number' ? data.sessionStatusUpdatedAt : 0;
        if (
          data.sessionStatus === 'open' ||
          data.sessionStatus === 'sent' ||
          data.sessionStatus === 'arrived'
        ) {
          applyIncomingSessionStatus(data.sessionStatus, false, false, incomingLockTs);
        } else if (typeof data.isOrdersLocked === 'boolean') {
          applyIncomingLockState(data.isOrdersLocked, false, false, incomingLockTs);
        }
        if (typeof data.isDeliveryEnabled === 'boolean') {
          applyIncomingDeliveryState(
            data.isDeliveryEnabled,
            typeof data.deliveryFee === 'number' ? data.deliveryFee : deliveryFeeRef.current,
            typeof data.deliveryUpdatedAt === 'number' ? data.deliveryUpdatedAt : 0
          );
        }
        if (typeof data.isSyrianMenuEnabled === 'boolean') {
          applyIncomingSyrianMenuState(
            data.isSyrianMenuEnabled,
            typeof data.syrianMenuUpdatedAt === 'number' ? data.syrianMenuUpdatedAt : 0
          );
        }
        if (
          typeof data.vodafoneCashNumber === 'string' ||
          typeof data.vodafoneCashName === 'string'
        ) {
          applyIncomingVodafoneCashState(
            typeof data.vodafoneCashNumber === 'string' ? data.vodafoneCashNumber : '',
            typeof data.vodafoneCashName === 'string' ? data.vodafoneCashName : '',
            typeof data.vodafoneCashUpdatedAt === 'number' ? data.vodafoneCashUpdatedAt : 0
          );
        }
      }
    } catch {
      // ignore offline fetch errors
    }
  }, [
    isMasterUnlocked,
    getSupervisorAuthHeaders,
    handleSupervisorUnauthorized,
    applyClearEpoch,
    syncDeletedIdsFromServer,
    persistMasterOrders,
    applyIncomingLockState,
    applyIncomingSessionStatus,
    applyIncomingDeliveryState,
    applyIncomingSyrianMenuState,
    applyIncomingVodafoneCashState,
  ]);

  useEffect(() => {
    fetchMyPhoneOrders();
  }, [fetchMyPhoneOrders]);

  useEffect(() => {
    if (edition === 'master' && isMasterUnlocked && supervisorTokenRef.current) {
      fetchMasterOrders();
    }
  }, [edition, isMasterUnlocked, supervisorToken, fetchMasterOrders]);

  useEffect(() => {
    if (edition !== 'master' || isMasterUnlocked || showEntryScreen) return;
    let cancelled = false;
    fetch('/api/supervisor/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { ok?: boolean; configured?: boolean } | null) => {
        if (!cancelled && data && typeof data.configured === 'boolean') {
          setIsSupervisorNeedsSetup(!data.configured);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [edition, isMasterUnlocked, showEntryScreen]);

  // Immediate resync when returning to app / focusing window
  useEffect(() => {
    const syncNow = () => {
      if (document.visibilityState === 'hidden') return;
      void fetchMyPhoneOrders();
      if (editionRef.current === 'master' && isMasterUnlocked && supervisorTokenRef.current) {
        void fetchMasterOrders();
      }
    };
    window.addEventListener('focus', syncNow);
    document.addEventListener('visibilitychange', syncNow);
    return () => {
      window.removeEventListener('focus', syncNow);
      document.removeEventListener('visibilitychange', syncNow);
    };
  }, [isMasterUnlocked, fetchMyPhoneOrders, fetchMasterOrders]);

  // Background polling fallback (every 5s) so serverless Vercel & offline recovery stay in sync
  useEffect(() => {
    if (isOffline) return;
    const pollId = window.setInterval(() => {
      void fetchMyPhoneOrders();
      if (editionRef.current === 'master' && isMasterUnlocked && supervisorTokenRef.current) {
        void fetchMasterOrders();
      }
    }, 5000);
    return () => {
      window.clearInterval(pollId);
    };
  }, [isOffline, isMasterUnlocked, fetchMyPhoneOrders, fetchMasterOrders]);

  // Subscribe to Server-Sent Events so any order or lock/sessionStatus change from any phone updates live
  useEffect(() => {
    const evtSource = new EventSource('/api/orders/stream');
    evtSource.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as {
          type?: string;
          ordersUpdatedAt?: number;
          hasPersistedOrdersMutation?: boolean;
          sessionStatus?: SessionStatus;
          isOrdersLocked?: boolean;
          sessionStatusUpdatedAt?: number;
          isDeliveryEnabled?: boolean;
          deliveryFee?: number;
          deliveryUpdatedAt?: number;
          isSyrianMenuEnabled?: boolean;
          syrianMenuUpdatedAt?: number;
          vodafoneCashNumber?: string;
          vodafoneCashName?: string;
          vodafoneCashUpdatedAt?: number;
          lastClearedAtMs?: number;
          deletedOrderIds?: string[];
        };
        if (typeof parsed.lastClearedAtMs === 'number' && parsed.lastClearedAtMs > 0) {
          applyClearEpoch(parsed.lastClearedAtMs);
        }
        syncDeletedIdsFromServer(parsed.deletedOrderIds);
        const incomingLockTs =
          typeof parsed.sessionStatusUpdatedAt === 'number' ? parsed.sessionStatusUpdatedAt : 0;
        if (
          parsed.sessionStatus === 'open' ||
          parsed.sessionStatus === 'sent' ||
          parsed.sessionStatus === 'arrived'
        ) {
          applyIncomingSessionStatus(
            parsed.sessionStatus,
            parsed.type === 'session_status:changed',
            false,
            incomingLockTs
          );
        } else if (typeof parsed.isOrdersLocked === 'boolean') {
          applyIncomingLockState(
            parsed.isOrdersLocked,
            parsed.type === 'lock:changed',
            false,
            incomingLockTs
          );
        }
        if (typeof parsed.isDeliveryEnabled === 'boolean') {
          applyIncomingDeliveryState(
            parsed.isDeliveryEnabled,
            typeof parsed.deliveryFee === 'number' ? parsed.deliveryFee : deliveryFeeRef.current,
            typeof parsed.deliveryUpdatedAt === 'number' ? parsed.deliveryUpdatedAt : 0
          );
        }
        if (typeof parsed.isSyrianMenuEnabled === 'boolean') {
          applyIncomingSyrianMenuState(
            parsed.isSyrianMenuEnabled,
            typeof parsed.syrianMenuUpdatedAt === 'number' ? parsed.syrianMenuUpdatedAt : 0
          );
        }
        const incomingVodafoneUpdatedAt =
          typeof parsed.vodafoneCashUpdatedAt === 'number' ? parsed.vodafoneCashUpdatedAt : 0;
        if (
          typeof parsed.vodafoneCashNumber === 'string' ||
          typeof parsed.vodafoneCashName === 'string'
        ) {
          applyIncomingVodafoneCashState(
            typeof parsed.vodafoneCashNumber === 'string' ? parsed.vodafoneCashNumber : '',
            typeof parsed.vodafoneCashName === 'string' ? parsed.vodafoneCashName : '',
            incomingVodafoneUpdatedAt
          );
        }
        const isVodafoneUpdatedNotice =
          parsed.type === 'vodafone_cash:changed' ||
          incomingVodafoneUpdatedAt > lastVodafoneUpdatedAtMsRef.current;
        const isConnectedWithNewOrders =
          parsed.type === 'connected' &&
          Boolean(parsed.hasPersistedOrdersMutation) &&
          typeof parsed.ordersUpdatedAt === 'number' &&
          parsed.ordersUpdatedAt > lastMasterOrdersUpdatedAtRef.current;
        if (
          parsed.type === 'orders:updated' ||
          parsed.type === 'orders:cleared' ||
          isVodafoneUpdatedNotice ||
          isConnectedWithNewOrders
        ) {
          void fetchMyPhoneOrders();
          if (isMasterUnlocked && supervisorTokenRef.current) {
            void fetchMasterOrders();
          }
        }
      } catch {
        // ignore parse errors
      }
    };
    return () => {
      evtSource.close();
    };
  }, [
    fetchMyPhoneOrders,
    fetchMasterOrders,
    isMasterUnlocked,
    applyClearEpoch,
    syncDeletedIdsFromServer,
    applyIncomingLockState,
    applyIncomingSessionStatus,
    applyIncomingDeliveryState,
    applyIncomingSyrianMenuState,
    applyIncomingVodafoneCashState,
  ]);

  const handleSelectEdition = (nextEdition: AppEdition) => {
    setEdition(nextEdition);
    if (nextEdition === 'student') {
      const hasLogin =
        hasCompletedFirstLogin() &&
        Boolean(savedStudentName) &&
        Boolean(savedStudentRoom);
      setShowEntryScreen(!hasLogin);
      if (supervisorTokenRef.current) {
        void fetch('/api/supervisor/logout', {
          method: 'POST',
          headers: getSupervisorAuthHeaders(),
        }).catch(() => {});
      }
      clearSupervisorSession();
      setPasscodeError(null);
      setStatusBanner(null);
    } else {
      setShowEntryScreen(false);
    }
    try {
      const url = new URL(window.location.href);
      if (nextEdition === 'master') {
        url.searchParams.set('mode', 'master');
      } else {
        url.searchParams.delete('mode');
        url.searchParams.delete('view');
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore URL errors
    }
  };

  const handleSaveStudentProfileAndEnter = (
    name: string,
    room: DormRoom,
    email: string = 'student@sakan.local',
    incomingStudentToken?: string,
    serverDeviceId?: string
  ) => {
    const profileValidation = validateStudentProfileInput(name, room);
    if (!profileValidation.valid) {
      setShowEntryScreen(true);
      return;
    }
    const trimmedName = profileValidation.sanitizedName;
    const normalizedRoom = profileValidation.sanitizedRoom as DormRoom;
    const trimmedEmail = sanitizeTextInput(email || 'student@sakan.local', 120).toLowerCase();
    const isProfileChanged =
      (normalizeArabicItemName(trimmedName) || trimmedName) !==
        (normalizeArabicItemName(savedStudentName) || savedStudentName.trim()) ||
      normalizedRoom !== savedStudentRoom;
    const nextDeviceId =
      serverDeviceId && serverDeviceId.trim()
        ? sanitizeTextInput(serverDeviceId, 160)
        : computeProfileDeviceId(trimmedName, normalizedRoom);

    if (incomingStudentToken && incomingStudentToken.trim()) {
      const cleanToken = incomingStudentToken.trim();
      studentTokenRef.current = cleanToken;
      setStudentToken(cleanToken);
      try {
        localStorage.setItem(STUDENT_AUTH_TOKEN_KEY, cleanToken);
      } catch {
        // ignore
      }
    } else if (isProfileChanged || nextDeviceId !== deviceId) {
      studentTokenRef.current = null;
      setStudentToken(null);
      try {
        localStorage.removeItem(STUDENT_AUTH_TOKEN_KEY);
      } catch {
        // ignore
      }
    }

    try {
      localStorage.setItem(SAVED_STUDENT_NAME_KEY, trimmedName);
      localStorage.setItem(SAVED_STUDENT_ROOM_KEY, normalizedRoom);
      localStorage.setItem(SAVED_STUDENT_EMAIL_KEY, trimmedEmail);
      localStorage.setItem(LOCAL_STORAGE_DEVICE_ID_KEY, nextDeviceId);
      const signedSession = createVerifiedSessionPayload(trimmedEmail, trimmedName, normalizedRoom);
      localStorage.setItem(VERIFIED_SESSION_STORAGE_KEY, JSON.stringify(signedSession));
      if (isStandaloneAppMode()) {
        localStorage.setItem(STANDALONE_LOGIN_DONE_KEY, 'true');
      }
      localStorage.setItem(BROWSER_LOGIN_DONE_KEY, 'true');
    } catch {
      // ignore
    }

    if (isProfileChanged || nextDeviceId !== deviceId) {
      setDeviceId(nextDeviceId);
      setMyStudentOrders([]);
      setStudentPreparedInput('');
      setStudentOrderSubmittedMsg(null);
      setDeleteOrderSignal((prev) => prev + 1);
    }

    setSavedStudentName(trimmedName);
    setSavedStudentRoom(normalizedRoom);
    setSavedStudentEmail(trimmedEmail);
    try {
      const rawAccounts = localStorage.getItem(REGISTERED_ACCOUNTS_KEY);
      const accountsMap = rawAccounts
        ? (JSON.parse(rawAccounts) as Record<string, { lastProfileEditedAt?: number }>)
        : {};
      const acctEditedAt = Number(accountsMap?.[trimmedEmail]?.lastProfileEditedAt);
      if (!isOwnerAccountEmail(trimmedEmail) && Number.isFinite(acctEditedAt) && acctEditedAt > 0) {
        setProfileLastEditedAtMs(acctEditedAt);
        localStorage.setItem(PROFILE_LAST_EDITED_AT_KEY, String(acctEditedAt));
      } else {
        setProfileLastEditedAtMs(null);
        localStorage.removeItem(PROFILE_LAST_EDITED_AT_KEY);
      }
    } catch {
      // ignore
    }
    setEdition('student');
    setShowEntryScreen(false);
    void fetchMyPhoneOrders();
    if (firebaseOptedIn && firebaseModuleRef.current) {
      void firebaseModuleRef.current.ensureHouseMembershipInFirestore({
        personName: trimmedName,
        roomNumber: normalizedRoom,
        isSupervisor: false,
      });
    }
    ensureNotificationPermission(handleSubscribedPush).then((perm) => setNotificationPermission(perm));
  };

  const handleStudentLogout = () => {
    try {
      localStorage.removeItem(STANDALONE_LOGIN_DONE_KEY);
      localStorage.removeItem(BROWSER_LOGIN_DONE_KEY);
      localStorage.removeItem(VERIFIED_SESSION_STORAGE_KEY);
      localStorage.removeItem(SAVED_STUDENT_NAME_KEY);
      localStorage.removeItem(SAVED_STUDENT_ROOM_KEY);
      localStorage.removeItem(SAVED_STUDENT_EMAIL_KEY);
      localStorage.removeItem(SAVED_STUDENT_PASSWORD_KEY);
      localStorage.removeItem(STUDENT_AUTH_TOKEN_KEY);
    } catch {
      // ignore
    }
    if (supervisorTokenRef.current) {
      void fetch('/api/supervisor/logout', {
        method: 'POST',
        headers: getSupervisorAuthHeaders(),
      }).catch(() => {});
    }
    studentTokenRef.current = null;
    setStudentToken(null);
    setSavedStudentName('');
    setSavedStudentRoom('');
    setSavedStudentEmail('');
    clearSupervisorSession();
    setPasscodeError(null);
    setEdition('student');
    setShowEntryScreen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleUnlockMaster = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = toEnglishDigits(passcodeInput).trim();
    if (!candidate) {
      setPasscodeError('يرجى إدخال باسورد المشرف.');
      return;
    }

    if (isSupervisorNeedsSetup) {
      if (candidate.length < 6) {
        setPasscodeError('باسورد المشرف يجب أن يكون 6 أحرف أو أرقام على الأقل.');
        return;
      }
      const confirmVal = toEnglishDigits(supervisorConfirmPasscode).trim();
      if (candidate !== confirmVal) {
        setPasscodeError('كلمتا الباسورد غير متطابقتين.');
        return;
      }
    }

    setIsSupervisorAuthLoading(true);
    setPasscodeError(null);
    try {
      const endpoint = isSupervisorNeedsSetup ? '/api/supervisor/setup' : '/api/supervisor/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: candidate }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        needsSetup?: boolean;
        error?: string;
      };
      if (res.status === 412 || data.needsSetup) {
        setIsSupervisorNeedsSetup(true);
        setPasscodeError('لم يتم تعيين باسورد المشرف بعد — اكتب باسورد جديد (6 أحرف/أرقام على الأقل) واضغط حفظ ودخول.');
        return;
      }
      if (isSupervisorNeedsSetup && res.status === 409) {
        setIsSupervisorNeedsSetup(false);
        setPasscodeError(data.error || 'تم تعيين باسورد المشرف بالفعل — أدخل الباسورد للدخول.');
        return;
      }
      if (!res.ok || !data.token) {
        setPasscodeError(data.error || 'باسورد المشرف غير صحيح.');
        return;
      }
      supervisorTokenRef.current = data.token;
      setSupervisorToken(data.token);
      setIsSupervisorNeedsSetup(false);
      setIsMasterUnlocked(true);
      setPasscodeError(null);
      setPasscodeInput('');
      setSupervisorConfirmPasscode('');
      if (firebaseOptedIn && firebaseModuleRef.current) {
        void firebaseModuleRef.current.ensureHouseMembershipInFirestore({
          personName: savedStudentName || 'مشرف السكن',
          roomNumber: savedStudentRoom || 'غرفة 404',
          isSupervisor: true,
        });
      }
      ensureNotificationPermission(handleSubscribedPush).then((perm) => setNotificationPermission(perm));
    } catch {
      setPasscodeError('تعذر الاتصال بالخادم للتحقق من باسورد المشرف.');
    } finally {
      setIsSupervisorAuthLoading(false);
    }
  };

  const activeDeliveryFee = useMemo(
    () => (isDeliveryEnabled && deliveryFee > 0 ? Math.round(deliveryFee * 100) / 100 : 0),
    [isDeliveryEnabled, deliveryFee]
  );

  // Derived Master Aggregation, Roommate Summaries, and Session Totals
  const aggregatedItems = useMemo(
    () => aggregateOrdersForMaster(combinedAllOrders),
    [combinedAllOrders]
  );
  const roommateSummaries = useMemo(
    () => calculateRoommateSummaries(combinedAllOrders, activeDeliveryFee),
    [combinedAllOrders, activeDeliveryFee]
  );
  const financials = useMemo(
    () => calculateSessionFinancials(combinedAllOrders, activeDeliveryFee),
    [combinedAllOrders, activeDeliveryFee]
  );

  // Strictly ONLY yamenelrays1@gmail.com is exempt from delivery fees (never by display name)
  const isCurrentStudentDeliveryExempt = useMemo(
    () => isOwnerAccountEmail(savedStudentEmail),
    [savedStudentEmail]
  );

  const myEffectiveDeliveryFee = useMemo(
    () => (isCurrentStudentDeliveryExempt ? 0 : activeDeliveryFee),
    [isCurrentStudentDeliveryExempt, activeDeliveryFee]
  );

  // Student's own combined financial summary across all items they ordered (drafts + already-sent)
  const myItemsSubtotal = useMemo(
    () =>
      Math.round(
        combinedMyStudentOrders.reduce((acc, o) => acc + o.quantity * o.unitPrice, 0) * 100
      ) / 100,
    [combinedMyStudentOrders]
  );

  const myTotalRequired = useMemo(
    () =>
      combinedMyStudentOrders.length > 0
        ? Math.round((myItemsSubtotal + myEffectiveDeliveryFee) * 100) / 100
        : 0,
    [combinedMyStudentOrders.length, myItemsSubtotal, myEffectiveDeliveryFee]
  );

  const sentPaymentMethod: 'cash' | 'wallet' = useMemo(
    () =>
      combinedMySentOrders.some((o) => o.paymentMethod === 'wallet')
        ? 'wallet'
        : 'cash',
    [combinedMySentOrders]
  );

  const sentPreparedCash = useMemo(
    () =>
      Math.round(
        combinedMySentOrders.reduce((acc, o) => acc + o.cashPaidAmount, 0) * 100
      ) / 100,
    [combinedMySentOrders]
  );

  const [studentPaymentMethod, setStudentPaymentMethod] = useState<'cash' | 'wallet'>('cash');
  const [studentPreparedInput, setStudentPreparedInput] = useState<string>('');
  const [isSubmittingToSupervisor, setIsSubmittingToSupervisor] = useState<boolean>(false);

  const myCurrentPaymentMethod: 'cash' | 'wallet' = studentPaymentMethod;

  const myCurrentPreparedCash = useMemo(() => {
    if (studentPaymentMethod !== 'cash') return 0;
    const typed = Number(toEnglishDigits(studentPreparedInput));
    if (studentPreparedInput.trim() !== '' && Number.isFinite(typed) && typed >= 0) {
      return Math.round(typed * 100) / 100;
    }
    if (sentPreparedCash > 0) return sentPreparedCash;
    return myTotalRequired;
  }, [studentPaymentMethod, studentPreparedInput, sentPreparedCash, myTotalRequired]);

  const isMyOrdersFullyPaid = useMemo(
    () =>
      myDraftOrders.length === 0 &&
      combinedMySentOrders.length > 0 &&
      combinedMySentOrders.every((o) => o.isPaid),
    [myDraftOrders.length, combinedMySentOrders]
  );

  const myChangeDue = useMemo(() => {
    if (myCurrentPaymentMethod !== 'cash') return 0;
    const allChangeReturned =
      myDraftOrders.length === 0 &&
      combinedMySentOrders.length > 0 &&
      combinedMySentOrders.every((o) => Boolean(o.isChangeReturned));
    if (allChangeReturned) return 0;
    return Math.max(0, Math.round((myCurrentPreparedCash - myTotalRequired) * 100) / 100);
  }, [myDraftOrders.length, combinedMySentOrders, myCurrentPaymentMethod, myCurrentPreparedCash, myTotalRequired]);

  useEffect(() => {
    if (combinedMyStudentOrders.length === 0) {
      setStudentPaymentMethod('cash');
      setStudentPreparedInput('');
      setStudentOrderSubmittedMsg(null);
      return;
    }
    if (combinedMySentOrders.length > 0 && myDraftOrders.length === 0) {
      setStudentPaymentMethod(sentPaymentMethod);
      const effective =
        sentPaymentMethod === 'cash'
          ? Math.max(myTotalRequired, sentPreparedCash || myTotalRequired)
          : 0;
      setStudentPreparedInput(String(effective));
      return;
    }
    // Keep student's draft cash input >= new total automatically
    setStudentPreparedInput((prev) => {
      if (studentPaymentMethod !== 'cash') return '0';
      const num = Number(toEnglishDigits(prev));
      if (!prev.trim() || !Number.isFinite(num) || num < myTotalRequired) {
        return String(myTotalRequired);
      }
      return prev;
    });
  }, [
    combinedMyStudentOrders.length,
    combinedMySentOrders.length,
    myDraftOrders.length,
    sentPaymentMethod,
    sentPreparedCash,
    myTotalRequired,
    studentPaymentMethod,
  ]);

  const applyPaymentAcrossMyOrders = useCallback(
    async (
      ordersList: RoommateOrderItem[],
      nextMethod: 'cash' | 'wallet',
      desiredTotalCash: number
    ) => {
      if (ordersList.length === 0) return;
      const itemsSub =
        Math.round(
          ordersList.reduce((acc, o) => acc + o.quantity * o.unitPrice, 0) * 100
        ) / 100;
      const totalReq = Math.round((itemsSub + myEffectiveDeliveryFee) * 100) / 100;
      const effectiveTotalCash =
        nextMethod === 'cash'
          ? Math.max(totalReq, Math.round((Number(desiredTotalCash) || totalReq) * 100) / 100)
          : 0;

      const nowIso = new Date().toISOString();
      const updatedList = ordersList.map((ord, idx) => ({
        ...ord,
        paymentMethod: nextMethod,
        cashPaidAmount: nextMethod === 'cash' && idx === 0 ? effectiveTotalCash : 0,
        isDeliveryExempt: isCurrentStudentDeliveryExempt,
        updatedAt: nowIso,
      }));

      persistSentVault(updatedList);
      setMyStudentOrders(updatedList);

      if (firebaseOptedIn && firebaseModuleRef.current) {
        for (const u of updatedList) {
          void firebaseModuleRef.current.updateOrderItemStudentFieldsInFirestore(u.id, {
            paymentMethod: nextMethod,
            cashPaidAmount: u.cashPaidAmount,
          });
        }
      }

      try {
        await fetch('/api/orders/student-payment', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getStudentOrSupervisorAuthHeaders(),
          },
          body: JSON.stringify({
            deviceId,
            paymentMethod: nextMethod,
            totalCashPaidAmount: effectiveTotalCash,
          }),
        });
      } catch {
        // ignore network error
      }
    },
    [
      deviceId,
      myEffectiveDeliveryFee,
      isCurrentStudentDeliveryExempt,
      firebaseOptedIn,
      persistSentVault,
      getStudentOrSupervisorAuthHeaders,
    ]
  );

  // Adding an item in OrderFormCard saves ONLY to local draft cart (never sent to Supervisor until clicking "إرسال الطلب للمشرف")
  const handleAddOrder = async (sanitized: {
    roommateName: string;
    roomNumber: string;
    itemName: string;
    normalizedItemKey: string;
    category: OrderCategory;
    quantity: number;
    unitPrice: number;
    paymentMethod: PaymentMethod;
    cashPaidAmount: number;
    notes: string;
  }) => {
    if (
      !sanitized.roommateName.trim() ||
      isReservedPlaceholderName(sanitized.roommateName) ||
      !normalizeDormRoomInput(sanitized.roomNumber)
    ) {
      setShowEntryScreen(true);
      return;
    }

    const nowIso = new Date().toISOString();
    const newId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const currentUid = firebaseUidRef.current || 'sakan_default_owner';

    const newDraftOrder: RoommateOrderItem = {
      id: newId,
      deviceId,
      sessionId: DEFAULT_SESSION_ID,
      sessionOwnerId: currentUid,
      authorUid: currentUid,
      memberUids: [currentUid],
      roommateName: sanitized.roommateName,
      roomNumber: sanitized.roomNumber,
      itemName: sanitized.itemName,
      normalizedItemKey: sanitized.normalizedItemKey,
      category: sanitized.category,
      quantity: sanitized.quantity,
      unitPrice: sanitized.unitPrice,
      paymentMethod: studentPaymentMethod,
      cashPaidAmount: 0,
      isPaid: false,
      isPurchased: false,
      isDeliveryExempt: isCurrentStudentDeliveryExempt,
      notes: sanitized.notes,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    persistDrafts((prev) => mergeDraftItemIntoCart(prev, newDraftOrder));
    setStudentOrderSubmittedMsg(null);
    setSubmitOrderError(null);
  };

  // Explicit submission: ONLY transitions drafts -> sent & shows confirmation AFTER backend /api/orders/batch confirms receipt
  const handleSubmitStudentOrdersToSupervisor = async () => {
    if (isOrdersLocked || !canModifyOrdersInSession(sessionStatus)) {
      setSubmitOrderError('الطلبات مقفولة حالياً من المشرف — لا يمكن إرسال طلبات جديدة.');
      setStudentOrderSubmittedMsg(null);
      return;
    }
    if (combinedMyStudentOrders.length === 0) return;

    setIsSubmittingToSupervisor(true);
    setSubmitOrderError(null);
    setStudentOrderSubmittedMsg(null);
    try {
      const num = Number(toEnglishDigits(studentPreparedInput));
      const validCash =
        studentPaymentMethod === 'cash'
          ? Number.isFinite(num) && num >= myTotalRequired
            ? num
            : myTotalRequired
          : 0;
      if (studentPaymentMethod === 'cash') {
        setStudentPreparedInput(String(validCash));
      }

      const nowIso = new Date().toISOString();
      const { mergedAllSentOrders, totalRequired, effectiveTotalCash } =
        prepareOrdersForSupervisorSubmission({
          sentOrders: combinedMySentOrders,
          draftOrders: myDraftOrders,
          paymentMethod: studentPaymentMethod,
          totalPreparedCash: validCash,
          activeDeliveryFee: myEffectiveDeliveryFee,
          nowIso,
        });

      const finalOrders: RoommateOrderItem[] = mergedAllSentOrders.map((ord) => ({
        ...ord,
        isDeliveryExempt: isCurrentStudentDeliveryExempt,
      }));

      // Guard against concurrent background polls while submitting
      lastLocalStudentOrdersWriteMsRef.current = Date.now();
      studentFetchSeqRef.current += 1;

      const res = await fetch('/api/orders/batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getStudentOrSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          deviceId,
          orders: finalOrders,
          paymentMethod: studentPaymentMethod,
          totalCashPaidAmount: effectiveTotalCash,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        orders?: RoommateOrderItem[];
        ordersUpdatedAt?: number;
      };

      if (!res.ok) {
        if (res.status === 401) {
          setSubmitOrderError(
            'انتهت صلاحية جلسة الدخول — يرجى تسجيل الخروج والدخول مرة أخرى بالباسورد أو كود البريد الإلكتروني.'
          );
          return;
        }
        setSubmitOrderError(
          data.error ||
            'تعذر وصول الطلب للمشرف — لم يتم مسح طلباتك من المسودة، تأكد من البيانات أو حاول مرة أخرى.'
        );
        if (res.status === 400 || res.status === 403) {
          void fetchMyPhoneOrders();
        }
        return;
      }

      const serverSavedMap = new Map(
        (Array.isArray(data.orders) ? data.orders : []).map((o) => [o.id, o])
      );
      const authoritativeOrders = finalOrders.map((ord) => serverSavedMap.get(ord.id) || ord);

      if (typeof data.ordersUpdatedAt === 'number' && data.ordersUpdatedAt > 0) {
        lastMasterOrdersUpdatedAtRef.current = Math.max(
          lastMasterOrdersUpdatedAtRef.current,
          data.ordersUpdatedAt
        );
      }
      lastLocalStudentOrdersWriteMsRef.current = Date.now();

      // Only commit sent vault & clear drafts AFTER server confirmed HTTP 2xx receipt
      persistSentVault(authoritativeOrders);
      persistDrafts([]);
      setMyStudentOrders(authoritativeOrders);
      for (const ord of authoritativeOrders) {
        deletedOrderIdsRef.current.delete(ord.id);
      }

      if (firebaseOptedIn && firebaseModuleRef.current) {
        for (const ord of authoritativeOrders) {
          void firebaseModuleRef.current.saveOrderItemToFirestore(ord);
        }
      }

      const changeVal =
        studentPaymentMethod === 'cash'
          ? Math.max(0, Math.round((effectiveTotalCash - totalRequired) * 100) / 100)
          : 0;
      setStudentOrderSubmittedMsg(
        studentPaymentMethod === 'cash'
          ? `تم إرسال طلبك للمشرف بنجاح ✅ وهيفضل محفوظ لحد ما المشرف يعمل مسح الكل (المطلوب: ${totalRequired} ج.م${
              myEffectiveDeliveryFee > 0 ? ` شاملة ${myEffectiveDeliveryFee} ج.م دليفري` : ''
            } · هتجهز: ${effectiveTotalCash} ج.م${
              changeVal > 0 ? ` · الباقي ليك: ${changeVal} ج.م` : ''
            })`
          : `تم إرسال طلبك للمشرف بنجاح ✅ وهيفضل محفوظ لحد ما المشرف يعمل مسح الكل (المطلوب فودافون كاش: ${totalRequired} ج.م${
              myEffectiveDeliveryFee > 0 ? ` شاملة ${myEffectiveDeliveryFee} ج.م دليفري` : ''
            })`
      );
    } catch {
      setSubmitOrderError(
        'تعذر الاتصال بالسيرفر لإرسال الطلب — طلباتك ما زالت محفوظة بالمسودة، تأكد من الشبكة واضغط إرسال مرة أخرى.'
      );
    } finally {
      setIsSubmittingToSupervisor(false);
    }
  };

  const handleUpdateOrderQuantity = async (orderId: string, newQuantity: number) => {
    const isSupervisor = edition === 'master' && isMasterUnlocked;
    if (!isSupervisor && !canModifyOrdersInSession(sessionStatus)) {
      setStatusBanner('تم إرسال الطلب وتقفيل التعديل — لا يمكن تعديل الأصناف بعد مرحلة "اتبعت".');
      return;
    }

    const clamped = Math.max(1, Math.min(100, newQuantity));

    // If item is still a local draft, update locally ONLY (never publish to Supervisor)
    if (draftOrderIdsSet.has(orderId)) {
      persistDrafts((prev) =>
        prev.map((o) =>
          o.id === orderId ? { ...o, quantity: clamped, updatedAt: new Date().toISOString() } : o
        )
      );
      setStudentOrderSubmittedMsg(null);
      return;
    }

    const target = combinedMySentOrders.find((o) => o.id === orderId);
    if (
      !target ||
      !canUserModifyOrder(target, {
        deviceId,
        name: savedStudentName,
        room: savedStudentRoom,
        isSupervisorUnlocked: isSupervisor,
      })
    ) {
      setStatusBanner('غير مسموح بتعديل طلب مستخدم آخر.');
      return;
    }

    lastLocalStudentOrdersWriteMsRef.current = Date.now();
    studentFetchSeqRef.current += 1;

    const updatedList = combinedMySentOrders.map((o) =>
      o.id === orderId ? { ...o, quantity: clamped, updatedAt: new Date().toISOString() } : o
    );
    const newItemsSub =
      Math.round(
        updatedList.reduce((acc, o) => acc + o.quantity * o.unitPrice, 0) * 100
      ) / 100;
    const newTotalReq = Math.round((newItemsSub + myEffectiveDeliveryFee) * 100) / 100;
    const hadCustomHigherBill = sentPreparedCash > myTotalRequired;
    const desiredCash =
      sentPaymentMethod === 'cash'
        ? hadCustomHigherBill
          ? Math.max(newTotalReq, sentPreparedCash)
          : newTotalReq
        : 0;

    if (firebaseOptedIn && firebaseModuleRef.current) {
      void firebaseModuleRef.current.updateOrderItemStudentFieldsInFirestore(orderId, {
        qty: clamped,
      });
    }

    try {
      const patchRes = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(isSupervisor ? getSupervisorAuthHeaders() : getStudentOrSupervisorAuthHeaders()),
        },
        body: JSON.stringify({
          deviceId,
          quantity: clamped,
        }),
      });
      if (!isSupervisor && patchRes.status === 401) {
        setSubmitOrderError(
          'انتهت صلاحية جلسة الدخول — يرجى تسجيل الخروج والدخول مرة أخرى بالباسورد أو كود البريد الإلكتروني.'
        );
      }
    } catch {
      // ignore
    }

    await applyPaymentAcrossMyOrders(updatedList, sentPaymentMethod, desiredCash);
  };

  // Step 1: Master marks money received (استلمت الفلوس) WITHOUT erasing student's cashPaidAmount / changeDue
  const handleMarkRoommatePaid = async (summary: RoommateFinancialSummary) => {
    const itemIds = summary.items.map((i) => i.id);
    const nowIso = new Date().toISOString();
    const hasPendingChange = summary.paymentMethod === 'cash' && summary.changeDue > 0;
    const itemIdSet = new Set(itemIds);

    lastLocalMasterOrdersWriteMsRef.current = Date.now();
    lastLocalStudentOrdersWriteMsRef.current = Date.now();
    masterFetchSeqRef.current += 1;
    studentFetchSeqRef.current += 1;

    if (firebaseOptedIn && firebaseModuleRef.current) {
      for (const item of summary.items) {
        void firebaseModuleRef.current.updateOrderItemSupervisorFieldsInFirestore(item.id, {
          isPaid: true,
        });
      }
    }

    const applyPaidState = (list: RoommateOrderItem[]) =>
      list.map((o) =>
        itemIdSet.has(o.id)
          ? {
              ...o,
              isPaid: true,
              isChangeReturned: !hasPendingChange,
              updatedAt: nowIso,
            }
          : o
      );

    persistMasterOrders(applyPaidState);
    setMyStudentOrders(applyPaidState);
    persistSentVault((prev) =>
      prev.some((o) => itemIdSet.has(o.id)) ? applyPaidState(prev) : prev
    );

    try {
      const res = await fetch('/api/orders/settle-roommate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          orderIds: itemIds,
          action: 'mark_paid',
          isChangeReturned: !hasPendingChange,
          orderSnapshots: summary.items,
        }),
      });
      if (res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { ordersUpdatedAt?: number };
        if (typeof data.ordersUpdatedAt === 'number' && data.ordersUpdatedAt > 0) {
          lastMasterOrdersUpdatedAtRef.current = Math.max(
            lastMasterOrdersUpdatedAtRef.current,
            data.ordersUpdatedAt
          );
        }
        lastLocalMasterOrdersWriteMsRef.current = Date.now();
      }
    } catch {
      // ignore
    }
  };

  // Step 2A: Master sets or edits owed change (خانة الباقي لوحده) AFTER receiving money
  const handleUpdateRoommateChange = async (
    summary: RoommateFinancialSummary,
    rawChangeAmount: number
  ) => {
    const itemIds = summary.items.map((i) => i.id);
    if (itemIds.length === 0) return;
    const itemIdSet = new Set(itemIds);
    const nowIso = new Date().toISOString();
    const cleanChange =
      Number.isFinite(rawChangeAmount) && rawChangeAmount > 0
        ? Math.round(rawChangeAmount * 100) / 100
        : 0;
    const targetTotalCash =
      summary.paymentMethod === 'cash'
        ? Math.round((summary.totalRequired + cleanChange) * 100) / 100
        : 0;
    const firstId = summary.items[0].id;

    lastLocalMasterOrdersWriteMsRef.current = Date.now();
    lastLocalStudentOrdersWriteMsRef.current = Date.now();
    masterFetchSeqRef.current += 1;
    studentFetchSeqRef.current += 1;

    if (firebaseOptedIn && firebaseModuleRef.current) {
      for (const item of summary.items) {
        const nextCashForItem = item.id === firstId ? targetTotalCash : 0;
        void firebaseModuleRef.current.updateOrderItemSupervisorFieldsInFirestore(item.id, {
          isPaid: true,
          cashPaidAmount: nextCashForItem,
        });
      }
    }

    const applyLocalChange = (list: RoommateOrderItem[]) =>
      list.map((o) => {
        if (!itemIdSet.has(o.id)) return o;
        return {
          ...o,
          isPaid: true,
          cashPaidAmount: o.id === firstId ? targetTotalCash : 0,
          isChangeReturned: cleanChange === 0,
          updatedAt: nowIso,
        };
      });

    persistMasterOrders(applyLocalChange);
    setMyStudentOrders(applyLocalChange);
    persistSentVault((prev) =>
      prev.some((o) => itemIdSet.has(o.id)) ? applyLocalChange(prev) : prev
    );

    try {
      const res = await fetch('/api/orders/settle-roommate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          orderIds: itemIds,
          action: cleanChange === 0 ? 'return_change' : 'set_change',
          totalRequired: summary.totalRequired,
          changeAmount: cleanChange,
          orderSnapshots: summary.items,
        }),
      });
      if (res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { ordersUpdatedAt?: number };
        if (typeof data.ordersUpdatedAt === 'number' && data.ordersUpdatedAt > 0) {
          lastMasterOrdersUpdatedAtRef.current = Math.max(
            lastMasterOrdersUpdatedAtRef.current,
            data.ordersUpdatedAt
          );
        }
        lastLocalMasterOrdersWriteMsRef.current = Date.now();
      }
    } catch {
      // ignore
    }
  };

  // Step 2B: Master marks change returned (تم تسليم الباقي) independently
  const handleReturnRoommateChange = async (summary: RoommateFinancialSummary) => {
    await handleUpdateRoommateChange(summary, 0);
  };

  // Master full edit for a student's orders, payment status, payment method, and paid cash amount
  const handleSupervisorEditStudentOrders = async (
    summary: RoommateFinancialSummary,
    draft: SupervisorStudentEditDraft
  ) => {
    const nowIso = new Date().toISOString();
    const result = applySupervisorStudentEdits(summary, draft, nowIso);
    if (!result.valid) {
      setStatusBanner(result.errorAr || 'تعذر حفظ التعديلات.');
      return;
    }

    const { updatedOrders, addedOrders, deletedOrderIds } = result;
    const deletedSet = new Set(deletedOrderIds);
    const updatedById = new Map(updatedOrders.map((o) => [o.id, o]));

    lastLocalMasterOrdersWriteMsRef.current = Date.now();
    lastLocalStudentOrdersWriteMsRef.current = Date.now();
    masterFetchSeqRef.current += 1;
    studentFetchSeqRef.current += 1;
    if (deletedOrderIds.length > 0) {
      markOrdersDeletedLocally(deletedOrderIds);
    }

    if (firebaseOptedIn && firebaseModuleRef.current) {
      for (const delId of deletedOrderIds) {
        void firebaseModuleRef.current.deleteOrderItemFromFirestore(delId);
      }
      for (const item of updatedOrders) {
        void firebaseModuleRef.current.updateOrderItemSupervisorFieldsInFirestore(item.id, {
          isPaid: item.isPaid,
          cashPaidAmount: item.cashPaidAmount,
        });
      }
      for (const item of addedOrders) {
        void firebaseModuleRef.current.saveOrderItemToFirestore(item);
      }
    }

    // 2. Update React local lists
    const applyListUpdate = (list: RoommateOrderItem[]) => {
      const filtered = list
        .filter((o) => !deletedSet.has(o.id))
        .map((o) => updatedById.get(o.id) || o);
      return [...addedOrders, ...filtered];
    };

    persistMasterOrders(applyListUpdate);
    setMyStudentOrders((prev) => {
      const touchesMine = prev.some(
        (o) => deletedSet.has(o.id) || updatedById.has(o.id)
      );
      if (!touchesMine) return prev;
      return applyListUpdate(prev);
    });
    persistSentVault((prev) => {
      const touchesMine = prev.some(
        (o) => deletedSet.has(o.id) || updatedById.has(o.id)
      );
      if (!touchesMine) return prev;
      return applyListUpdate(prev);
    });

    // 3. Persist atomically in ONE request to authenticated backend API
    try {
      const res = await fetch('/api/orders/supervisor-edit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          deletedOrderIds,
          updatedOrders,
          addedOrders,
        }),
      });
      if (res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { ordersUpdatedAt?: number };
        if (typeof data.ordersUpdatedAt === 'number' && data.ordersUpdatedAt > 0) {
          lastMasterOrdersUpdatedAtRef.current = Math.max(
            lastMasterOrdersUpdatedAtRef.current,
            data.ordersUpdatedAt
          );
        }
        lastLocalMasterOrdersWriteMsRef.current = Date.now();
      }
    } catch {
      // ignore offline backend errors — localStorage already synced
    }

    setStatusBanner(`تم حفظ تعديلات طلبات وحساب ${draft.roommateName} بنجاح ✅`);
  };

  // Master marks whether student received their items (استلم حاجته ولا لسه)
  const handleToggleRoommateDelivered = async (
    summary: RoommateFinancialSummary,
    targetDeliveredState: boolean
  ) => {
    const itemIds = summary.items.map((i) => i.id);
    const itemIdSet = new Set(itemIds);
    const nowIso = new Date().toISOString();

    lastLocalMasterOrdersWriteMsRef.current = Date.now();
    lastLocalStudentOrdersWriteMsRef.current = Date.now();
    masterFetchSeqRef.current += 1;
    studentFetchSeqRef.current += 1;

    if (firebaseOptedIn && firebaseModuleRef.current) {
      for (const item of summary.items) {
        void firebaseModuleRef.current.updateOrderItemSupervisorFieldsInFirestore(item.id, {
          isDelivered: targetDeliveredState,
        });
      }
    }

    const applyDelivered = (list: RoommateOrderItem[]) =>
      list.map((o) =>
        itemIdSet.has(o.id)
          ? {
              ...o,
              isDelivered: targetDeliveredState,
              updatedAt: nowIso,
            }
          : o
      );

    persistMasterOrders(applyDelivered);
    setMyStudentOrders(applyDelivered);
    persistSentVault((prev) =>
      prev.some((o) => itemIdSet.has(o.id)) ? applyDelivered(prev) : prev
    );

    try {
      const res = await fetch('/api/orders/deliver-roommate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          orderIds: itemIds,
          targetDeliveredState,
          orderSnapshots: summary.items,
        }),
      });
      if (res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { ordersUpdatedAt?: number };
        if (typeof data.ordersUpdatedAt === 'number' && data.ordersUpdatedAt > 0) {
          lastMasterOrdersUpdatedAtRef.current = Math.max(
            lastMasterOrdersUpdatedAtRef.current,
            data.ordersUpdatedAt
          );
        }
        lastLocalMasterOrdersWriteMsRef.current = Date.now();
      }
    } catch {
      // ignore
    }
  };

  const handleToggleGroupPurchased = async (
    normalizedKey: string,
    targetPurchasedState: boolean
  ) => {
    const nowIso = new Date().toISOString();
    const matching = combinedAllOrders.filter((o) => o.normalizedItemKey === normalizedKey);

    lastLocalMasterOrdersWriteMsRef.current = Date.now();
    masterFetchSeqRef.current += 1;

    if (firebaseOptedIn && firebaseModuleRef.current) {
      for (const ord of matching) {
        void firebaseModuleRef.current.updateOrderItemSupervisorFieldsInFirestore(ord.id, {
          isPurchased: targetPurchasedState,
        });
      }
    }

    persistMasterOrders((prev) =>
      prev.map((o) =>
        o.normalizedItemKey === normalizedKey
          ? { ...o, isPurchased: targetPurchasedState, updatedAt: nowIso }
          : o
      )
    );

    try {
      const res = await fetch('/api/orders/toggle-group', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          normalizedKey,
          targetPurchasedState,
          orderSnapshots: matching,
        }),
      });
      if (res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { ordersUpdatedAt?: number };
        if (typeof data.ordersUpdatedAt === 'number' && data.ordersUpdatedAt > 0) {
          lastMasterOrdersUpdatedAtRef.current = Math.max(
            lastMasterOrdersUpdatedAtRef.current,
            data.ordersUpdatedAt
          );
        }
        lastLocalMasterOrdersWriteMsRef.current = Date.now();
      }
    } catch {
      // ignore
    }
  };

  const handleDeleteOrdersBatch = async (orderIds: string[]) => {
    if (orderIds.length === 0) return;
    const isSupervisor = edition === 'master' && isMasterUnlocked;
    if (!isSupervisor) {
      for (const id of orderIds) {
        await handleDeleteOrder(id);
      }
      return;
    }

    const deleteSet = new Set(orderIds);
    lastLocalMasterOrdersWriteMsRef.current = Date.now();
    lastLocalStudentOrdersWriteMsRef.current = Date.now();
    masterFetchSeqRef.current += 1;
    studentFetchSeqRef.current += 1;

    setDeleteOrderSignal((prev) => prev + 1);
    markOrdersDeletedLocally(orderIds);
    persistSentVault((prev) => prev.filter((o) => !deleteSet.has(o.id)));
    setMyStudentOrders((prev) => prev.filter((o) => !deleteSet.has(o.id)));
    persistMasterOrders((prev) => prev.filter((o) => !deleteSet.has(o.id)));
    setFirestoreMasterOrders((prev) => prev.filter((o) => !deleteSet.has(o.id)));

    if (firebaseOptedIn && firebaseModuleRef.current) {
      for (const id of orderIds) {
        void firebaseModuleRef.current.deleteOrderItemFromFirestore(id);
      }
    }

    try {
      const res = await fetch('/api/orders/delete-batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({ orderIds }),
      });
      if (res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { ordersUpdatedAt?: number };
        if (typeof data.ordersUpdatedAt === 'number' && data.ordersUpdatedAt > 0) {
          lastMasterOrdersUpdatedAtRef.current = Math.max(
            lastMasterOrdersUpdatedAtRef.current,
            data.ordersUpdatedAt
          );
        }
        lastLocalMasterOrdersWriteMsRef.current = Date.now();
      }
    } catch {
      // ignore
    }
  };

  const handleDeleteOrder = async (orderId: string) => {
    const isSupervisor = edition === 'master' && isMasterUnlocked;
    if (!isSupervisor && !canModifyOrdersInSession(sessionStatus)) {
      setStatusBanner('تم إرسال الطلب وتقفيل الحذف — لا يمكن حذف الأصناف بعد مرحلة "اتبعت".');
      return;
    }

    // Deleting a local draft item never touches Supervisor or backend API
    if (!isSupervisor && draftOrderIdsSet.has(orderId)) {
      setDeleteOrderSignal((prev) => prev + 1);
      persistDrafts((prev) => prev.filter((o) => o.id !== orderId));
      return;
    }

    const targetOrder =
      combinedMySentOrders.find((o) => o.id === orderId) ||
      combinedAllOrders.find((o) => o.id === orderId);
    if (
      targetOrder &&
      !canUserModifyOrder(targetOrder, {
        deviceId,
        name: savedStudentName,
        room: savedStudentRoom,
        isSupervisorUnlocked: isSupervisor,
      })
    ) {
      setStatusBanner('غير مسموح بحذف طلب مستخدم آخر.');
      return;
    }

    if (isSupervisor) {
      lastLocalMasterOrdersWriteMsRef.current = Date.now();
      masterFetchSeqRef.current += 1;
    }
    lastLocalStudentOrdersWriteMsRef.current = Date.now();
    studentFetchSeqRef.current += 1;

    setDeleteOrderSignal((prev) => prev + 1);
    markOrderDeletedLocally(orderId);
    const remainingSentOrders = combinedMySentOrders.filter((o) => o.id !== orderId);
    persistSentVault((prev) => prev.filter((o) => o.id !== orderId));
    setMyStudentOrders((prev) => prev.filter((o) => o.id !== orderId));
    persistMasterOrders((prev) => prev.filter((o) => o.id !== orderId));
    setFirestoreMasterOrders((prev) => prev.filter((o) => o.id !== orderId));

    if (firebaseOptedIn && firebaseModuleRef.current) {
      void firebaseModuleRef.current.deleteOrderItemFromFirestore(orderId);
    }

    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}?deviceId=${encodeURIComponent(deviceId)}`,
        {
          method: 'DELETE',
          headers: {
            ...(isSupervisor ? getSupervisorAuthHeaders() : getStudentOrSupervisorAuthHeaders()),
          },
        }
      );
      if (isSupervisor && res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (!isSupervisor && res.status === 401) {
        setSubmitOrderError(
          'انتهت صلاحية جلسة الدخول — يرجى تسجيل الخروج والدخول مرة أخرى بالباسورد أو كود البريد الإلكتروني.'
        );
        return;
      }
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { ordersUpdatedAt?: number };
        if (typeof data.ordersUpdatedAt === 'number' && data.ordersUpdatedAt > 0) {
          lastMasterOrdersUpdatedAtRef.current = Math.max(
            lastMasterOrdersUpdatedAtRef.current,
            data.ordersUpdatedAt
          );
        }
        if (isSupervisor) {
          lastLocalMasterOrdersWriteMsRef.current = Date.now();
        }
      }
    } catch {
      // ignore
    }

    if (edition === 'student' && remainingSentOrders.length > 0) {
      const newItemsSub =
        Math.round(
          remainingSentOrders.reduce((acc, o) => acc + o.quantity * o.unitPrice, 0) * 100
        ) / 100;
      const newTotalReq = Math.round((newItemsSub + myEffectiveDeliveryFee) * 100) / 100;
      const hadCustomHigherBill = sentPreparedCash > myTotalRequired;
      const desiredCash =
        sentPaymentMethod === 'cash'
          ? hadCustomHigherBill
            ? Math.max(newTotalReq, sentPreparedCash)
            : newTotalReq
          : 0;
      await applyPaymentAcrossMyOrders(
        remainingSentOrders,
        sentPaymentMethod,
        desiredCash
      );
    }
  };

  const handleDecrementSyrianItem = async (itemName: string) => {
    const targetKey = normalizeArabicItemName(itemName);
    const matchingDraft = myDraftOrders.find(
      (o) => o.itemName === itemName || o.normalizedItemKey === targetKey
    );
    if (matchingDraft) {
      if (matchingDraft.quantity > 1) {
        await handleUpdateOrderQuantity(matchingDraft.id, matchingDraft.quantity - 1);
      } else {
        await handleDeleteOrder(matchingDraft.id);
      }
      return;
    }

    const matchingSent = combinedMySentOrders.find(
      (o) => o.itemName === itemName || o.normalizedItemKey === targetKey
    );
    if (matchingSent) {
      if (matchingSent.quantity > 1) {
        await handleUpdateOrderQuantity(matchingSent.id, matchingSent.quantity - 1);
      } else {
        await handleDeleteOrder(matchingSent.id);
      }
    }
  };

  // Supervisor single-button status cycle: مفتوح -> اتبعت -> وصل -> مفتوح
  const handleAdvanceSessionStatus = async () => {
    const nextStatus = getNextSessionStatus(sessionStatusRef.current);
    const nextLocked = nextStatus !== 'open';
    const nowMs = Math.max(Date.now(), lastLockUpdatedAtMsRef.current + 1);
    lastLocalLockWriteMsRef.current = nowMs;
    lastLockUpdatedAtMsRef.current = nowMs;
    initialSyncSettledRef.current = true;
    lastKnownSessionStatusRef.current = nextStatus;
    lastKnownLockRef.current = nextLocked;
    sessionStatusRef.current = nextStatus;
    isOrdersLockedRef.current = nextLocked;
    setSessionStatus(nextStatus);
    setIsOrdersLocked(nextLocked);
    try {
      localStorage.setItem('sakan_session_status_updated_at_v1', String(nowMs));
    } catch {
      // ignore
    }

    triggerSessionStatusNotification(nextStatus, true, { isSupervisor: true });
    void ensureNotificationPermission(handleSubscribedPush)
      .then((perm) => setNotificationPermission(perm))
      .catch(() => {});
    if (firebaseOptedIn && firebaseModuleRef.current) {
      void firebaseModuleRef.current.updateSessionStatusInFirestore(nextStatus);
    }

    try {
      const res = await fetch('/api/orders/session-status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          status: nextStatus,
          updatedAtMs: nowMs,
          excludeEndpoint: myPushSubRef.current?.endpoint,
        }),
      });
      if (res.status === 401) handleSupervisorUnauthorized();
    } catch {
      // ignore
    }
  };

  const handleToggleOrdersLock = async () => {
    const nextLocked = !isOrdersLockedRef.current;
    const nextStatus: SessionStatus = nextLocked ? 'sent' : 'open';
    const nowMs = Math.max(Date.now(), lastLockUpdatedAtMsRef.current + 1);
    lastLocalLockWriteMsRef.current = nowMs;
    lastLockUpdatedAtMsRef.current = nowMs;
    initialSyncSettledRef.current = true;
    lastKnownLockRef.current = nextLocked;
    lastKnownSessionStatusRef.current = nextStatus;
    isOrdersLockedRef.current = nextLocked;
    sessionStatusRef.current = nextStatus;
    setIsOrdersLocked(nextLocked);
    setSessionStatus(nextStatus);
    try {
      localStorage.setItem('sakan_session_status_updated_at_v1', String(nowMs));
    } catch {
      // ignore
    }
    // Supervisor toggles orders: play sound without vibrating the Supervisor's own phone
    triggerSupervisorLockNotification(nextLocked, true, { isSupervisor: true });
    void ensureNotificationPermission(handleSubscribedPush)
      .then((perm) => setNotificationPermission(perm))
      .catch(() => {});
    if (firebaseOptedIn && firebaseModuleRef.current) {
      void firebaseModuleRef.current.updateSessionStatusInFirestore(nextStatus);
    }

    try {
      const res = await fetch('/api/orders/lock', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          locked: nextLocked,
          updatedAtMs: nowMs,
          excludeEndpoint: myPushSubRef.current?.endpoint,
        }),
      });
      if (res.status === 401) handleSupervisorUnauthorized();
    } catch {
      // ignore
    }
  };

  const handleUpdateDeliverySettings = async (nextEnabled: boolean, nextFee: number) => {
    const cleanFee = Math.max(0, Math.round((Number(nextFee) || 0) * 100) / 100);
    const nowMs = Math.max(Date.now(), lastDeliveryUpdatedAtMsRef.current + 1);
    lastLocalDeliveryWriteMsRef.current = nowMs;
    lastDeliveryUpdatedAtMsRef.current = nowMs;
    setIsDeliveryEnabled(nextEnabled);
    setDeliveryFee(cleanFee);
    try {
      localStorage.setItem('sakan_delivery_enabled_v1', nextEnabled ? 'true' : 'false');
      localStorage.setItem('sakan_delivery_fee_v1', String(cleanFee));
      localStorage.setItem('sakan_delivery_updated_at_v1', String(nowMs));
    } catch {
      // ignore
    }
    if (firebaseOptedIn && firebaseModuleRef.current) {
      void firebaseModuleRef.current.updateSessionConfigInFirestore({
        isDeliveryEnabled: nextEnabled,
        deliveryFee: cleanFee,
      });
    }

    try {
      const res = await fetch('/api/orders/delivery', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          enabled: nextEnabled,
          fee: cleanFee,
          updatedAtMs: nowMs,
        }),
      });
      if (res.status === 401) handleSupervisorUnauthorized();
    } catch {
      // ignore
    }
  };

  const handleToggleSyrianMenu = async () => {
    const nextEnabled = !isSyrianMenuEnabled;
    const nowMs = Math.max(Date.now(), lastSyrianUpdatedAtMsRef.current + 1);
    lastLocalSyrianWriteMsRef.current = nowMs;
    lastSyrianUpdatedAtMsRef.current = nowMs;
    setIsSyrianMenuEnabled(nextEnabled);
    try {
      localStorage.setItem('sakan_syrian_menu_enabled_v1', nextEnabled ? 'true' : 'false');
      localStorage.setItem('sakan_syrian_updated_at_v1', String(nowMs));
    } catch {
      // ignore
    }
    if (firebaseOptedIn && firebaseModuleRef.current) {
      void firebaseModuleRef.current.updateSessionConfigInFirestore({
        isSyrianMenuEnabled: nextEnabled,
      });
    }

    try {
      const res = await fetch('/api/orders/syrian-menu', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          enabled: nextEnabled,
          updatedAtMs: nowMs,
        }),
      });
      if (res.status === 401) handleSupervisorUnauthorized();
    } catch {
      // ignore
    }
  };

  const handleUpdateVodafoneCashSettings = async (nextNumber: string, nextName: string) => {
    const cleanNumber = sanitizeTextInput(
      toEnglishDigits(nextNumber || '').replace(/[^0-9+\-\s]/g, ''),
      24
    ).trim();
    const cleanName = sanitizeTextInput(nextName || '', 60).trim();
    const nowMs = Math.max(Date.now(), lastVodafoneUpdatedAtMsRef.current + 1);
    lastLocalVodafoneWriteMsRef.current = nowMs;
    lastVodafoneUpdatedAtMsRef.current = nowMs;
    setVodafoneCashNumber(cleanNumber);
    setVodafoneCashName(cleanName);
    try {
      localStorage.setItem('sakan_vodafone_cash_number_v1', cleanNumber);
      localStorage.setItem('sakan_vodafone_cash_name_v1', cleanName);
      localStorage.setItem('sakan_vodafone_cash_updated_at_v1', String(nowMs));
    } catch {
      // ignore
    }
    if (firebaseOptedIn && firebaseModuleRef.current) {
      void firebaseModuleRef.current.updateSessionConfigInFirestore({
        vodafoneCashNumber: cleanNumber,
        vodafoneCashName: cleanName,
      });
    }

    try {
      const res = await fetch('/api/orders/vodafone-cash', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({
          number: cleanNumber,
          name: cleanName,
          updatedAtMs: nowMs,
        }),
      });
      if (res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (res.ok) {
        setStatusBanner(
          cleanNumber
            ? `تم حفظ رقم فودافون كاش للطلاب: ${cleanNumber}${cleanName ? ` (${cleanName})` : ''} ✅`
            : 'تم تحديث بيانات فودافون كاش ✅'
        );
      }
    } catch {
      // ignore
    }
  };

  const handleStudentUpdateProfile = (newName: string, newRoom: DormRoom) => {
    const cleanName = sanitizeTextInput(newName, 60);
    const cleanRoom = (normalizeDormRoomInput(newRoom) || newRoom) as DormRoom;
    const nowMs = Date.now();
    const email = (savedStudentEmail || localStorage.getItem(SAVED_STUDENT_EMAIL_KEY) || '')
      .trim()
      .toLowerCase();
    const isOwner = isOwnerAccountEmail(email);

    setSavedStudentName(cleanName);
    setSavedStudentRoom(cleanRoom);
    if (!isOwner) {
      setProfileLastEditedAtMs(nowMs);
    }

    // Keep local draft items aligned with updated name & room
    persistDrafts((prev) =>
      prev.map((o) =>
        o.deviceId === deviceId
          ? { ...o, roommateName: cleanName, roomNumber: cleanRoom }
          : o
      )
    );

    try {
      localStorage.setItem(SAVED_STUDENT_NAME_KEY, cleanName);
      localStorage.setItem(SAVED_STUDENT_ROOM_KEY, cleanRoom);
      if (!isOwner) {
        localStorage.setItem(PROFILE_LAST_EDITED_AT_KEY, String(nowMs));
      }

      if (email) {
        const verifiedSession = createVerifiedSessionPayload(email, cleanName, cleanRoom);
        localStorage.setItem(VERIFIED_SESSION_STORAGE_KEY, JSON.stringify(verifiedSession));

        const rawAccounts = localStorage.getItem(REGISTERED_ACCOUNTS_KEY);
        if (rawAccounts) {
          const map = JSON.parse(rawAccounts) as Record<string, Record<string, unknown>>;
          if (map && typeof map === 'object' && map[email]) {
            map[email] = {
              ...map[email],
              name: cleanName,
              room: cleanRoom,
              ...(isOwner ? {} : { lastProfileEditedAt: nowMs }),
            };
            localStorage.setItem(REGISTERED_ACCOUNTS_KEY, JSON.stringify(map));
          }
        }
      }
    } catch {
      // ignore storage errors
    }

    setStatusBanner(
      isOwner
        ? `تم تحديث بياناتك: ${cleanName} — ${cleanRoom} ✅ (حسابك متاح للتعديل في أي وقت)`
        : `تم تحديث بياناتك: ${cleanName} — ${cleanRoom} ✅ (التعديل القادم متاح بعد أسبوع)`
    );
  };

  const handleClearAllOrders = async () => {
    const clearedAtMs = Date.now();
    const allIds = combinedAllOrders.map((o) => o.id);
    lastLocalMasterOrdersWriteMsRef.current = clearedAtMs;
    lastLocalStudentOrdersWriteMsRef.current = clearedAtMs;
    masterFetchSeqRef.current += 1;
    studentFetchSeqRef.current += 1;
    if (firebaseOptedIn && firebaseModuleRef.current) {
      for (const id of allIds) {
        void firebaseModuleRef.current.deleteOrderItemFromFirestore(id);
      }
      void firebaseModuleRef.current.updateSessionStatusInFirestore('open');
    }

    persistMasterOrders([]);
    setFirestoreMasterOrders([]);
    setMyStudentOrders([]);
    persistSentVault([]);
    persistDrafts([]);
    lastLocalLockWriteMsRef.current = clearedAtMs;
    lastLockUpdatedAtMsRef.current = clearedAtMs;
    lastKnownLockRef.current = false;
    lastKnownSessionStatusRef.current = 'open';
    isOrdersLockedRef.current = false;
    sessionStatusRef.current = 'open';
    setIsOrdersLocked(false);
    setSessionStatus('open');
    try {
      localStorage.setItem('sakan_session_status_updated_at_v1', String(clearedAtMs));
    } catch {
      // ignore
    }

    try {
      const res = await fetch('/api/orders/clear', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSupervisorAuthHeaders(),
        },
        body: JSON.stringify({ clearedAtMs }),
      });
      if (res.status === 401) {
        handleSupervisorUnauthorized();
        return;
      }
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { lastClearedAtMs?: number };
        const authoritativeEpoch =
          typeof data.lastClearedAtMs === 'number' && data.lastClearedAtMs > 0
            ? data.lastClearedAtMs
            : clampClearEpochMs(clearedAtMs);
        applyClearEpoch(authoritativeEpoch);
      } else {
        applyClearEpoch(clampClearEpochMs(clearedAtMs));
      }
    } catch {
      applyClearEpoch(clampClearEpochMs(clearedAtMs));
    }
    setStatusBanner('تم مسح القائمة لبدء أوردر جديد (الحالة: مفتوح).');
  };

  const handleCopyMasterSummary = async () => {
    const sortedForCopy = [...aggregatedItems].sort((a, b) =>
      compareOrderItemsBySectionAndPrice(
        { itemName: a.displayName, unitPrice: a.unitPrice },
        { itemName: b.displayName, unitPrice: b.unitPrice }
      )
    );
    const { sandwichesCount, saucesCount } = countSandwichesAndSauces(combinedAllOrders);
    const lines: string[] = [
      `🛒 *مجموع الطلبات للمشرف:*`,
      ...sortedForCopy.map(
        (item) =>
          `• ${item.totalQuantity} × ${item.displayName} = ${item.totalCost} ج.م`
      ),
      `🌯 إجمالي السندوتشات: ${sandwichesCount} | 🧄 إجمالي الصوصات: ${saucesCount}`,
      `────────────────────`,
      `👥 *الاسم والأوض والطلبات والباقي:*`,
      ...roommateSummaries.map((s) => {
        const sortedStudentItems = [...s.items].sort(compareOrderItemsBySectionAndPrice);
        const itemsText = sortedStudentItems.map((i) => `${i.quantity}× ${i.itemName}`).join(' + ');
        return s.isFullyPaid
          ? `• ${s.roommateName} (${s.roomNumber}) [${itemsText}]: مطلوب ${s.totalRequired} ج.م | تم الدفع (خالص)`
          : s.paymentMethod === 'cash'
            ? `• ${s.roommateName} (${s.roomNumber}) [${itemsText}]: مطلوب ${s.totalRequired} ج.م | دفع كاش — لسه مدفعش${
                s.changeDue > 0 ? ` (محضر ${s.cashPaidAmount} ج.م · الباقي ليه: ${s.changeDue} ج.م)` : ''
              }`
            : `• ${s.roommateName} (${s.roomNumber}) [${itemsText}]: مطلوب ${s.totalRequired} ج.م | فودافون كاش — لسه محولش`;
      }),
    ];

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
    } catch {
      // ignore
    }
    setCopiedSummaryRecently(true);
    setStatusBanner('تم نسخ قائمة المشرف والاسم والأوض والباقي.');
    setTimeout(() => setCopiedSummaryRecently(false), 3000);
  };

  const isModificationAllowed = canModifyOrdersInSession(sessionStatus);

  return (
    <div
      id="top"
      data-theme={theme}
      className="min-h-screen overflow-x-clip flex flex-col bg-slate-50 text-slate-900 transition-colors duration-300"
    >
      {/* Top Bar with Student Profile Gear Icon + Theme Toggle + Log Out */}
      <TopBar
        onOpenInstallModal={() => setIsInstallModalOpen(true)}
        isInstalled={isInstalled}
        onOpenEntryScreen={() => {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        showLogoutButton={!showEntryScreen}
        onLogout={handleStudentLogout}
        showProfileSettingsButton={!showEntryScreen && edition === 'student'}
        studentDisplayName={savedStudentName}
        onOpenProfileSettings={() => setIsProfileModalOpen(true)}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />

      {/* Top Session Status Progress Bar (مفتوح -> اتبعت -> وصل) — Hidden on Supervisor login gate */}
      {!showEntryScreen && (edition === 'student' || isMasterUnlocked) && (
        <SessionStatusStepper
          status={sessionStatus}
          isSupervisor={edition === 'master' && isMasterUnlocked}
          onAdvanceStatus={handleAdvanceSessionStatus}
          onOpenSummaryModal={() => setIsSummaryModalOpen(true)}
          totalItemsCount={combinedAllOrders.reduce((acc, o) => acc + o.quantity, 0)}
          isFirebaseConnected={isFirebaseConnected}
          onConnectFirebase={handleConnectFirebase}
        />
      )}

      {/* Offline / Weak Internet PWA Cache Banner */}
      {isOffline && (
        <div
          role="status"
          dir="rtl"
          className="bg-amber-900 text-amber-50 text-xs font-bold px-4 py-2 text-center border-b border-amber-700"
        >
          ⚡ أنت الآن في وضع عدم الاتصال / الإنترنت الضعيف (Offline PWA) — الواجهة محفوظة وتعمل من ذاكرة الجهاز، وسيتم المزامنة تلقائياً فور عودة الشبكة.
        </div>
      )}

      {/* Order Summary Modal (ملخص الطلب: للمشرف فقط) */}
      {edition === 'master' && isMasterUnlocked && (
        <OrderSummaryModal
          isOpen={isSummaryModalOpen}
          onClose={() => setIsSummaryModalOpen(false)}
          orders={combinedAllOrders}
        />
      )}

      {/* Student Profile Modal (عرض الاسم والغرفة وتعديلهم كل أسبوع) */}
      <StudentProfileModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
        currentName={savedStudentName}
        currentRoom={savedStudentRoom}
        currentEmail={savedStudentEmail}
        lastEditedAtMs={profileLastEditedAtMs}
        onSaveProfile={handleStudentUpdateProfile}
      />

      {/* PWA Installation Modal */}
      <PWAInstallModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
        isInstallable={isInstallable}
        onTriggerNativeInstall={install}
      />

      {/* Master Summary Strip ONLY in Master Edition after Supervisor authentication */}
      {!showEntryScreen && edition === 'master' && isMasterUnlocked && (
        <SessionToolbar
          financials={financials}
          onClearAllOrders={handleClearAllOrders}
          onCopyMasterSummary={handleCopyMasterSummary}
          copiedSummaryRecently={copiedSummaryRecently}
          isOrdersLocked={isOrdersLocked}
          onToggleOrdersLock={handleToggleOrdersLock}
          isDeliveryEnabled={isDeliveryEnabled}
          deliveryFee={deliveryFee}
          onUpdateDeliverySettings={handleUpdateDeliverySettings}
          isSyrianMenuEnabled={isSyrianMenuEnabled}
          onToggleSyrianMenu={handleToggleSyrianMenu}
          vodafoneCashNumber={vodafoneCashNumber}
          vodafoneCashName={vodafoneCashName}
          onUpdateVodafoneCashSettings={handleUpdateVodafoneCashSettings}
        />
      )}

      {/* Main Workspace */}
      <main className="flex-1 w-full">
        {/* START / ENTRY SCREEN */}
        {showEntryScreen && (
          <EntryScreen
            initialName={savedStudentName}
            initialRoom={savedStudentRoom}
            initialEmail={savedStudentEmail}
            resolveStudentDeviceId={computeProfileDeviceId}
            onSaveStudentProfileAndEnter={handleSaveStudentProfileAndEnter}
            onEnterEdition={handleSelectEdition}
            onOpenInstallModal={() => setIsInstallModalOpen(true)}
            isInstalled={isInstalled}
            theme={theme}
            onToggleTheme={handleToggleTheme}
          />
        )}

        {!showEntryScreen && (
          <div className="max-w-5xl w-full mx-auto px-4 sm:px-8 py-6">
            {edition === 'master' && isMasterUnlocked && statusBanner && (
              <div
                role="status"
                className="mb-6 p-3.5 rounded-xl bg-slate-900 text-white text-xs sm:text-sm font-medium flex items-center justify-between gap-4"
              >
                <span>{statusBanner}</span>
                <button
                  type="button"
                  onClick={() => setStatusBanner(null)}
                  className="text-xs text-slate-300 hover:text-white underline shrink-0 cursor-pointer"
                >
                  إخفاء
                </button>
              </div>
            )}

            {/* EDITION 1: STUDENT EDITION ONLY (فورم الطالب + طلباتك الخاصة بجهازك فقط) */}
            {edition === 'student' && (
              <div id="student-edition" className="max-w-xl mx-auto space-y-6">
                {!isNotifBannerDismissed && (
                  <div className="p-3.5 rounded-2xl bg-white border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    {notificationPermission !== 'granted' ? (
                      <>
                        <div className="space-y-0.5">
                          <div className="text-xs font-extrabold text-slate-900">
                            إشعارات الموبايل وأنت قافل التطبيق 🔔
                          </div>
                          <div className="text-[11px] text-slate-500">
                            فعّلها مرة واحدة علشان يوصلك إشعار على شاشة القفل أول ما المشرف يفتح طلب جديد أو لما الطلب يوصل السكن.
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              const perm = await ensureNotificationPermission(handleSubscribedPush);
                              setNotificationPermission(perm);
                              playSupervisorLockSound(isOrdersLocked);
                            }}
                            className="min-h-[38px] px-3.5 py-2 text-xs font-bold text-white bg-amber-700 hover:bg-amber-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                          >
                            تفعيل إشعارات الموبايل 🔔
                          </button>
                          <button
                            type="button"
                            onClick={handleDismissNotifBanner}
                            className="min-h-[38px] px-3 py-2 text-xs font-semibold text-slate-500 hover:text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                          >
                            إزالة
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="space-y-0.5">
                          <div className="text-xs font-extrabold text-emerald-800">
                            إشعارات الخلفية وشاشة القفل مفعّلة على موبايلك ✅
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {backgroundTestPending
                              ? 'اقفل التطبيق خالص دلوقتي أو اقفل شاشة الموبايل — هيوصلك الإشعار بالصوت خلال 4 ثواني...'
                              : 'هيوصلك إشعار بالصوت على التليفون تلقائياً أول ما المشرف يفتح طلب جديد أو يغير الحالة إلى "وصل".'}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={backgroundTestPending}
                            onClick={async () => {
                              setBackgroundTestPending(true);
                              await scheduleDelayedBackgroundPushTest(
                                isOrdersLocked,
                                4000,
                                myPushSubRef.current ? [myPushSubRef.current] : []
                              );
                              window.setTimeout(() => {
                                setBackgroundTestPending(false);
                              }, 4500);
                            }}
                            className="min-h-[36px] px-3 py-1.5 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                          >
                            {backgroundTestPending
                              ? 'اقفل التطبيق الآن (4 ثواني)...'
                              : 'تجربة الإشعار وأنت قافل التطبيق 📱'}
                          </button>
                          <button
                            type="button"
                            onClick={handleDismissNotifBanner}
                            className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-rose-700 hover:text-rose-800 bg-rose-50 hover:bg-rose-100 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                          >
                            إزالة
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}

            <OrderFormCard
              nameInputRef={nameInputRef}
              isOrdersLocked={isOrdersLocked || !isModificationAllowed}
              isDeliveryEnabled={isDeliveryEnabled && !isCurrentStudentDeliveryExempt}
              deliveryFee={myEffectiveDeliveryFee}
              isSyrianMenuEnabled={isSyrianMenuEnabled}
              savedStudentName={savedStudentName}
              savedStudentRoom={savedStudentRoom}
              savedStudentEmail={savedStudentEmail}
              ordersCount={combinedMyStudentOrders.length}
              draftOrdersCount={myDraftOrders.length}
              studentOrders={combinedMyStudentOrders}
              deleteSignal={deleteOrderSignal}
              onJumpToSubmit={() => {
                document.getElementById('submit-student-orders-btn')?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'center',
                });
              }}
              onDecrementSyrianItem={handleDecrementSyrianItem}
              onAddOrder={handleAddOrder}
            />

            {/* Student's OWN orders + Unified Total Required & Prepared Cash Section */}
            <section
              id="my-student-orders"
              aria-label="طلباتك والحساب المطلوب منك"
              className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5"
            >
              <div className="pb-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900">
                  طلباتك والحساب المطلوب منك ({combinedMyStudentOrders.length})
                </h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`px-2.5 py-1 rounded-xl text-xs font-bold font-mono tabular-nums inline-flex items-center gap-1.5 border transition-colors ${
                      isCurrentStudentDeliveryExempt
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : myEffectiveDeliveryFee > 0
                          ? 'bg-emerald-600 text-white border-emerald-500 shadow-xs'
                          : 'bg-slate-100 text-slate-400 border-slate-200'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isCurrentStudentDeliveryExempt
                          ? 'bg-emerald-500'
                          : myEffectiveDeliveryFee > 0
                            ? 'bg-white animate-pulse'
                            : 'bg-slate-400'
                      }`}
                    />
                    <span>
                      {isCurrentStudentDeliveryExempt
                        ? '🛵 معفي من الدليفري (0 ج.م)'
                        : myEffectiveDeliveryFee > 0
                          ? `🛵 الدليفري ${myEffectiveDeliveryFee} ج.م`
                          : '🛵 الدليفري'}
                    </span>
                  </span>
                  {combinedMyStudentOrders.length > 0 && (
                    <span className="px-3 py-1 rounded-xl bg-slate-900 text-white text-xs font-bold font-mono tabular-nums">
                      إجمالي المطلوب منك: {myTotalRequired} ج.م
                    </span>
                  )}
                </div>
              </div>

              {!isModificationAllowed && (
                <div
                  role="status"
                  className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs font-bold text-amber-900 flex items-center justify-between gap-2"
                >
                  <span>
                    🔒 حالة الطلب الآن «{getSessionStatusLabelAr(sessionStatus)}» — تم قفل التعديل والحذف على الأصناف بعد مرحلة «اتبعت».
                  </span>
                </div>
              )}

              {combinedMyStudentOrders.length === 0 ? (
                <div className="py-6 text-center space-y-2">
                  <p className="text-xs text-slate-500">
                    لسه مضفتش طلبات — ضيف طلباتك من فوق، ولما تخلص اضغط «إرسال الطلب للمشرف» علشان يوصله ويتحفظ.
                  </p>
                </div>
              ) : (
                <>
                  {myDraftOrders.length > 0 && (
                    <div
                      id="student-unsent-drafts-notice"
                      role="status"
                      className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs font-bold text-amber-900"
                    >
                      ⏳ عندك {myDraftOrders.length} صنف لسه متبعتش للمشرف — مش هيظهر عند المشرف غير لما تضغط زر «إرسال الطلب للمشرف» تحت.
                    </div>
                  )}

                  {myDraftOrders.length === 0 && combinedMySentOrders.length > 0 && (
                    <div
                      id="student-sent-persisted-notice"
                      role="status"
                      className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800"
                    >
                      ✅ طلبك مبعوت للمشرف ومحفوظ عندك لحد ما المشرف يعمل «مسح الكل».
                    </div>
                  )}

                  {isSyrianMenuEnabled ? (
                    <div
                      id="syrian-student-receipt"
                      className="rounded-2xl bg-slate-50 border border-slate-200 p-4 sm:p-5 space-y-3"
                    >
                      <div className="space-y-2.5">
                        {combinedMyStudentOrders.map((order) => {
                          const lineTotal = Math.round(order.quantity * order.unitPrice * 100) / 100;
                          const isDraftItem = draftOrderIdsSet.has(order.id);
                          return (
                            <div
                              key={order.id}
                              className="flex items-center justify-between gap-3 text-xs sm:text-sm"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-bold text-slate-900 truncate">
                                  {order.itemName} <span className="font-mono tabular-nums">× {order.quantity}</span>
                                </span>
                                {isDraftItem && (
                                  <span className="text-[11px] font-bold text-amber-700 shrink-0">
                                    (مسودة)
                                  </span>
                                )}
                              </div>
                              <span className="font-bold font-mono tabular-nums text-slate-900 shrink-0">
                                {lineTotal} ج.م
                              </span>
                            </div>
                          );
                        })}
                      </div>

                      <div className="border-t border-slate-200 pt-3 space-y-2 text-xs sm:text-sm">
                        <div className="flex items-center justify-between gap-3 text-slate-600">
                          <span>إجمالي الأصناف</span>
                          <span className="font-bold font-mono tabular-nums text-slate-900">
                            {myItemsSubtotal} ج.م
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3 text-slate-600">
                          <span>
                            {isCurrentStudentDeliveryExempt
                              ? 'حصة الدليفري (معفي)'
                              : myEffectiveDeliveryFee === 0
                                ? 'حصة الدليفري (مقفول)'
                                : 'حصة الدليفري'}
                          </span>
                          <span className="font-bold font-mono tabular-nums text-slate-900">
                            {myEffectiveDeliveryFee} ج.م
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3 pt-1 text-sm sm:text-base font-extrabold">
                          <span className="text-slate-900">الإجمالي المطلوب منك</span>
                          <span className="font-mono tabular-nums text-amber-700">
                            {myTotalRequired} ج.م
                          </span>
                        </div>
                      </div>

                      {(isMyOrdersFullyPaid || (myCurrentPaymentMethod === 'cash' && myChangeDue > 0)) && (
                        <div className="border-t border-slate-200 pt-2.5 flex items-center justify-between text-xs font-bold">
                          <span className="text-slate-600">
                            {isMyOrdersFullyPaid ? 'حالة الدفع' : 'الباقي ليك عند المشرف'}
                          </span>
                          <span className={isMyOrdersFullyPaid ? 'text-emerald-700' : 'text-amber-700 font-mono tabular-nums'}>
                            {isMyOrdersFullyPaid ? 'تم الدفع (خالص)' : `${myChangeDue} ج.م`}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="divide-y divide-slate-100">
                        {combinedMyStudentOrders.map((order) => {
                          const lineTotal = Math.round(order.quantity * order.unitPrice * 100) / 100;
                          const isDraftItem = draftOrderIdsSet.has(order.id);
                          return (
                            <div
                              key={order.id}
                              className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                            >
                              <div className="flex flex-wrap items-center gap-2 text-sm">
                                <span className="font-bold text-amber-800 font-mono tabular-nums">
                                  {order.quantity} × {order.itemName}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border ${
                                    isDraftItem
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  }`}
                                >
                                  {isDraftItem ? 'مسودة — لم يُرسل' : 'تم الإرسال ✓'}
                                </span>
                                <span className="text-xs text-slate-400" aria-hidden="true">
                                  ·
                                </span>
                                <span className="text-xs font-bold text-slate-700 font-mono tabular-nums">
                                  سعر {order.unitPrice} ج.م
                                </span>
                                <span className="text-xs text-slate-400" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-mono tabular-nums font-bold text-slate-900">
                                  العدد: {order.quantity} ({lineTotal} ج.م)
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  aria-label={`زيادة كمية ${order.itemName}`}
                                  disabled={!isModificationAllowed}
                                  onClick={() => handleUpdateOrderQuantity(order.id, order.quantity + 1)}
                                  className="min-w-[38px] min-h-[38px] px-2.5 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer"
                                >
                                  +1
                                </button>
                                <button
                                  type="button"
                                  aria-label={`تقليل كمية ${order.itemName}`}
                                  onClick={() => {
                                    if (order.quantity > 1) {
                                      handleUpdateOrderQuantity(order.id, order.quantity - 1);
                                    }
                                  }}
                                  disabled={!isModificationAllowed || order.quantity <= 1}
                                  className="min-w-[38px] min-h-[38px] px-2.5 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer"
                                >
                                  −1
                                </button>
                                <button
                                  type="button"
                                  aria-label={`حذف طلب ${order.itemName}`}
                                  disabled={!isModificationAllowed}
                                  onClick={() => handleDeleteOrder(order.id)}
                                  className="min-h-[38px] px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  حذف
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Unified Payment & Prepared Money Section Once After Ordering Everything */}
                      <div className="p-4 sm:p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-4">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          <div className="p-3 rounded-xl bg-white border border-slate-200">
                            <div className="text-[11px] text-slate-500">حساب الطلبات</div>
                            <div className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-slate-900 mt-0.5">
                              {myItemsSubtotal}{' '}
                              <span className="text-xs font-normal text-slate-500">ج.م</span>
                            </div>
                          </div>

                          <div className="p-3 rounded-xl bg-white border border-slate-200">
                            <div className="text-[11px] text-slate-500">فلوس الدليفري</div>
                            <div className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-amber-800 mt-0.5">
                              {myEffectiveDeliveryFee}{' '}
                              <span className="text-xs font-normal text-slate-500">
                                {isCurrentStudentDeliveryExempt ? 'ج.م (معفي)' : 'ج.م'}
                              </span>
                            </div>
                          </div>

                          <div className="p-3 rounded-xl bg-white border border-slate-200">
                            <div className="text-[11px] text-slate-500">الفلوس المطلوبة منك</div>
                            <div className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-slate-900 mt-0.5">
                              {myTotalRequired}{' '}
                              <span className="text-xs font-normal text-slate-500">ج.م</span>
                            </div>
                          </div>

                          <div
                            className={`p-3 rounded-xl border ${
                              isMyOrdersFullyPaid
                                ? 'bg-emerald-50/80 border-emerald-200'
                                : myCurrentPaymentMethod === 'wallet'
                                  ? 'bg-rose-50/80 border-rose-200'
                                  : myChangeDue > 0
                                    ? 'bg-amber-50/80 border-amber-200'
                                    : 'bg-white border-slate-200'
                            }`}
                          >
                            <div
                              className={`text-[11px] font-medium ${
                                isMyOrdersFullyPaid
                                  ? 'text-emerald-900'
                                  : myCurrentPaymentMethod === 'wallet'
                                    ? 'text-rose-900'
                                    : myChangeDue > 0
                                      ? 'text-amber-900'
                                      : 'text-slate-500'
                              }`}
                            >
                              {isMyOrdersFullyPaid
                                ? 'حالة الدفع'
                                : myCurrentPaymentMethod === 'cash' && myChangeDue > 0
                                  ? 'الباقي ليك عند المشرف'
                                  : 'المطلوب دفعه للمشرف'}
                            </div>
                            <div className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-slate-900 mt-0.5">
                              {isMyOrdersFullyPaid ? (
                                <span className="text-sm font-bold text-emerald-700">تم الدفع (خالص)</span>
                              ) : myCurrentPaymentMethod === 'wallet' ? (
                                <span className="text-sm font-bold text-rose-700">
                                  يدفع {myTotalRequired} ج.م
                                </span>
                              ) : myChangeDue > 0 ? (
                                <span className="text-amber-900">
                                  {myChangeDue} <span className="text-xs font-normal text-amber-700">ج.م</span>
                                </span>
                              ) : (
                                <span className="text-sm font-bold text-slate-900">
                                  يدفع {myTotalRequired} ج.م
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    </>
                  )}

                  {!isMyOrdersFullyPaid && (
                    <div className="p-4 sm:p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <span className="text-xs font-bold text-slate-800">
                          طريقة الدفع لكل طلباتك:
                        </span>
                        <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-200/70 rounded-xl">
                          <button
                            type="button"
                            onClick={() => {
                              setStudentOrderSubmittedMsg(null);
                              setStudentPaymentMethod('cash');
                              setStudentPreparedInput(String(myTotalRequired));
                            }}
                            className={`min-h-[38px] px-4 py-1.5 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                              myCurrentPaymentMethod === 'cash'
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            دفع كاش (عادي)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setStudentOrderSubmittedMsg(null);
                              setStudentPaymentMethod('wallet');
                              setStudentPreparedInput('0');
                            }}
                            className={`min-h-[38px] px-4 py-1.5 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                              myCurrentPaymentMethod === 'wallet'
                                ? 'bg-rose-700 text-white shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            فودافون كاش
                          </button>
                        </div>
                      </div>

                      {myCurrentPaymentMethod === 'cash' ? (
                        <div className="space-y-2 pt-2 border-t border-slate-200/80">
                          <label
                            htmlFor="student-total-prepared-cash"
                            className="block text-xs font-bold text-slate-800"
                          >
                            هتجهز كام جنيه كاش للمشرف؟ (لكل طلباتك مع بعض)
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              id="student-total-prepared-cash"
                              type="text"
                              inputMode="decimal"
                              dir="ltr"
                              placeholder="اكتب المبلغ..."
                              value={studentPreparedInput}
                              onChange={(e) => {
                                const raw = toEnglishDigits(e.target.value).replace(/[^0-9.]/g, '');
                                setStudentPreparedInput(raw);
                                setStudentOrderSubmittedMsg(null);
                              }}
                              onBlur={() => {
                                const num = Number(toEnglishDigits(studentPreparedInput));
                                const validCash =
                                  Number.isFinite(num) && num >= myTotalRequired
                                    ? num
                                    : myTotalRequired;
                                setStudentPreparedInput(String(validCash));
                              }}
                              className="w-full h-11 px-3.5 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
                            />
                            <span className="text-xs font-bold text-slate-600 shrink-0">
                              ج.م
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div className="pt-2 border-t border-slate-200/80 space-y-2.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-slate-600 font-medium">
                              المطلوب تحويله فودافون كاش للمشرف عن كل طلباتك:
                            </span>
                            <span className="font-bold font-mono tabular-nums text-rose-700">
                              {myTotalRequired} ج.م
                            </span>
                          </div>

                          <div
                            id="student-vodafone-cash-info"
                            className="p-3 rounded-xl bg-rose-50 border border-rose-200 space-y-1.5"
                          >
                            {vodafoneCashNumber ? (
                              <>
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-bold text-rose-900">
                                    📱 حوّل على رقم فودافون كاش:
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      dir="ltr"
                                      className="font-mono tabular-nums text-sm font-extrabold text-rose-800 bg-white px-2.5 py-0.5 rounded-lg border border-rose-200"
                                    >
                                      {vodafoneCashNumber}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        navigator.clipboard?.writeText(vodafoneCashNumber).catch(() => {});
                                        setCopiedVodafoneRecently(true);
                                        window.setTimeout(() => setCopiedVodafoneRecently(false), 2000);
                                      }}
                                      className="min-h-[28px] px-2.5 py-1 text-[11px] font-bold bg-rose-700 hover:bg-rose-600 text-white rounded-lg transition-colors cursor-pointer"
                                    >
                                      {copiedVodafoneRecently ? 'تم النسخ ✓' : 'نسخ الرقم'}
                                    </button>
                                  </div>
                                </div>
                                {vodafoneCashName && (
                                  <div className="text-xs font-bold text-rose-950">
                                    باسم: <span className="font-extrabold">{vodafoneCashName}</span>
                                  </div>
                                )}
                              </>
                            ) : (
                              <div className="text-[11px] font-semibold text-rose-800">
                                لم يقم المشرف بإضافة رقم فودافون كاش بعد — اسأله على الرقم قبل التحويل.
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {submitOrderError && (
                        <div
                          id="student-submit-error"
                          role="alert"
                          className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800 text-center"
                        >
                          {submitOrderError}
                        </div>
                      )}

                      {studentOrderSubmittedMsg && (
                        <div
                          role="status"
                          className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800 text-center"
                        >
                          {studentOrderSubmittedMsg}
                        </div>
                      )}

                      <div className="pt-1 flex justify-center">
                        <button
                          id="submit-student-orders-btn"
                          type="button"
                          disabled={isSubmittingToSupervisor || isOrdersLocked || !isModificationAllowed}
                          onClick={handleSubmitStudentOrdersToSupervisor}
                          className={`w-full h-12 rounded-xl active:scale-[0.99] font-bold text-sm sm:text-base flex items-center justify-center gap-2 transition-all shadow-md cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                            myDraftOrders.length > 0
                              ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                              : 'bg-slate-900 hover:bg-slate-800 text-white'
                          }`}
                        >
                          <span>
                            {isSubmittingToSupervisor
                              ? 'جاري الإرسال للمشرف...'
                              : myDraftOrders.length > 0
                                ? `إرسال الطلب للمشرف الآن (${myTotalRequired} ج.م${
                                    myEffectiveDeliveryFee > 0
                                      ? ` شاملة ${myEffectiveDeliveryFee} ج.م دليفري`
                                      : ''
                                  })`
                                : `تحديث وإرسال الطلب للمشرف (${myTotalRequired} ج.م${
                                    myEffectiveDeliveryFee > 0
                                      ? ` شاملة ${myEffectiveDeliveryFee} ج.م دليفري`
                                      : ''
                                  })`}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        )}

            {/* EDITION 2: SUPERVISOR EDITION AUTHENTICATION GATE */}
            {edition === 'master' && !isMasterUnlocked && (
              <div id="master-passcode-gate" className="max-w-md mx-auto mt-4">
                <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
                  <form onSubmit={handleUnlockMaster} className="space-y-3" noValidate>
                    <div className="space-y-1">
                      <h2 className="text-base font-extrabold text-slate-900">
                        {isSupervisorNeedsSetup
                          ? 'إعداد باسورد المشرف لأول مرة'
                          : 'دخول لوحة تحكم المشرف'}
                      </h2>
                      <p className="text-xs text-slate-500">
                        {isSupervisorNeedsSetup
                          ? 'قم بتعيين باسورد المشرف (6 أحرف أو أرقام على الأقل) لحماية طلبات وحسابات الطلاب.'
                          : 'أدخل باسورد المشرف للتحقق والوصول إلى الطلبات وتقفيل الحسابات.'}
                      </p>
                    </div>

                    <div>
                      <label
                        htmlFor="master-passcode-input"
                        className="block text-xs font-semibold text-slate-700 mb-1.5"
                      >
                        {isSupervisorNeedsSetup ? 'باسورد المشرف الجديد' : 'باسورد المشرف'}
                      </label>
                      <input
                        id="master-passcode-input"
                        type="password"
                        autoComplete={isSupervisorNeedsSetup ? 'new-password' : 'current-password'}
                        dir="ltr"
                        placeholder={
                          isSupervisorNeedsSetup
                            ? '6 أحرف أو أرقام على الأقل...'
                            : 'اكتب باسورد المشرف...'
                        }
                        value={passcodeInput}
                        onChange={(e) => {
                          setPasscodeInput(toEnglishDigits(e.target.value));
                          setPasscodeError(null);
                        }}
                        className="w-full h-11 px-3.5 text-center font-mono text-base bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
                      />
                    </div>

                    {isSupervisorNeedsSetup && (
                      <div>
                        <label
                          htmlFor="master-passcode-confirm-input"
                          className="block text-xs font-semibold text-slate-700 mb-1.5"
                        >
                          تأكيد باسورد المشرف
                        </label>
                        <input
                          id="master-passcode-confirm-input"
                          type="password"
                          autoComplete="new-password"
                          dir="ltr"
                          placeholder="أعد كتابة الباسورد..."
                          value={supervisorConfirmPasscode}
                          onChange={(e) => {
                            setSupervisorConfirmPasscode(toEnglishDigits(e.target.value));
                            setPasscodeError(null);
                          }}
                          className="w-full h-11 px-3.5 text-center font-mono text-base bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
                        />
                      </div>
                    )}

                    {passcodeError && (
                      <div
                        role="alert"
                        className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800"
                      >
                        {passcodeError}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={isSupervisorAuthLoading}
                        className="flex-1 min-h-[44px] px-4 py-2.5 text-sm font-bold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {isSupervisorAuthLoading
                          ? 'جاري التحقق...'
                          : isSupervisorNeedsSetup
                            ? 'حفظ الباسورد ودخول المشرف'
                            : 'دخول نسخة المشرف'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPasscodeInput('');
                          setSupervisorConfirmPasscode('');
                          setPasscodeError(null);
                          setEdition('student');
                          setShowEntryScreen(true);
                        }}
                        className="min-h-[44px] px-4 py-2.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                      >
                        رجوع لشاشة الدخول
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* EDITION 2: MASTER EDITION UNLOCKED */}
            {edition === 'master' && isMasterUnlocked && (
              <div id="master-edition" className="space-y-5">
                <MasterAggregatedView
                  aggregatedItems={aggregatedItems}
                  onToggleGroupPurchased={handleToggleGroupPurchased}
                />

                <CashSettlementView
                  roommateSummaries={roommateSummaries}
                  onMarkRoommatePaid={handleMarkRoommatePaid}
                  onReturnRoommateChange={handleReturnRoommateChange}
                  onUpdateRoommateChange={handleUpdateRoommateChange}
                  onEditRoommateOrders={handleSupervisorEditStudentOrders}
                  isSyrianMenuEnabled={isSyrianMenuEnabled}
                  onDeleteOrder={handleDeleteOrder}
                  onDeleteOrdersBatch={handleDeleteOrdersBatch}
                />

                <StudentDeliveryView
                  roommateSummaries={roommateSummaries}
                  onToggleRoommateDelivered={handleToggleRoommateDelivered}
                />
              </div>
            )}
          </div>
        )}
      </main>

      {/* Bottom Footer with STEM EL ARISH Logo & Designer Credit */}
      <Footer />
    </div>
  );
}
