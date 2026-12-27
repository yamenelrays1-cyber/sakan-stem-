import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  evaluateAttemptRateLimit,
  hasDangerousInjectionPayload,
  toEnglishDigits,
} from '../utils/emailOtpService.ts';

export const DEFAULT_RUNTIME_DATA_DIR = path.join(os.tmpdir(), 'sakan-orders-runtime');
const CREDENTIAL_FILENAME = 'supervisor-credential.json';
const SESSION_SECRET_FILENAME = 'session-secret.json';
const ATTEMPTS_FILENAME = 'supervisor-auth-attempts.json';
export const SUPERVISOR_TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const STUDENT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface StoredSupervisorCredential {
  salt: string;
  hash: string;
  updatedAt: number;
}

export interface SupervisorTokenPayload {
  role: 'supervisor';
  iat: number;
  exp: number;
  jti: string;
}

export interface StudentTokenPayload {
  role: 'student';
  email: string;
  name: string;
  room: string;
  deviceId: string;
  iat: number;
  exp: number;
  jti: string;
}

interface IpAttemptRecord {
  failedAttempts: number;
  lockoutUntilMs: number;
}

let cachedRuntimeSecret: string | null = null;

function ensureDir(dirPath: string): void {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
  } catch {
    // ignore
  }
}

