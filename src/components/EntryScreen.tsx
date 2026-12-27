import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { type DormRoom } from '../types/orders';
import type { AppEdition } from './TopBar';
import { OtpVerificationCardDemo } from './InteractiveShowcase';
import {
  SAVED_STUDENT_NAME_KEY,
  SAVED_STUDENT_ROOM_KEY,
  SAVED_STUDENT_EMAIL_KEY,
} from './OrderFormCard';
import {
  formatEmailJsError,
  isOwnerAccountEmail,
  OTP_EXPIRY_MS,
  OTP_RESEND_COOLDOWN_SECONDS,
  MAX_AUTH_ATTEMPTS,
  sanitizeTextInput,
  normalizeDormRoomInput,
  toEnglishDigits,
  validateEmailInput,
  validatePasswordInput,
  validateStudentProfileInput,
  validateLoginAccount,
  evaluateAttemptRateLimit,
  createVerifiedSessionPayload,
  hashPassword,
  type RegisteredStudentAccountRecord,
} from '../utils/emailOtpService';

export const REGISTERED_ACCOUNTS_KEY = 'sakan_registered_student_accounts_v20';
const LEGACY_REGISTERED_ACCOUNTS_V1 = 'sakan_registered_student_accounts_v1';
const LEGACY_REGISTERED_ACCOUNTS_V2 = 'sakan_registered_student_accounts_v2';
const LEGACY_REGISTERED_ACCOUNTS_V3 = 'sakan_registered_student_accounts_v3';
export const VERIFIED_SESSION_STORAGE_KEY = 'sakan_verified_session_v20';
export const SAVED_STUDENT_PASSWORD_KEY = 'sakan_saved_student_password_v20';

export interface StoredStudentAccount extends RegisteredStudentAccountRecord {
  room: DormRoom;
}

export function loadRegisteredAccounts(): Record<string, StoredStudentAccount> {
  if (typeof window === 'undefined') return {};
  try {
    localStorage.removeItem(LEGACY_REGISTERED_ACCOUNTS_V1);
    localStorage.removeItem(LEGACY_REGISTERED_ACCOUNTS_V2);
    localStorage.removeItem(LEGACY_REGISTERED_ACCOUNTS_V3);
    const raw = localStorage.getItem(REGISTERED_ACCOUNTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const safeMap: Record<string, StoredStudentAccount> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v && typeof v === 'object') {
        const rec = v as Partial<StoredStudentAccount>;
        const cleanEmail = sanitizeTextInput(String(rec.email || k), 120).toLowerCase();
        const cleanName = sanitizeTextInput(String(rec.name || ''), 60);
        const cleanRoom = normalizeDormRoomInput(String(rec.room || ''));
        const passwordHash = typeof rec.passwordHash === 'string' ? rec.passwordHash : '';
        const profileValid = validateStudentProfileInput(cleanName, cleanRoom);
        if (
          cleanEmail &&
          profileValid.valid &&
          passwordHash.startsWith('sakan_hash_v1$')
        ) {
          safeMap[cleanEmail] = {
            email: cleanEmail,
            name: profileValid.sanitizedName,
            room: profileValid.sanitizedRoom as DormRoom,
            passwordHash,
            createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
            updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : Date.now(),
          };
        }
      }
    }
    return safeMap;
  } catch {
    return {};
  }
}