function writeSecureJson(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function normalizePasscodeInput(raw: string): string {
  return toEnglishDigits(typeof raw === 'string' ? raw : '').trim();
}

export function validateNewSupervisorPasscode(raw: string): {
  valid: boolean;
  normalized: string;
  errorAr?: string;
} {
  const normalized = normalizePasscodeInput(raw);
  if (!normalized) {
    return {
      valid: false,
      normalized: '',
      errorAr: 'يرجى إدخال باسورد المشرف.',
    };
  }
  if (normalized.length < 6) {
    return {
      valid: false,
      normalized: '',
      errorAr: 'باسورد المشرف يجب أن يكون 6 أحرف أو أرقام على الأقل لحماية بيانات الطلاب.',
    };
  }
  if (normalized.length > 128) {
    return {
      valid: false,
      normalized: '',
      errorAr: 'باسورد المشرف يتجاوز الحد الأقصى المسموح.',
    };
  }
  if (hasDangerousInjectionPayload(normalized)) {
    return {
      valid: false,
      normalized: '',
      errorAr: 'باسورد المشرف يحتوي على رموز غير مسموح بها.',
    };
  }
  return { valid: true, normalized };
}

export function hashSupervisorPasscode(
  rawPasscode: string,
  saltHex?: string
): StoredSupervisorCredential {
  const normalized = normalizePasscodeInput(rawPasscode);
  if (!normalized) {
    throw new Error('Supervisor passcode cannot be empty.');
  }
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(normalized, salt, 64).toString('hex');
  return {
    salt,
    hash,
    updatedAt: Date.now(),
  };
}

function timingSafeSha256Compare(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function verifyPasscodeAgainstRecord(
  candidateRaw: string,
  record: StoredSupervisorCredential | null | undefined
): boolean {
  const candidate = normalizePasscodeInput(candidateRaw);
  if (!candidate || !record || typeof record.salt !== 'string' || typeof record.hash !== 'string') {
    return false;
  }
  if (record.salt.length < 16 || !/^[0-9a-f]{128}$/i.test(record.hash)) {
    return false;
  }
  try {
    const expected = Buffer.from(record.hash, 'hex');
    const actual = crypto.scryptSync(candidate, record.salt, 64);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function getOrCreateSessionSecret(options?: {
  runtimeDir?: string;
  envSecret?: string;
  envPasscode?: string;
}): string {
  const envVal = (options?.envSecret ?? process.env.SESSION_SECRET ?? '').trim();
  if (envVal.length >= 16) {
    return envVal;
  }

  const envPass = normalizePasscodeInput(
    options?.envPasscode ?? process.env.SUPERVISOR_PASSCODE ?? ''
  );
  if (envPass.length > 0) {
    return crypto
      .createHmac('sha256', 'sakan-orders-session-key-v1')
      .update(envPass, 'utf8')
      .digest('hex');
  }

  const runtimeDir = options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  if (!options?.runtimeDir && cachedRuntimeSecret) {
    return cachedRuntimeSecret;
  }

  const secretFile = path.join(runtimeDir, SESSION_SECRET_FILENAME);
  const existing = readJsonSafe<{ secret?: string }>(secretFile);
  if (existing && typeof existing.secret === 'string' && existing.secret.length >= 32) {
    if (!options?.runtimeDir) cachedRuntimeSecret = existing.secret;
    return existing.secret;
  }

  const freshSecret = crypto.randomBytes(32).toString('hex');
  try {
    writeSecureJson(secretFile, { secret: freshSecret, createdAt: Date.now() });
  } catch {
    // ignore ephemeral write issue
  }
  if (!options?.runtimeDir) cachedRuntimeSecret = freshSecret;
  return freshSecret;
}

export function loadStoredSupervisorCredential(
  runtimeDir: string = DEFAULT_RUNTIME_DATA_DIR
): StoredSupervisorCredential | null {
  const credFile = path.join(runtimeDir, CREDENTIAL_FILENAME);
  const parsed = readJsonSafe<Partial<StoredSupervisorCredential>>(credFile);
  if (
    parsed &&
    typeof parsed.salt === 'string' &&
    typeof parsed.hash === 'string' &&
    parsed.salt.length >= 16 &&
    /^[0-9a-f]{128}$/i.test(parsed.hash)
  ) {
    return {
      salt: parsed.salt,
      hash: parsed.hash,
      updatedAt: Number(parsed.updatedAt) || Date.now(),
    };
  }
  return null;
}

export function getSupervisorConfigStatus(options?: {
  runtimeDir?: string;
  envPasscode?: string;
}): { configured: boolean; source: 'env' | 'setup_record' | 'none' } {
  const envPass = normalizePasscodeInput(
    options?.envPasscode ?? process.env.SUPERVISOR_PASSCODE ?? ''
  );
  if (envPass.length > 0) {
    return { configured: true, source: 'env' };
  }
  const stored = loadStoredSupervisorCredential(options?.runtimeDir);
  if (stored) {
    return { configured: true, source: 'setup_record' };
  }
  return { configured: false, source: 'none' };
}

export function signSupervisorSessionToken(options?: {
  runtimeDir?: string;
  envSecret?: string;
  envPasscode?: string;
  nowMs?: number;
  ttlMs?: number;
}): { token: string; expiresAt: number } {
  const now = options?.nowMs ?? Date.now();
  const ttl = options?.ttlMs ?? SUPERVISOR_TOKEN_TTL_MS;
  const expiresAt = now + ttl;
  const payload: SupervisorTokenPayload = {
    role: 'supervisor',
    iat: now,
    exp: expiresAt,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const secret = getOrCreateSessionSecret({
    runtimeDir: options?.runtimeDir,
    envSecret: options?.envSecret,
    envPasscode: options?.envPasscode,
  });
  const sigB64 = crypto
    .createHmac('sha256', secret)
    .update(payloadB64, 'utf8')
    .digest('base64url');
  return {
    token: `v1.${payloadB64}.${sigB64}`,
    expiresAt,
  };
}

export function verifySupervisorSessionToken(
  token: string | undefined | null,
  options?: {
    runtimeDir?: string;
    envSecret?: string;
    envPasscode?: string;
    nowMs?: number;
  }
): { valid: boolean; payload?: SupervisorTokenPayload } {
  if (!token || typeof token !== 'string') return { valid: false };
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    return { valid: false };
  }

  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return { valid: false };

  try {
    const secret = getOrCreateSessionSecret({
      runtimeDir: options?.runtimeDir,
      envSecret: options?.envSecret,
      envPasscode: options?.envPasscode,
    });
    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(payloadB64, 'utf8')
      .digest('base64url');

    const bufActual = Buffer.from(sigB64, 'utf8');
    const bufExpected = Buffer.from(expectedSig, 'utf8');
    if (bufActual.length !== bufExpected.length || !crypto.timingSafeEqual(bufActual, bufExpected)) {
      return { valid: false };
    }

    const decoded = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as Partial<SupervisorTokenPayload>;

    const now = options?.nowMs ?? Date.now();
    if (
      decoded.role !== 'supervisor' ||
      typeof decoded.exp !== 'number' ||
      typeof decoded.iat !== 'number' ||
      decoded.exp <= now
    ) {
      return { valid: false };
    }

    return { valid: true, payload: decoded as SupervisorTokenPayload };
  } catch {
    return { valid: false };
  }
}

export function extractBearerToken(
  headers?: Record<string, string | string[] | undefined>
): string {
  if (!headers) return '';
  const rawAuth = headers.authorization || headers.Authorization;
  const authStr = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  if (typeof authStr === 'string' && authStr.toLowerCase().startsWith('bearer ')) {
    return authStr.slice(7).trim();
  }
  const customHeader = headers['x-supervisor-token'];
  const customStr = Array.isArray(customHeader) ? customHeader[0] : customHeader;
  return typeof customStr === 'string' ? customStr.trim() : '';
}

export function signStudentSessionToken(params: {
  email: string;
  name: string;
  room: string;
  deviceId: string;
  runtimeDir?: string;
  envSecret?: string;
  envPasscode?: string;
  nowMs?: number;
  ttlMs?: number;
}): { token: string; expiresAt: number } {
  const now = params.nowMs ?? Date.now();
  const ttl = params.ttlMs ?? STUDENT_TOKEN_TTL_MS;
  const expiresAt = now + ttl;
  const payload: StudentTokenPayload = {
    role: 'student',
    email: String(params.email || '').trim().toLowerCase().slice(0, 120),
    name: String(params.name || '').trim().slice(0, 60),
    room: String(params.room || '').trim().slice(0, 30),
    deviceId: String(params.deviceId || '').trim().slice(0, 160),
    iat: now,
    exp: expiresAt,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const secret = getOrCreateSessionSecret({
    runtimeDir: params.runtimeDir,
    envSecret: params.envSecret,
    envPasscode: params.envPasscode,
  });
  const sigB64 = crypto
    .createHmac('sha256', secret)
    .update(payloadB64, 'utf8')
    .digest('base64url');
  return {
    token: `v1.${payloadB64}.${sigB64}`,
    expiresAt,
  };
}

export function verifyStudentSessionToken(
  token: string | undefined | null,
  options?: {
    runtimeDir?: string;
    envSecret?: string;
    envPasscode?: string;
    nowMs?: number;
  }
): { valid: boolean; payload?: StudentTokenPayload } {
  if (!token || typeof token !== 'string') return { valid: false };
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    return { valid: false };
  }

  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return { valid: false };

  try {
    const secret = getOrCreateSessionSecret({
      runtimeDir: options?.runtimeDir,
      envSecret: options?.envSecret,
      envPasscode: options?.envPasscode,
    });
    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(payloadB64, 'utf8')
      .digest('base64url');

    const bufActual = Buffer.from(sigB64, 'utf8');
    const bufExpected = Buffer.from(expectedSig, 'utf8');
    if (bufActual.length !== bufExpected.length || !crypto.timingSafeEqual(bufActual, bufExpected)) {
      return { valid: false };
    }

    const decoded = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as Partial<StudentTokenPayload>;

    const now = options?.nowMs ?? Date.now();
    if (
      decoded.role !== 'student' ||
      typeof decoded.email !== 'string' ||
      !decoded.email ||
      typeof decoded.exp !== 'number' ||
      typeof decoded.iat !== 'number' ||
      decoded.exp <= now
    ) {
      return { valid: false };
    }

    return { valid: true, payload: decoded as StudentTokenPayload };
  } catch {
    return { valid: false };
  }
}

export function resolveAuthSession(
  headers?: Record<string, string | string[] | undefined>,
  options?: {
    runtimeDir?: string;
    envSecret?: string;
    envPasscode?: string;
    nowMs?: number;
  }
):
  | { role: 'supervisor'; payload: SupervisorTokenPayload }
  | { role: 'student'; payload: StudentTokenPayload }
  | { role: 'none' } {
  const token = extractBearerToken(headers);
  if (!token) return { role: 'none' };
  const supCheck = verifySupervisorSessionToken(token, options);
  if (supCheck.valid && supCheck.payload) {
    return { role: 'supervisor', payload: supCheck.payload };
  }
  const stuCheck = verifyStudentSessionToken(token, options);
  if (stuCheck.valid && stuCheck.payload) {
    return { role: 'student', payload: stuCheck.payload };
  }
  return { role: 'none' };
}

export function setupInitialSupervisorPasscode(
  rawPasscode: string,
  options?: {
    runtimeDir?: string;
    envPasscode?: string;
    envSecret?: string;
  }
): {
  ok: boolean;
  status: number;
  token?: string;
  expiresAt?: number;
  errorAr?: string;
} {
  const runtimeDir = options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const status = getSupervisorConfigStatus({
    runtimeDir,
    envPasscode: options?.envPasscode,
  });
  if (status.configured) {
    return {
      ok: false,
      status: 409,
      errorAr: 'باسورد المشرف مُعيّن بالفعل على السيرفر — يرجى تسجيل الدخول به.',
    };
  }

  const validation = validateNewSupervisorPasscode(rawPasscode);
  if (!validation.valid) {
    return {
      ok: false,
      status: 400,
      errorAr: validation.errorAr,
    };
  }

  const cred = hashSupervisorPasscode(validation.normalized);
  try {
    writeSecureJson(path.join(runtimeDir, CREDENTIAL_FILENAME), cred);
  } catch {
    return {
      ok: false,
      status: 500,
      errorAr: 'تعذر حفظ باسورد المشرف على الخادم.',
    };
  }

  const session = signSupervisorSessionToken({
    runtimeDir,
    envSecret: options?.envSecret,
    envPasscode: options?.envPasscode,
  });
  return {
    ok: true,
    status: 201,
    token: session.token,
    expiresAt: session.expiresAt,
  };
}

function readAttemptMap(runtimeDir: string): Record<string, IpAttemptRecord> {
  return readJsonSafe<Record<string, IpAttemptRecord>>(path.join(runtimeDir, ATTEMPTS_FILENAME)) || {};
}

function writeAttemptMap(runtimeDir: string, map: Record<string, IpAttemptRecord>): void {
  try {
    writeSecureJson(path.join(runtimeDir, ATTEMPTS_FILENAME), map);
  } catch {
    // ignore
  }
}

export function verifySupervisorPasscodeLogin(
  candidateRaw: string,
  clientIp: string,
  options?: {
    runtimeDir?: string;
    envPasscode?: string;
    envSecret?: string;
    nowMs?: number;
  }
): {
  ok: boolean;
  status: number;
  token?: string;
  expiresAt?: number;
  needsSetup?: boolean;
  errorAr?: string;
} {
  const runtimeDir = options?.runtimeDir || DEFAULT_RUNTIME_DATA_DIR;
  const now = options?.nowMs ?? Date.now();
  const ipKey = `sup_ip:${clientIp || 'unknown'}`;
  const attemptsMap = readAttemptMap(runtimeDir);
  const currentState = attemptsMap[ipKey] || { failedAttempts: 0, lockoutUntilMs: 0 };

  if (currentState.lockoutUntilMs > now) {
    const rem = Math.max(1, Math.ceil((currentState.lockoutUntilMs - now) / 1000));
    return {
      ok: false,
      status: 429,
      errorAr: `تم إيقاف المحاولة مؤقتاً لمدة ${rem} ثانية لتجاوز الحد المسموح من المحاولات الخاطئة.`,
    };
  }

  const status = getSupervisorConfigStatus({
    runtimeDir,
    envPasscode: options?.envPasscode,
  });

  if (!status.configured) {
    return {
      ok: false,
      status: 412,
      needsSetup: true,
      errorAr: 'يرجى ضبط باسورد المشرف (SUPERVISOR_PASSCODE) في إعدادات الأسرار (Secrets).',
    };
  }

  const candidate = normalizePasscodeInput(candidateRaw);
  const envPass = normalizePasscodeInput(
    options?.envPasscode ?? process.env.SUPERVISOR_PASSCODE ?? ''
  );

  let matched = false;
  if (envPass.length > 0) {
    matched = candidate.length > 0 && timingSafeSha256Compare(candidate, envPass);
  } else {
    const storedCred = loadStoredSupervisorCredential(runtimeDir);
    matched = verifyPasscodeAgainstRecord(candidate, storedCred);
  }

  if (!matched) {
    const rate = evaluateAttemptRateLimit(
      currentState.failedAttempts,
      currentState.lockoutUntilMs,
      now,
      5,
      60
    );
    attemptsMap[ipKey] = {
      failedAttempts: rate.nextFailedAttempts,
      lockoutUntilMs: rate.nextLockedUntilMs,
    };
    writeAttemptMap(runtimeDir, attemptsMap);
    return {
      ok: false,
      status: rate.isLocked ? 429 : 401,
      errorAr: rate.isLocked
        ? rate.errorAr
        : `باسورد المشرف غير صحيح — ${rate.errorAr || 'يرجى المحاولة مرة أخرى.'}`,
    };
  }

  if (attemptsMap[ipKey]) {
    delete attemptsMap[ipKey];
    writeAttemptMap(runtimeDir, attemptsMap);
  }

  const session = signSupervisorSessionToken({
    runtimeDir,
    envSecret: options?.envSecret,
    envPasscode: options?.envPasscode,
    nowMs: now,
  });

  return {
    ok: true,
    status: 200,
    token: session.token,
    expiresAt: session.expiresAt,
  };
}