function saveRegisteredAccountsMap(map: Record<string, StoredStudentAccount>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(LEGACY_REGISTERED_ACCOUNTS_V1);
    localStorage.removeItem(LEGACY_REGISTERED_ACCOUNTS_V2);
    localStorage.setItem(REGISTERED_ACCOUNTS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function persistActiveStudentSessionToLocalStorage(account: StoredStudentAccount): void {
  if (typeof window === 'undefined') return;
  try {
    const cleanName = sanitizeTextInput(account.name, 60);
    const cleanEmail = sanitizeTextInput(account.email, 120).toLowerCase();
    localStorage.setItem(SAVED_STUDENT_NAME_KEY, cleanName);
    localStorage.setItem(SAVED_STUDENT_ROOM_KEY, account.room);
    localStorage.setItem(SAVED_STUDENT_EMAIL_KEY, cleanEmail);

    const map = loadRegisteredAccounts();
    map[cleanEmail] = account;
    saveRegisteredAccountsMap(map);

    const verifiedSession = createVerifiedSessionPayload(cleanEmail, cleanName, account.room);
    localStorage.setItem(VERIFIED_SESSION_STORAGE_KEY, JSON.stringify(verifiedSession));
  } catch {
    // ignore storage quota or private mode errors
  }
}

type AuthViewStep =
  | 'login'
  | 'signup'
  | 'otp-signup'
  | 'forgot-email'
  | 'otp-reset'
  | 'reset-password';

interface EntryScreenProps {
  initialName: string;
  initialRoom: DormRoom | '';
  initialEmail?: string;
  resolveStudentDeviceId?: (name: string, room: string) => string;
  onSaveStudentProfileAndEnter: (
    name: string,
    room: DormRoom,
    email: string,
    studentToken?: string,
    serverDeviceId?: string
  ) => void;
  onEnterEdition: (edition: AppEdition) => void;
  onOpenInstallModal?: () => void;
  isInstalled?: boolean;
  theme?: 'dark' | 'light';
  onToggleTheme?: () => void;
}

export const EntryScreen: React.FC<EntryScreenProps> = ({
  resolveStudentDeviceId,
  onSaveStudentProfileAndEnter,
  onEnterEdition,
  onOpenInstallModal,
  isInstalled = false,
  theme = 'dark',
  onToggleTheme,
}) => {
  const [step, setStep] = useState<AuthViewStep>('login');

  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [confirmNewPassword, setConfirmNewPassword] = useState<string>('');
  const [name, setName] = useState<string>('');
  const [room, setRoom] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [loginNeedsSignup, setLoginNeedsSignup] = useState<boolean>(false);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  const [isLampOn, setIsLampOn] = useState<boolean>(false);
  const [isSwinging, setIsSwinging] = useState<boolean>(false);

  // Server-only OTP state (actual code is generated & hashed exclusively on the server)
  const [sentOtpCode, setSentOtpCode] = useState<string>('');
  const [otpExpiresAt, setOtpExpiresAt] = useState<number>(0);
  const [isOtpVerifiedForReset, setIsOtpVerifiedForReset] = useState<boolean>(false);
  const [isSendingOtp, setIsSendingOtp] = useState<boolean>(false);
  const [isLoggingIn, setIsLoggingIn] = useState<boolean>(false);
  const verifiedStudentTokenRef = useRef<string | null>(null);
  const verifiedServerDeviceIdRef = useRef<string | null>(null);
  const verifiedStudentEmailRef = useRef<string | null>(null);

  // Rate Limit: 60-second cooldown on OTP sending + max 3 failed attempts lockout for 60s
  const [, setSendCooldownSeconds] = useState<number>(0);
  const [authFailedAttempts, setAuthFailedAttempts] = useState<number>(0);
  const [authLockedUntilMs, setAuthLockedUntilMs] = useState<number>(0);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
      setSendCooldownSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const authLockoutSeconds =
    authLockedUntilMs > nowTick
      ? Math.max(1, Math.ceil((authLockedUntilMs - nowTick) / 1000))
      : 0;

  const playIncomingMailSound = () => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.42);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.42);
    } catch {
      // ignore audio errors
    }
  };

  const dispatchGmailVerificationMessage = async (
    targetEmail: string,
    targetName?: string
  ): Promise<{ ok: boolean; errorAr?: string }> => {
    setIsSendingOtp(true);
    verifiedStudentTokenRef.current = null;
    verifiedServerDeviceIdRef.current = null;
    verifiedStudentEmailRef.current = null;

    try {
      const cleanEmail = sanitizeTextInput(targetEmail, 120).toLowerCase();
      const cleanName = sanitizeTextInput(targetName || name || cleanEmail.split('@')[0], 60);
      const cleanRoom = normalizeDormRoomInput(room) || sanitizeTextInput(room, 16);

      // Strictly request OTP generation & email delivery from the server
      const resp = await fetch('/api/auth/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          name: cleanName,
          room: cleanRoom,
        }),
      });
      const data = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        emailSent?: boolean;
        expiresAt?: number;
        cooldownSeconds?: number;
        status?: number;
        error?: string;
      } | null;

      if (!resp.ok || !data?.ok) {
        if (resp.status === 429 && data?.error) {
          return { ok: false, errorAr: data.error };
        }
        const formatted = formatEmailJsError({
          status: data?.status || resp.status,
          text: data?.error || '',
        });
        return {
          ok: false,
          errorAr:
            data?.error && resp.status < 500 && !data?.status
              ? data.error
              : formatted.technicalDetails
                ? `${formatted.messageAr} (${formatted.technicalDetails})`
                : formatted.messageAr,
        };
      }

      const serverExpiresAt =
        typeof data.expiresAt === 'number' && data.expiresAt > Date.now()
          ? data.expiresAt
          : Date.now() + OTP_EXPIRY_MS;

      setSentOtpCode('__SERVER_ONLY__');
      setOtpExpiresAt(serverExpiresAt);
      setSendCooldownSeconds(
        typeof data.cooldownSeconds === 'number' && data.cooldownSeconds > 0
          ? data.cooldownSeconds
          : OTP_RESEND_COOLDOWN_SECONDS
      );
      playIncomingMailSound();

      return { ok: true };
    } catch {
      return {
        ok: false,
        errorAr: 'تعذر الاتصال بالسيرفر لإرسال كود التحقق — يرجى المحاولة مرة أخرى.',
      };
    } finally {
      setIsSendingOtp(false);
    }
  };

  const handleToggleLamp = () => {
    setIsSwinging(true);
    setIsLampOn((prev) => !prev);
    setError(null);
    window.setTimeout(() => setIsSwinging(false), 750);
  };

  const recordFailedAttemptAndSetError = (customReasonAr: string) => {
    const now = Date.now();
    const rate = evaluateAttemptRateLimit(
      authFailedAttempts,
      authLockedUntilMs,
      now,
      MAX_AUTH_ATTEMPTS
    );
    setAuthFailedAttempts(rate.nextFailedAttempts);
    setAuthLockedUntilMs(rate.nextLockedUntilMs);
    if (rate.isLocked) {
      setError(
        `🔒 تم إيقاف المحاولة مؤقتاً لمدة ${rate.remainingSeconds} ثانية لتجاوز الحد الأقصى (${MAX_AUTH_ATTEMPTS} محاولات خاطئة).`
      );
    } else {
      const remainingTries = Math.max(1, MAX_AUTH_ATTEMPTS - rate.nextFailedAttempts);
      setError(`${customReasonAr} (متبقي ${remainingTries} محاولات قبل الإيقاف المؤقت).`);
    }
  };

  // 1. Sign Up Submit -> Sends 4-digit OTP and opens OTP verification screen
  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSendingOtp) return;
    setSuccessNotice(null);

    const now = Date.now();
    if (authLockedUntilMs > now) {
      const rem = Math.max(1, Math.ceil((authLockedUntilMs - now) / 1000));
      setError(`🔒 تم إيقاف المحاولة مؤقتاً لمدة ${rem} ثانية لتجاوز عدد المحاولات المسموح (${MAX_AUTH_ATTEMPTS} محاولات).`);
      return;
    }

    try {
      const profileCheck = validateStudentProfileInput(name, room);
      if (!profileCheck.valid) {
        setError(profileCheck.errorAr || 'من فضلك اكتب الاسم ورقم الغرفة بشكل صحيح.');
        return;
      }

      const emailCheck = validateEmailInput(email);
      if (!emailCheck.valid) {
        setError(emailCheck.errorAr || 'يرجى إدخال بريد إلكتروني صحيح.');
        return;
      }

      const passCheck = validatePasswordInput(password);
      if (!passCheck.valid) {
        setError(passCheck.errorAr || 'يرجى إدخال كلمة مرور قوية (6 أحرف أو أرقام على الأقل).');
        return;
      }

      const accounts = loadRegisteredAccounts();
      if (accounts[emailCheck.sanitized]) {
        setError('هذا البريد الإلكتروني مسجل مسبقاً — يرجى تسجيل الدخول.');
        return;
      }

      setError(null);
      const sendResult = await dispatchGmailVerificationMessage(
        emailCheck.sanitized,
        profileCheck.sanitizedName
      );
      if (!sendResult.ok) {
        if (isOwnerAccountEmail(emailCheck.sanitized)) {
          setSentOtpCode('__MASTER_ONLY__');
          setOtpExpiresAt(Date.now() + OTP_EXPIRY_MS);
          setStep('otp-signup');
          return;
        }
        setError(
          sendResult.errorAr ||
            'تعذر إرسال كود التحقق إلى بريدك الإلكتروني — يرجى التحقق من إعدادات الإيميل.'
        );
        return;
      }
      setStep('otp-signup');
    } catch {
      setError('حدث خطأ غير متوقع أثناء بدء إنشاء الحساب — يرجى المحاولة مرة أخرى.');
    }
  };

  // Complete Sign Up immediately after OTP is verified
  const finalizeSignUpAfterOtp = async () => {
    try {
      const emailCheck = validateEmailInput(email);
      const profileCheck = validateStudentProfileInput(name, room);

      if (!emailCheck.valid || !profileCheck.valid) {
        setError(profileCheck.errorAr || 'بيانات الحساب غير مكتملة — يرجى المحاولة مرة أخرى.');
        setStep('signup');
        return;
      }

      const passwordHash = hashPassword(password, emailCheck.sanitized);
      const now = Date.now();
      const newAccount: StoredStudentAccount = {
        email: emailCheck.sanitized,
        name: profileCheck.sanitizedName,
        room: profileCheck.sanitizedRoom as DormRoom,
        passwordHash,
        createdAt: now,
        updatedAt: now,
      };

      // Persist scrypt-hashed password on server using the verified OTP Student Bearer token
      if (verifiedStudentTokenRef.current && password.trim()) {
        try {
          await fetch('/api/auth/set-password', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${verifiedStudentTokenRef.current}`,
            },
            body: JSON.stringify({
              password,
              name: newAccount.name,
              room: newAccount.room,
            }),
          });
        } catch {
          // Non-blocking: student still enters with their freshly issued OTP Bearer token
        }
      }

      persistActiveStudentSessionToLocalStorage(newAccount);
      setAuthFailedAttempts(0);
      setAuthLockedUntilMs(0);
      onSaveStudentProfileAndEnter(
        newAccount.name,
        newAccount.room,
        newAccount.email,
        verifiedStudentTokenRef.current || undefined,
        verifiedServerDeviceIdRef.current || undefined
      );
    } catch {
      setError('حدث خطأ أثناء حفظ الحساب الجديد — يرجى المحاولة مرة أخرى.');
    }
  };

  // 2. Login Submit (تحقق من كلمة المرور على السيرفر عبر scrypt لإصدار توكن جلسة آمن)
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoggingIn) return;
    setSuccessNotice(null);
    setLoginNeedsSignup(false);

    const now = Date.now();
    if (authLockedUntilMs > now) {
      const rem = Math.max(1, Math.ceil((authLockedUntilMs - now) / 1000));
      setError(`🔒 تم إيقاف المحاولة مؤقتاً لمدة ${rem} ثانية لتجاوز عدد المحاولات المسموح (${MAX_AUTH_ATTEMPTS} محاولات).`);
      return;
    }

    const emailCheck = validateEmailInput(email);
    if (!emailCheck.valid) {
      recordFailedAttemptAndSetError(emailCheck.errorAr || 'البريد الإلكتروني غير صالح');
      return;
    }

    const passCheck = validatePasswordInput(password);
    if (!passCheck.valid) {
      recordFailedAttemptAndSetError(passCheck.errorAr || 'يرجى إدخال الباسورد (6 أحرف أو أرقام على الأقل)');
      return;
    }

    setIsLoggingIn(true);
    setError(null);
    try {
      const resp = await fetch('/api/auth/password-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: emailCheck.sanitized,
          password,
        }),
      });
      const data = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        email?: string;
        name?: string;
        room?: string;
        deviceId?: string;
        token?: string;
        needsOtpVerification?: boolean;
        error?: string;
      } | null;

      if (resp.ok && data?.ok && data?.token) {
        const accounts = loadRegisteredAccounts();
        const existingLocal = accounts[emailCheck.sanitized];
        const resolvedName = sanitizeTextInput(data.name || existingLocal?.name || '', 60);
        const resolvedRoom = (normalizeDormRoomInput(data.room || existingLocal?.room || '') ||
          existingLocal?.room ||
          '') as DormRoom;
        const resolvedEmail = (data.email || emailCheck.sanitized).toLowerCase();
        const profileValid = validateStudentProfileInput(resolvedName, resolvedRoom);

        if (!profileValid.valid) {
          setError('بيانات الحساب غير مكتملة — يرجى إنشاء حساب أو تأكيد بريدك الإلكتروني.');
          return;
        }

        const passwordHash = hashPassword(password, resolvedEmail);
        const activeAccount: StoredStudentAccount = {
          email: resolvedEmail,
          name: profileValid.sanitizedName,
          room: profileValid.sanitizedRoom as DormRoom,
          passwordHash,
          createdAt: existingLocal?.createdAt || Date.now(),
          updatedAt: Date.now(),
        };

        setAuthFailedAttempts(0);
        setAuthLockedUntilMs(0);
        persistActiveStudentSessionToLocalStorage(activeAccount);
        onSaveStudentProfileAndEnter(
          activeAccount.name,
          activeAccount.room,
          activeAccount.email,
          data.token,
          data.deviceId || undefined
        );
        return;
      }

      if (resp.status === 401 && data?.needsOtpVerification) {
        const accounts = loadRegisteredAccounts();
        const existingLocal = accounts[emailCheck.sanitized];
        const localCheck = validateLoginAccount(existingLocal, password, emailCheck.sanitized);
        if (localCheck.valid && existingLocal) {
          setError(
            'حسابك محفوظ على هذا الجهاز فقط — اضغط "نسيت كلمة المرور؟" لتأكيد بريدك مرة واحدة وتفعيل الدخول الآمن من السيرفر.'
          );
          return;
        }
        setLoginNeedsSignup(true);
        setError(
          data.error ||
            'هذا البريد الإلكتروني غير مسجل بعد — يرجى الضغط على "إنشاء حساب" وإدخال الاسم ثنائي ورقم الغرفة أولاً.'
        );
        return;
      }

      if (resp.status === 429) {
        setError(data?.error || 'تم إيقاف المحاولة مؤقتاً لتجاوز عدد المحاولات المسموح.');
        return;
      }

      recordFailedAttemptAndSetError(
        data?.error || 'الباسورد غير صحيح لهذا البريد الإلكتروني'
      );
    } catch {
      setError('تعذر الاتصال بالسيرفر لتسجيل الدخول — تأكد من الاتصال وحاول مرة أخرى.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  // 3A. Forgot Password Step 1: Request 4-digit OTP
  const handleForgotPasswordRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSendingOtp) return;
    setSuccessNotice(null);

    const now = Date.now();
    if (authLockedUntilMs > now) {
      const rem = Math.max(1, Math.ceil((authLockedUntilMs - now) / 1000));
      setError(`🔒 تم إيقاف المحاولة مؤقتاً لمدة ${rem} ثانية لتجاوز عدد المحاولات المسموح (${MAX_AUTH_ATTEMPTS} محاولات).`);
      return;
    }

    try {
      const emailCheck = validateEmailInput(email);
      if (!emailCheck.valid) {
        setError(emailCheck.errorAr || 'يرجى إدخال بريد إلكتروني صحيح.');
        return;
      }

      const accounts = loadRegisteredAccounts();
      const existingAccount = accounts[emailCheck.sanitized];
      if (!existingAccount) {
        setError('هذا البريد الإلكتروني غير مسجل بعد — يرجى إنشاء حساب جديد وإدخال الاسم ثنائي ورقم الغرفة أولاً.');
        return;
      }

      setError(null);
      setIsOtpVerifiedForReset(false);
      const sendResult = await dispatchGmailVerificationMessage(
        emailCheck.sanitized,
        existingAccount?.name || name
      );
      if (!sendResult.ok) {
        if (isOwnerAccountEmail(emailCheck.sanitized)) {
          setSentOtpCode('__MASTER_ONLY__');
          setOtpExpiresAt(Date.now() + OTP_EXPIRY_MS);
          setStep('otp-reset');
          return;
        }
        setError(
          sendResult.errorAr ||
            'تعذر إرسال كود استرجاع الحساب إلى البريد الإلكتروني — يرجى التحقق من إعدادات الإيميل.'
        );
        return;
      }
      setStep('otp-reset');
    } catch {
      setError('تعذر إرسال كود استرجاع الحساب — يرجى المحاولة مرة أخرى.');
    }
  };

  // 3B. Forgot Password Step 3: Save New Password after OTP verification
  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (!isOtpVerifiedForReset || !sentOtpCode) {
        setError('يرجى التحقق من كود الـ OTP أولاً قبل تعيين كلمة مرور جديدة.');
        setStep('otp-reset');
        return;
      }

      const emailCheck = validateEmailInput(email);
      if (!emailCheck.valid) {
        setError('البريد الإلكتروني غير صالح.');
        setStep('forgot-email');
        return;
      }

      const passCheck = validatePasswordInput(newPassword);
      if (!passCheck.valid) {
        setError(passCheck.errorAr || 'يرجى إدخال كلمة مرور جديدة قوية (6 أحرف على الأقل).');
        return;
      }

      if (confirmNewPassword && confirmNewPassword.trim() !== newPassword.trim()) {
        setError('كلمتا المرور غير متطابقتين — يرجى التأكد من تطابق كلمة المرور الجديدة.');
        return;
      }

      const accounts = loadRegisteredAccounts();
      const existing = accounts[emailCheck.sanitized];
      const updatedHash = hashPassword(newPassword, emailCheck.sanitized);

      if (existing) {
        accounts[emailCheck.sanitized] = {
          ...existing,
          passwordHash: updatedHash,
          updatedAt: Date.now(),
        };
        saveRegisteredAccountsMap(accounts);
      }

      // Sync new password to server via scrypt using the OTP-verified Student Bearer token
      if (verifiedStudentTokenRef.current) {
        try {
          const saveResp = await fetch('/api/auth/set-password', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${verifiedStudentTokenRef.current}`,
            },
            body: JSON.stringify({
              password: newPassword,
              name: existing?.name || name,
              room: existing?.room || room,
            }),
          });
          if (!saveResp.ok) {
            setError('تعذر حفظ كلمة المرور الجديدة على السيرفر — يرجى المحاولة مرة أخرى.');
            return;
          }
        } catch {
          setError('تعذر الاتصال بالسيرفر لحفظ كلمة المرور الجديدة.');
          return;
        }
      }

      setNewPassword('');
      setConfirmNewPassword('');
      setPassword(newPassword);
      setIsOtpVerifiedForReset(false);
      setAuthFailedAttempts(0);
      setAuthLockedUntilMs(0);
      setError(null);
      setSuccessNotice('تم حفظ كلمة المرور الجديدة بنجاح! يمكنك الآن تسجيل الدخول.');
      setStep('login');
    } catch {
      setError('حدث خطأ أثناء حفظ كلمة المرور الجديدة — يرجى المحاولة مرة أخرى.');
    }
  };

  const particles = [
    { id: 1, left: '8%', top: '14%', size: 3.5, delay: 0, duration: 5.2 },
    { id: 2, left: '14%', top: '18%', size: 2.5, delay: 0.9, duration: 4.8 },
    { id: 3, left: '19%', top: '11%', size: 3, delay: 0.4, duration: 5.5 },
    { id: 4, left: '25%', top: '15%', size: 3, delay: 1.2, duration: 6.0 },
    { id: 5, left: '31%', top: '12%', size: 2.5, delay: 0.3, duration: 5.0 },
    { id: 6, left: '68%', top: '14%', size: 3, delay: 0.7, duration: 5.8 },
    { id: 7, left: '74%', top: '11%', size: 2.5, delay: 1.5, duration: 5.1 },
    { id: 8, left: '84%', top: '19%', size: 3.5, delay: 0.5, duration: 5.4 },
    { id: 9, left: '12%', top: '44%', size: 2.5, delay: 1.1, duration: 6.2 },
    { id: 10, left: '86%', top: '49%', size: 3.5, delay: 0.2, duration: 4.9 },
    { id: 11, left: '92%', top: '49%', size: 3, delay: 0.8, duration: 5.6 },
  ];

  const isDark = theme !== 'light';
  const isLitAndRaised = isLampOn || step === 'otp-signup' || step === 'otp-reset' || step === 'reset-password';
  const isOtpStep = step === 'otp-signup' || step === 'otp-reset';

  return (
    <div
      id="entry-screen"
      dir="rtl"
      className={`fixed inset-0 z-40 overflow-y-auto flex flex-col justify-between transition-colors duration-500 ${
        isDark ? 'text-white' : 'bg-slate-50 text-slate-900'
      }`}
      style={{
        backgroundColor: isDark ? '#09090b' : '#f8fafc',
      }}
    >
      {/* Subtle Top Warm Ambient Glow + Floating Golden Dust Particles When Lamp Is ON */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden transition-opacity duration-500"
        style={{
          opacity: isLitAndRaised ? (isDark ? 1 : 0.45) : (isDark ? 0.5 : 0.15),
          background: isDark
            ? isLitAndRaised
              ? 'radial-gradient(ellipse 65% 40% at 50% 0%, rgba(217, 158, 38, 0.26) 0%, rgba(9, 9, 11, 0) 72%), radial-gradient(circle at 50% 42%, rgba(250, 204, 21, 0.22) 0%, rgba(9, 9, 11, 0) 60%)'
              : 'radial-gradient(ellipse 55% 28% at 50% 0%, rgba(255, 255, 255, 0.04) 0%, rgba(9, 9, 11, 0) 70%)'
            : isLitAndRaised
              ? 'radial-gradient(ellipse 65% 35% at 50% 0%, rgba(245, 158, 11, 0.16) 0%, rgba(248, 250, 252, 0) 70%)'
              : 'none',
        }}
      />

      {isLitAndRaised && isDark && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
          {particles.map((p) => (
            <motion.span
              key={p.id}
              animate={{
                y: [0, -22, 0],
                x: [0, 7, -5, 0],
                opacity: [0.25, 0.85, 0.25],
              }}
              transition={{
                duration: p.duration,
                delay: p.delay,
                repeat: Infinity,
                ease: 'easeInOut',
              }}
              style={{
                left: p.left,
                top: p.top,
                width: p.size,
                height: p.size,
              }}
              className="absolute rounded-full bg-amber-300 shadow-[0_0_10px_#facc15]"
            />
          ))}
        </div>
      )}

      {/* Minimal Top Navigation Strip */}
      <div className="relative z-10 w-full max-w-6xl mx-auto px-4 sm:px-8 pt-4 pb-2 flex items-center justify-between gap-3">
        <div className="inline-flex items-center gap-2.5">
          <img
            src="/assets/aistudio/image_ed84b54b.png"
            alt="أيقونة طلبات السكن"
            referrerPolicy="no-referrer"
            className="w-7 h-7 rounded-lg object-cover border border-amber-400/30 shrink-0"
          />
          <span className={`text-sm sm:text-base font-extrabold tracking-tight ${isDark ? 'text-white' : 'text-slate-900'}`}>
            طلبات السكن
          </span>
        </div>

        {onToggleTheme && (
          <button
            id="entry-theme-toggle-btn"
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن'}
            title={isDark ? 'تغيير للوضع الفاتح' : 'تغيير للوضع الداكن'}
            className={`w-10 h-10 rounded-full border flex items-center justify-center transition-colors cursor-pointer ${
              isDark
                ? 'bg-white/5 border-white/15 text-amber-300 hover:bg-white/10'
                : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
            }`}
          >
            {isDark ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" fill="currentColor" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            )}
          </button>
        )}
      </div>

      {/* Center Stage: Arabic Title + Lamp Spotlight + Auth Card / Prompt */}
      <div className="relative z-10 w-full max-w-xl mx-auto px-4 py-4 sm:py-6 flex-1 flex flex-col items-center justify-center">
        {/* Hero Header */}
        <div className="text-center space-y-2 mb-4 sm:mb-6">
          <p
            dir="ltr"
            className={`text-[11px] font-bold tracking-[0.22em] uppercase font-mono ${
              isDark ? 'text-amber-400/90' : 'text-amber-700'
            }`}
          >
            STEM EL ARISH
          </p>
          <h1
            className={`text-4xl sm:text-5xl font-extrabold tracking-tight ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}
          >
            طلبات السكن
          </h1>
        </div>

        {/* Original Oldest Hanging Magic Lamp Trigger (Dark Slate when OFF, Glowing Golden when Clicked) */}
        <div className="relative flex flex-col items-center">
          <motion.button
            id="entry-lamp-toggle-btn"
            type="button"
            onClick={handleToggleLamp}
            aria-pressed={isLitAndRaised}
            aria-label={isLitAndRaised ? 'إخفاء نافذة تسجيل الدخول' : 'للدخول أو إنشاء حساب'}
            animate={
              isSwinging
                ? { rotate: [0, -14, 12, -8, 5, 0] }
                : { rotate: 0 }
            }
            transition={{ duration: 0.65, ease: 'easeInOut' }}
            style={{ transformOrigin: 'top center' }}
            className="relative flex flex-col items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-2xl px-6 py-2 cursor-pointer group"
          >
            {/* Hanging Cord */}
            <span
              className={`w-0.5 h-7 block rounded-full transition-colors duration-500 ${
                isLitAndRaised
                  ? 'bg-amber-300/80'
                  : isDark
                    ? 'bg-slate-600'
                    : 'bg-slate-400'
              }`}
            />

            {/* Stylized Trapezoid Shade & Round Bulb Magic Lamp SVG */}
            <svg
              width="86"
              height="65"
              viewBox="0 0 58 44"
              className="relative z-10 overflow-visible"
              aria-hidden="true"
            >
              {/* Warm Cone Glow Under Lamp (only when ON) */}
              {isLitAndRaised && (
                <ellipse
                  cx="29"
                  cy="34"
                  rx="24"
                  ry="10"
                  fill="rgba(250, 204, 21, 0.35)"
                  style={{ filter: 'blur(6px)' }}
                />
              )}

              {/* Bulb */}
              <circle
                cx="29"
                cy="28"
                r="7"
                fill={isLitAndRaised ? '#fef08a' : '#334155'}
                style={{
                  filter: isLitAndRaised ? 'drop-shadow(0 0 12px #facc15)' : 'none',
                  transition: 'all 0.5s ease',
                }}
              />

              {/* Lamp Cap */}
              <rect
                x="23"
                y="2"
                width="12"
                height="5"
                rx="2"
                fill={isLitAndRaised ? '#f59e0b' : '#475569'}
              />

              {/* Trapezoid / Dome Lamp Shade */}
              <path
                d="M19 7H39L49 26C49.6 27.2 48.7 28.5 47.4 28.5H10.6C9.3 28.5 8.4 27.2 9 26L19 7Z"
                fill={isLitAndRaised ? '#facc15' : '#1e293b'}
                stroke={isLitAndRaised ? '#fde047' : '#475569'}
                strokeWidth="1.6"
                style={{
                  filter: isLitAndRaised
                    ? 'drop-shadow(0 0 16px rgba(250, 204, 21, 0.65))'
                    : 'none',
                  transition: 'all 0.5s ease',
                }}
              />
            </svg>

            {/* Clean Login Prompt Directly Beneath Lamp When Closed */}
            {!isLitAndRaised && (
              <div className="relative z-10 mt-5 text-center">
                <p
                  className={`text-sm font-semibold transition-colors group-hover:text-amber-300 ${
                    isDark ? 'text-slate-300' : 'text-slate-700'
                  }`}
                >
                  للدخول أو إنشاء حساب
                </p>
              </div>
            )}
          </motion.button>
        </div>

        {/* Collapsible Glass Auth Card When Lamp Is Toggled ON (or during OTP/Reset) */}
        <AnimatePresence mode="wait">
          {isLitAndRaised && (
            <motion.div
              key="auth-drawer"
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.25 }}
              className="relative z-10 w-full flex flex-col items-center mt-3"
            >
              <AnimatePresence mode="wait">
                {isOtpStep ? (
              /* OTP VERIFICATION CARD */
              <motion.div
                key={step}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.25 }}
                className="w-full space-y-3"
              >
                <OtpVerificationCardDemo
                  enforceExpectedMatch={false}
                  expiresAt={otpExpiresAt}
                  initialCooldownSeconds={OTP_RESEND_COOLDOWN_SECONDS}
                  subtitleText={`تم إرسال كود من 6 أرقام إلى ${email.trim()} — راجع صندوق الوارد أو Spam`}
                  onResendOtp={async () => {
                    const resendResult = await dispatchGmailVerificationMessage(
                      email.trim(),
                      name.trim()
                    );
                    if (!resendResult.ok) {
                      throw new Error(
                        resendResult.errorAr ||
                          'تعذر إعادة إرسال كود التحقق إلى بريدك الإلكتروني.'
                      );
                    }
                  }}
                  onVerifyFallbackOtp={async (code) => {
                    const cleanEmail = email.trim().toLowerCase();
                    const cleanName = sanitizeTextInput(name, 60);
                    const cleanRoom = normalizeDormRoomInput(room) || sanitizeTextInput(room, 16);
                    const requestedDeviceId =
                      resolveStudentDeviceId && cleanName && cleanRoom
                        ? resolveStudentDeviceId(cleanName, cleanRoom)
                        : '';
                    try {
                      const resp = await fetch('/api/auth/verify-otp', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          code,
                          email: cleanEmail,
                          name: cleanName,
                          room: cleanRoom,
                          deviceId: requestedDeviceId,
                        }),
                      });
                      const data = (await resp.json().catch(() => null)) as {
                        ok?: boolean;
                        verified?: boolean;
                        token?: string;
                        deviceId?: string;
                      } | null;
                      if (resp.ok && data?.ok && data?.verified && data?.token) {
                        verifiedStudentTokenRef.current = data.token;
                        verifiedServerDeviceIdRef.current = data.deviceId || requestedDeviceId || null;
                        verifiedStudentEmailRef.current = cleanEmail;
                        return true;
                      }
                    } catch {
                      // continue to owner fallback check if applicable
                    }

                    if (isOwnerAccountEmail(cleanEmail)) {
                      try {
                        const resp = await fetch('/api/auth/verify-master-otp', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            code,
                            email: cleanEmail,
                            name: cleanName,
                            room: cleanRoom,
                            deviceId: requestedDeviceId,
                          }),
                        });
                        const data = (await resp.json().catch(() => null)) as {
                          ok?: boolean;
                          verified?: boolean;
                          token?: string;
                          deviceId?: string;
                        } | null;
                        if (resp.ok && data?.ok && data?.verified) {
                          if (data.token) {
                            verifiedStudentTokenRef.current = data.token;
                            verifiedServerDeviceIdRef.current = data.deviceId || requestedDeviceId || null;
                            verifiedStudentEmailRef.current = cleanEmail;
                          }
                          return true;
                        }
                      } catch {
                        return false;
                      }
                    }
                    return false;
                  }}
                  onVerifiedImmediate={() => {
                    if (step === 'otp-reset') {
                      setIsOtpVerifiedForReset(true);
                    }
                  }}
                  onVerifiedSuccess={() => {
                    if (step === 'otp-signup') {
                      finalizeSignUpAfterOtp();
                    } else {
                      setIsOtpVerifiedForReset(true);
                      setStep('reset-password');
                    }
                  }}
                />

                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setStep(step === 'otp-signup' ? 'signup' : 'login');
                    }}
                    className="text-xs font-semibold text-neutral-400 hover:text-amber-300 transition-colors cursor-pointer"
                  >
                    ← الرجوع لتعديل البيانات
                  </button>
                </div>
              </motion.div>
            ) : (
              <motion.div
                key={step}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.25 }}
                className="w-full max-w-[360px] mx-auto rounded-[24px] px-7 py-7 backdrop-blur-xl"
                style={{
                  backgroundColor: 'rgba(34, 34, 34, 0.76)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  boxShadow: '0 24px 55px rgba(0, 0, 0, 0.65)',
                }}
              >
                {/* Mode Switcher Tabs for Login vs Sign Up */}
                {(step === 'login' || step === 'signup') && (
                  <div
                    dir="rtl"
                    className="grid grid-cols-2 gap-1.5 p-1 mb-5 rounded-xl bg-black/35 border border-white/10"
                  >
                    <button
                      id="entry-switch-to-login-btn"
                      type="button"
                      tabIndex={isLitAndRaised ? 0 : -1}
                      onClick={() => {
                        setStep('login');
                        setError(null);
                      }}
                      className={`py-2 text-xs font-extrabold rounded-lg transition-all cursor-pointer ${
                        step === 'login'
                          ? 'bg-amber-400 text-slate-950 shadow-sm'
                          : 'text-neutral-300 hover:text-white'
                      }`}
                    >
                      تسجيل الدخول
                    </button>
                    <button
                      id="entry-switch-to-signup-btn"
                      type="button"
                      tabIndex={isLitAndRaised ? 0 : -1}
                      onClick={() => {
                        setStep('signup');
                        setError(null);
                        setSuccessNotice(null);
                      }}
                      className={`py-2 text-xs font-extrabold rounded-lg transition-all cursor-pointer ${
                        step === 'signup'
                          ? 'bg-amber-400 text-slate-950 shadow-sm'
                          : 'text-neutral-300 hover:text-white'
                      }`}
                    >
                      إنشاء حساب
                    </button>
                  </div>
                )}

                {step === 'login' && (
                  <div className="space-y-4">
                    <div className="text-center">
                      <h2 className="text-[22px] font-extrabold text-white tracking-tight">
                        تسجيل الدخول
                      </h2>
                    </div>

                    {successNotice && (
                      <div
                        role="status"
                        dir="rtl"
                        className="p-2.5 rounded-xl bg-emerald-950/85 border border-emerald-500/40 text-xs font-bold text-emerald-200 text-center"
                      >
                        {successNotice}
                      </div>
                    )}

                    <form onSubmit={handleLoginSubmit} className="space-y-3" autoComplete="off" noValidate>
                      <div>
                        <input
                          id="entry-student-gmail"
                          aria-label="Gmail"
                          type="email"
                          dir="ltr"
                          autoComplete="off"
                          required
                          disabled={authLockoutSeconds > 0}
                          tabIndex={isLitAndRaised ? 0 : -1}
                          placeholder="example@gmail.com"
                          value={email}
                          onChange={(e) => {
                            setEmail(e.target.value);
                            setError(null);
                          }}
                          className="w-full h-11 px-4 text-sm bg-[#3a3a3a]/85 border border-white/15 rounded-xl text-white placeholder-neutral-400 focus:outline-none focus:border-[#ffd24c] focus:ring-1 focus:ring-[#ffd24c]/50 disabled:opacity-60 transition-all"
                        />
                      </div>

                      <div>
                        <input
                          id="entry-student-password"
                          aria-label="Password"
                          type="password"
                          dir="ltr"
                          autoComplete="new-password"
                          required
                          disabled={authLockoutSeconds > 0}
                          tabIndex={isLitAndRaised ? 0 : -1}
                          placeholder="الباسورد"
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            setError(null);
                          }}
                          className="w-full h-11 px-4 text-sm bg-[#3a3a3a]/85 border border-white/15 rounded-xl text-white placeholder-neutral-400 focus:outline-none focus:border-[#ffd24c] focus:ring-1 focus:ring-[#ffd24c]/50 disabled:opacity-60 transition-all"
                        />
                      </div>

                      <div dir="rtl" className="flex items-center justify-between">
                        <button
                          id="entry-forgot-password-btn"
                          type="button"
                          tabIndex={isLitAndRaised ? 0 : -1}
                          onClick={() => {
                            setError(null);
                            setSuccessNotice(null);
                            setStep('forgot-email');
                          }}
                          className="text-xs font-bold text-amber-300 hover:text-amber-200 underline underline-offset-4 transition-colors cursor-pointer"
                        >
                          نسيت كلمة المرور؟
                        </button>
                      </div>

                      {error && (
                        <div
                          role="alert"
                          dir="rtl"
                          className="p-2.5 rounded-xl bg-rose-950/80 border border-rose-500/40 text-xs font-semibold text-rose-200 text-center space-y-2"
                        >
                          <p>{error}</p>
                          {loginNeedsSignup && (
                            <button
                              id="entry-goto-signup-from-error-btn"
                              type="button"
                              onClick={() => {
                                setError(null);
                                setLoginNeedsSignup(false);
                                setStep('signup');
                              }}
                              className="inline-flex items-center justify-center px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold transition-colors cursor-pointer"
                            >
                              الذهاب لإنشاء حساب (إدخال الاسم والغرفة) ←
                            </button>
                          )}
                        </div>
                      )}

                      <button
                        id="entry-login-submit-btn"
                        type="submit"
                        disabled={isLoggingIn || authLockoutSeconds > 0}
                        aria-busy={isLoggingIn}
                        tabIndex={isLitAndRaised ? 0 : -1}
                        dir="rtl"
                        className="w-full h-11 px-5 text-sm font-extrabold text-[#1c1917] bg-gradient-to-r from-[#ffe47a] via-[#ffd147] to-[#f5a623] hover:brightness-105 disabled:opacity-75 disabled:cursor-not-allowed rounded-xl shadow-[0_6px_20px_rgba(245,166,35,0.28)] transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 inline-flex items-center justify-center gap-2"
                      >
                        {authLockoutSeconds > 0 ? (
                          <span>مغلق مؤقتاً ({authLockoutSeconds} ث)</span>
                        ) : isLoggingIn ? (
                          <span>جارٍ تسجيل الدخول...</span>
                        ) : (
                          <span>تسجيل الدخول</span>
                        )}
                      </button>
                    </form>
                  </div>
                )}

                {step === 'signup' && (
                  <div className="space-y-4">
                    <div className="text-center">
                      <h2 className="text-[22px] font-extrabold text-white tracking-tight">
                        إنشاء حساب جديد
                      </h2>
                    </div>

                    <form onSubmit={handleSignUpSubmit} className="space-y-3" autoComplete="off" noValidate>
                      <div dir="rtl">
                        <input
                          id="entry-signup-name"
                          aria-label="الاسم ثنائي (Full Name)"
                          type="text"
                          lang="ar"
                          dir="rtl"
                          autoComplete="off"
                          required
                          disabled={isSendingOtp || authLockoutSeconds > 0}
                          tabIndex={isLitAndRaised ? 0 : -1}
                          placeholder="الاسم ثنائي"
                          value={name}
                          onChange={(e) => {
                            const rawVal = toEnglishDigits(e.target.value);
                            if (/[a-zA-Z0-9]/.test(rawVal)) {
                              setName(rawVal.replace(/[a-zA-Z0-9]/g, ''));
                              setError('يرجى كتابة الاسم باللغة العربية فقط.');
                              return;
                            }
                            setName(rawVal);
                            setError(null);
                          }}
                          className="w-full h-11 px-4 text-sm bg-[#3a3a3a]/85 border border-white/15 rounded-xl text-white placeholder-neutral-400 focus:outline-none focus:border-[#ffd24c] focus:ring-1 focus:ring-[#ffd24c]/50 disabled:opacity-60"
                        />
                      </div>

                      <div dir="rtl">
                        <input
                          id="entry-signup-room"
                          aria-label="رقم الغرفة (Room Number)"
                          type="text"
                          inputMode="numeric"
                          dir="ltr"
                          autoComplete="off"
                          required
                          disabled={isSendingOtp || authLockoutSeconds > 0}
                          tabIndex={isLitAndRaised ? 0 : -1}
                          placeholder="رقم الغرفة"
                          value={room}
                          onChange={(e) => {
                            const engDigits = toEnglishDigits(e.target.value).replace(/[^0-9]/g, '');
                            setRoom(engDigits);
                            setError(null);
                          }}
                          className="w-full h-11 px-4 text-sm font-mono tabular-nums text-right bg-[#3a3a3a]/85 border border-white/15 rounded-xl text-white placeholder-neutral-400 focus:outline-none focus:border-[#ffd24c] focus:ring-1 focus:ring-[#ffd24c]/50 disabled:opacity-60"
                        />
                      </div>

                      <div>
                        <input
                          id="entry-student-gmail"
                          aria-label="Gmail"
                          type="email"
                          dir="ltr"
                          autoComplete="off"
                          required
                          disabled={isSendingOtp || authLockoutSeconds > 0}
                          tabIndex={isLitAndRaised ? 0 : -1}
                          placeholder="example@gmail.com"
                          value={email}
                          onChange={(e) => {
                            setEmail(e.target.value);
                            setError(null);
                          }}
                          className="w-full h-11 px-4 text-sm bg-[#3a3a3a]/85 border border-white/15 rounded-xl text-white placeholder-neutral-400 focus:outline-none focus:border-[#ffd24c] focus:ring-1 focus:ring-[#ffd24c]/50 disabled:opacity-60 transition-all"
                        />
                      </div>

                      <div>
                        <input
                          id="entry-student-password"
                          aria-label="Password"
                          type="password"
                          dir="ltr"
                          autoComplete="new-password"
                          required
                          disabled={isSendingOtp || authLockoutSeconds > 0}
                          tabIndex={isLitAndRaised ? 0 : -1}
                          placeholder="الباسورد"
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            setError(null);
                          }}
                          className="w-full h-11 px-4 text-sm bg-[#3a3a3a]/85 border border-white/15 rounded-xl text-white placeholder-neutral-400 focus:outline-none focus:border-[#ffd24c] focus:ring-1 focus:ring-[#ffd24c]/50 disabled:opacity-60 transition-all"
                        />
                      </div>

                      {error && (
                        <div
                          role="alert"
                          dir="rtl"
                          className="p-2.5 rounded-xl bg-rose-950/80 border border-rose-500/40 text-xs font-semibold text-rose-200 text-center"
                        >
                          {error}
                        </div>
                      )}

                      <button
                        id="entry-signup-submit-btn"
                        type="submit"
                        disabled={isSendingOtp || authLockoutSeconds > 0}
                        aria-busy={isSendingOtp}
                        tabIndex={isLitAndRaised ? 0 : -1}
                        dir="rtl"
                        className="w-full h-11 px-5 text-sm font-extrabold text-[#1c1917] bg-gradient-to-r from-[#ffe47a] via-[#ffd147] to-[#f5a623] hover:brightness-105 disabled:opacity-75 disabled:cursor-not-allowed rounded-xl shadow-[0_6px_20px_rgba(245,166,35,0.28)] transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 inline-flex items-center justify-center gap-2.5"
                      >
                        {authLockoutSeconds > 0 ? (
                          <span>مغلق مؤقتاً ({authLockoutSeconds} ث)</span>
                        ) : (
                          <span>إرسال كود التحقق (OTP)</span>
                        )}
                      </button>
                    </form>
                  </div>
                )}

                {step === 'forgot-email' && (
                  <div className="space-y-4">
                    <div className="text-center">
                      <h2 className="text-xl font-extrabold text-white tracking-tight">
                        استرجاع كلمة المرور
                      </h2>
                    </div>

                    <form onSubmit={handleForgotPasswordRequestOtp} className="space-y-3.5" noValidate>
                      <div>
                        <input
                          id="entry-forgot-email-input"
                          aria-label="Registered Gmail"
                          type="email"
                          dir="ltr"
                          required
                          disabled={isSendingOtp || authLockoutSeconds > 0}
                          placeholder="example@gmail.com"
                          value={email}
                          onChange={(e) => {
                            setEmail(e.target.value);
                            setError(null);
                          }}
                          className="w-full h-11 px-4 text-sm bg-[#3a3a3a]/85 border border-white/15 rounded-xl text-white placeholder-neutral-400 focus:outline-none focus:border-[#ffd24c] focus:ring-1 focus:ring-[#ffd24c]/50"
                        />
                      </div>

                      {error && (
                        <div
                          role="alert"
                          dir="rtl"
                          className="p-2.5 rounded-xl bg-rose-950/80 border border-rose-500/40 text-xs font-semibold text-rose-200 text-center"
                        >
                          {error}
                        </div>
                      )}

                      <button
                        id="entry-forgot-send-otp-btn"
                        type="submit"
                        disabled={isSendingOtp || authLockoutSeconds > 0}
                        aria-busy={isSendingOtp}
                        dir="rtl"
                        className="w-full h-11 px-5 text-sm font-extrabold text-[#1c1917] bg-gradient-to-r from-[#ffe47a] via-[#ffd147] to-[#f5a623] hover:brightness-105 disabled:opacity-75 rounded-xl shadow-[0_6px_20px_rgba(245,166,35,0.28)] transition-all cursor-pointer inline-flex items-center justify-center gap-2"
                      >
                        {authLockoutSeconds > 0 ? (
                          <span>مغلق مؤقتاً ({authLockoutSeconds} ث)</span>
                        ) : (
                          <span>إرسال كود التحقق (OTP)</span>
                        )}
                      </button>

                      <div className="text-center pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setError(null);
                            setStep('login');
                          }}
                          className="text-xs font-semibold text-neutral-400 hover:text-amber-300 transition-colors cursor-pointer"
                        >
                          ← الرجوع لتسجيل الدخول
                        </button>
                      </div>
                    </form>
                  </div>
                )}

                {step === 'reset-password' && (
                  <div className="space-y-4">
                    <div className="text-center space-y-1">
                      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-[11px] font-extrabold text-emerald-300">
                        <span>✓ تم التحقق من الكود بنجاح</span>
                      </div>
                      <h2 className="text-xl font-extrabold text-white tracking-tight pt-1">
                        تعيين كلمة مرور جديدة
                      </h2>
                    </div>

                    <form onSubmit={handleResetPasswordSubmit} className="space-y-3.5" noValidate>
                      <div>
                        <input
                          id="entry-new-password-input"
                          aria-label="كلمة المرور الجديدة"
                          type="password"
                          dir="ltr"
                          required
                          placeholder="كلمة المرور الجديدة"
                          value={newPassword}
                          onChange={(e) => {
                            setNewPassword(e.target.value);
                            setError(null);
                          }}
                          className="w-full h-11 px-4 text-sm bg-[#3a3a3a]/85 border border-white/15 rounded-xl text-white placeholder-neutral-400 focus:outline-none focus:border-[#ffd24c] focus:ring-1 focus:ring-[#ffd24c]/50"
                        />
                      </div>

                      <div>
                        <input
                          id="entry-confirm-new-password-input"
                          aria-label="تأكيد كلمة المرور الجديدة"
                          type="password"
                          dir="ltr"
                          placeholder="تأكيد كلمة المرور الجديدة"
                          value={confirmNewPassword}
                          onChange={(e) => {
                            setConfirmNewPassword(e.target.value);
                            setError(null);
                          }}
                          className="w-full h-11 px-4 text-sm bg-[#3a3a3a]/85 border border-white/15 rounded-xl text-white placeholder-neutral-400 focus:outline-none focus:border-[#ffd24c] focus:ring-1 focus:ring-[#ffd24c]/50"
                        />
                      </div>

                      {error && (
                        <div
                          role="alert"
                          dir="rtl"
                          className="p-2.5 rounded-xl bg-rose-950/80 border border-rose-500/40 text-xs font-semibold text-rose-200 text-center"
                        >
                          {error}
                        </div>
                      )}

                      <button
                        id="entry-save-new-password-btn"
                        type="submit"
                        dir="rtl"
                        className="w-full h-11 px-5 text-sm font-extrabold text-[#1c1917] bg-gradient-to-r from-[#ffe47a] via-[#ffd147] to-[#f5a623] hover:brightness-105 rounded-xl shadow-[0_6px_20px_rgba(245,166,35,0.28)] transition-all cursor-pointer"
                      >
                        حفظ كلمة المرور وتوجه لتسجيل الدخول
                      </button>
                    </form>
                  </div>
                )}
              </motion.div>
            )}
            </AnimatePresence>
          </motion.div>
        )}
        </AnimatePresence>

        {/* Quick Secondary Actions: Supervisor Login + PWA Install */}
        {!isOtpStep && (
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3 w-full">
            <button
              id="entry-supervisor-btn"
              type="button"
              onClick={() => onEnterEdition('master')}
              className={`min-h-[42px] px-4 py-2 rounded-xl border text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer ${
                isDark
                  ? 'border-amber-400/35 bg-amber-500/5 hover:bg-amber-500/15 text-amber-200'
                  : 'border-amber-400 bg-amber-50 hover:bg-amber-100 text-amber-900'
              }`}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              <span>دخول نسخة المشرف</span>
            </button>

            {!isInstalled && onOpenInstallModal && (
              <button
                id="entry-install-pwa-btn"
                type="button"
                onClick={onOpenInstallModal}
                className={`min-h-[42px] px-4 py-2 rounded-xl border text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer ${
                  isDark
                    ? 'border-white/15 bg-white/5 hover:bg-white/10 text-slate-200'
                    : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-800'
                }`}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                <span>تثبيت التطبيق على الموبايل</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Anchored Footer Credit Visible Directly on First Screen */}
      <footer
        aria-label="تذييل شاشة الدخول — STEM EL ARISH"
        className={`relative z-10 w-full border-t px-4 sm:px-8 py-3.5 ${
          isDark ? 'border-white/10 bg-black/30' : 'border-slate-200 bg-white/80'
        }`}
      >
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <img
              src="/stem-el-arish-logo.svg"
              alt="شعار STEM EL ARISH"
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-lg bg-white p-0.5 object-contain border border-slate-200 shrink-0"
            />
            <div className="leading-tight">
              <p className={`text-xs font-bold ${isDark ? 'text-slate-200' : 'text-slate-800'}`}>
                مصمم المشروع:{' '}
                <span className={isDark ? 'text-amber-300 font-extrabold' : 'text-amber-800 font-extrabold'}>
                  يامن الريس
                </span>
              </p>
              <p dir="ltr" className="text-[11px] font-mono tracking-wider text-slate-400">
                STEM EL ARISH
              </p>
            </div>
          </div>

          <p className="text-xs text-slate-400">
            لسه تحت التطوير، والتحديثات بتوصلك تلقائي
          </p>
        </div>
      </footer>
    </div>
  );
};
