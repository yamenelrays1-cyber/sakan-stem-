import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import webpush from 'web-push';
import type { SessionStatus } from './src/types/orders.ts';
import {
  sanitizeTextInput,
  validateEmailInput,
  OTP_EXPIRY_MS,
  OTP_RESEND_COOLDOWN_SECONDS,
  evaluateAttemptRateLimit,
} from './src/utils/emailOtpService.ts';
import {
  normalizeSixDigitOtp,
  verifyMasterOtpAgainstEnvOrRecord,
  type StoredMasterOtpRecord,
} from './src/server/masterOtpAuth.ts';
import { applySecurityHeaders } from './src/server/securityHeaders.ts';
import {
  DEFAULT_RUNTIME_DATA_DIR,
  getSupervisorConfigStatus,
  setupInitialSupervisorPasscode,
  verifySupervisorPasscodeLogin,
} from './src/server/supervisorAuth.ts';
import {
  loadFullAppState,
  loadOtpAttemptMap,
  loadOtpStoreMap,
  loadPushSubscriptions,
  saveOtpAttemptMap,
  saveOtpStoreMap,
  type PersistedAppState,
} from './src/server/ordersStore.ts';
import {
  broadcastWebPushStatusNotification,
  ensureVapidConfigured,
  mergeIncomingSubscriptionsList,
} from './src/server/pushService.ts';
import {
  extractClientIp,
  handleCreateOrderRequest,
  handleDeleteOrderRequest,
  handleGetOrdersRequest,
  handleOrderActionRequest,
  handlePatchOrderRequest,
  type OrderBroadcastEventType,
} from './src/server/ordersHandler.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OWNER_MASTER_OTP_FILE = path.join(DEFAULT_RUNTIME_DATA_DIR, 'owner-master-otp.json');

function loadPersistedMasterOtpRecord(): StoredMasterOtpRecord | null {
  try {
    if (fs.existsSync(OWNER_MASTER_OTP_FILE)) {
      const raw = fs.readFileSync(OWNER_MASTER_OTP_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredMasterOtpRecord>;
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
    }
  } catch {
    // ignore
  }
  return null;
}

const sseClients = new Set<express.Response>();

function broadcastOrdersUpdate(eventType: OrderBroadcastEventType, state: PersistedAppState) {
  const payload = `data: ${JSON.stringify({
    type: eventType,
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
    timestamp: Date.now(),
  })}\n\n`;

  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

const handlerOptions = {
  runtimeDir: DEFAULT_RUNTIME_DATA_DIR,
  onBroadcast: broadcastOrdersUpdate,
  onBroadcastPush: (locked: boolean, excludeEndpoint?: string, customStatus?: SessionStatus) => {
    void broadcastWebPushStatusNotification(locked, excludeEndpoint, customStatus).catch(() => {});
  },
};

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.use((req, res, next) => {
    applySecurityHeaders((name, value) => res.setHeader(name, value));
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
    next();
  });

  // Supervisor auth endpoints (scrypt + HMAC-SHA256 Bearer token)
  app.get('/api/supervisor/status', (_req, res) => {
    const status = getSupervisorConfigStatus();
    res.json({ ok: true, ...status });
  });

  app.post('/api/supervisor/setup', (req, res) => {
    const result = setupInitialSupervisorPasscode(String(req.body?.passcode || ''));
    res.status(result.status).json({
      ok: result.ok,
      token: result.token,
      expiresAt: result.expiresAt,
      error: result.errorAr,
    });
  });

  app.post('/api/supervisor/login', (req, res) => {
    const clientIp = extractClientIp(req.headers, req.ip);
    const result = verifySupervisorPasscodeLogin(String(req.body?.passcode || ''), clientIp);
    res.status(result.status).json({
      ok: result.ok,
      token: result.token,
      expiresAt: result.expiresAt,
      needsSetup: result.needsSetup,
      error: result.errorAr,
    });
  });

  app.post('/api/supervisor/logout', (_req, res) => {
    res.json({ ok: true });
  });

  // Real-time Server-Sent Events stream
  app.get('/api/orders/stream', (req, res) => {
    const state = loadFullAppState();
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(
      `data: ${JSON.stringify({
        type: 'connected',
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
      })}\n\n`
    );
    sseClients.add(res);

    req.on('close', () => {
      sseClients.delete(res);
    });
  });

  // GET /api/orders
  app.get('/api/orders', (req, res) => {
    const result = handleGetOrdersRequest({
      query: req.query as Record<string, string | string[] | undefined>,
      headers: req.headers,
      options: handlerOptions,
    });
    res.status(result.status).json(result.body);
  });

  // POST /api/orders
  app.post('/api/orders', (req, res) => {
    const result = handleCreateOrderRequest({
      body: (req.body || {}) as Record<string, unknown>,
      headers: req.headers,
      options: handlerOptions,
    });
    res.status(result.status).json(result.body);
  });

  // PATCH /api/orders/:id
  app.patch('/api/orders/:id', (req, res) => {
    const result = handlePatchOrderRequest({
      id: String(req.params.id || ''),
      body: (req.body || {}) as Record<string, unknown>,
      headers: req.headers,
      options: handlerOptions,
    });
    res.status(result.status).json(result.body);
  });

  // DELETE /api/orders/:id
  app.delete('/api/orders/:id', (req, res) => {
    const result = handleDeleteOrderRequest({
      id: String(req.params.id || ''),
      query: req.query as Record<string, string | string[] | undefined>,
      body: (req.body || {}) as Record<string, unknown>,
      headers: req.headers,
      options: handlerOptions,
    });
    res.status(result.status).json(result.body);
  });

  // POST /api/orders/:action (student-payment + authenticated supervisor actions)
  app.post('/api/orders/:action', (req, res) => {
    const body = { ...(req.body || {}) } as Record<string, unknown>;
    if (Array.isArray(body.subscriptions)) {
      mergeIncomingSubscriptionsList(body.subscriptions);
    }
    const result = handleOrderActionRequest({
      action: String(req.params.action || ''),
      body,
      headers: req.headers,
      options: handlerOptions,
    });
    if (result.status === 200 && (req.params.action === 'lock' || req.params.action === 'session-status')) {
      const totalSubs = loadPushSubscriptions().length;
      res.status(200).json({ ...result.body, notifiedCount: totalSubs });
      return;
    }
    res.status(result.status).json(result.body);
  });

  // POST /api/auth/send-otp
  app.post('/api/auth/send-otp', async (req, res) => {
    try {
      const emailCheck = validateEmailInput(String(req.body?.email || ''));
      if (!emailCheck.valid) {
        res.status(400).json({ ok: false, error: emailCheck.errorAr || 'يرجى إدخال بريد إلكتروني صحيح' });
        return;
      }
      const email = emailCheck.sanitized;
      const name = sanitizeTextInput(String(req.body?.name || ''), 60);
      const room = sanitizeTextInput(String(req.body?.room || ''), 30);
      const sub = req.body?.subscription as webpush.PushSubscription | undefined;
      const sendViaServerProxy = Boolean(req.body?.sendViaServerProxy);

      const otpStore = loadOtpStoreMap();
      const existing = otpStore[email];
      const now = Date.now();
      if (existing && now - existing.lastSentAt < OTP_RESEND_COOLDOWN_SECONDS * 1000) {
        const remainingSec = Math.ceil((OTP_RESEND_COOLDOWN_SECONDS * 1000 - (now - existing.lastSentAt)) / 1000);
        res.status(429).json({
          ok: false,
          error: `يرجى الانتظار ${remainingSec} ثانية قبل طلب إرسال كود جديد.`,
          cooldownRemainingSeconds: remainingSec,
        });
        return;
      }

      const requestedCode = String(req.body?.code || '').trim();
      const code = /^\d{6}$/.test(requestedCode)
        ? requestedCode
        : Math.floor(100000 + Math.random() * 900000).toString();
      const requestedExpiresAt = Number(req.body?.expiresAt);
      const expiresAt =
        Number.isFinite(requestedExpiresAt) && requestedExpiresAt > now
          ? requestedExpiresAt
          : now + OTP_EXPIRY_MS;
      const time =
        String(req.body?.time || '').trim() ||
        new Date(expiresAt).toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
        });

      if (sendViaServerProxy) {
        const serviceId =
          (process.env.VITE_EMAILJS_SERVICE_ID || process.env.EMAILJS_SERVICE_ID || '').trim() ||
          'service_740ewfp';
        const templateId =
          (process.env.VITE_EMAILJS_TEMPLATE_ID || process.env.EMAILJS_TEMPLATE_ID || '').trim() ||
          'template_dzloey5';
        const publicKey =
          (process.env.VITE_EMAILJS_PUBLIC_KEY || process.env.EMAILJS_PUBLIC_KEY || '').trim() ||
          '_SN178QkGFdMU8a4u';

        const effectiveOrigin =
          (typeof req.headers.origin === 'string' && req.headers.origin) ||
          (req.headers.host ? `https://${req.headers.host}` : 'https://localhost');

        const emailJsResp = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: effectiveOrigin,
            Referer: `${effectiveOrigin}/`,
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          },
          body: JSON.stringify({
            lib_version: '5.0.3',
            user_id: publicKey,
            service_id: serviceId,
            template_id: templateId,
            template_params: {
              email,
              passcode: code,
              time,
            },
          }),
        });

        const respText = await emailJsResp.text().catch(() => '');
        if (!emailJsResp.ok) {
          res.status(emailJsResp.status >= 400 ? emailJsResp.status : 502).json({
            ok: false,
            emailSent: false,
            status: emailJsResp.status,
            error: respText || 'تعذر إرسال رمز التحقق عبر EmailJS.',
          });
          return;
        }
      }

      otpStore[email] = {
        code,
        email,
        name,
        room,
        expiresAt,
        lastSentAt: now,
      };
      saveOtpStoreMap(otpStore);

      if (sub && sub.endpoint) {
        ensureVapidConfigured();
        mergeIncomingSubscriptionsList([sub]);
        const pushPayload = JSON.stringify({
          locked: false,
          title: `📩 رسالة تأكيد البريد (${email})`,
          body: `رمز التحقق (OTP) للدخول إلى طلبات السكن هو: ${code}`,
          timestamp: Date.now(),
        });
        webpush.sendNotification(sub, pushPayload, { urgency: 'high', TTL: 300 }).catch(() => {});
      }

      res.json({
        ok: true,
        emailSent: true,
        provider: sendViaServerProxy ? 'emailjs-proxy' : 'emailjs',
        email,
        expiresAt,
        cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
        subject: 'رمز التحقق من البريد — طلبات السكن STEM EL ARISH',
      });
    } catch {
      res.status(500).json({ ok: false, emailSent: false, error: 'حدث خطأ أثناء إرسال رمز التحقق.' });
    }
  });

  // POST /api/auth/verify-otp
  app.post('/api/auth/verify-otp', (req, res) => {
    const email = sanitizeTextInput(String(req.body?.email || ''), 120).toLowerCase();
    const code = sanitizeTextInput(String(req.body?.code || ''), 10);

    if (!email || !code) {
      res.status(400).json({ ok: false, error: 'بيانات التحقق غير مكتملة' });
      return;
    }

    const now = Date.now();
    const attemptMap = loadOtpAttemptMap();
    const attemptState = attemptMap[email] || { failedAttempts: 0, lockoutUntilMs: 0 };
    if (attemptState.lockoutUntilMs > now) {
      const remainingSec = Math.ceil((attemptState.lockoutUntilMs - now) / 1000);
      res.status(429).json({
        ok: false,
        error: `تم إيقاف المحاولة مؤقتاً بعد عدة محاولات خاطئة. يرجى الانتظار ${remainingSec} ثانية.`,
      });
      return;
    }

    const otpStore = loadOtpStoreMap();
    const record = otpStore[email];
    if (!record) {
      res.status(400).json({ ok: false, error: 'لم يتم العثور على كود نشط — اضغط إعادة إرسال الكود' });
      return;
    }

    if (now > record.expiresAt) {
      delete otpStore[email];
      saveOtpStoreMap(otpStore);
      res.status(400).json({ ok: false, error: 'انتهت صلاحية كود التحقق (15 دقيقة) — اضغط إعادة إرسال الكود' });
      return;
    }

    if (record.code !== code) {
      const nextRate = evaluateAttemptRateLimit(
        attemptState.failedAttempts,
        attemptState.lockoutUntilMs,
        now
      );
      attemptMap[email] = {
        failedAttempts: nextRate.nextFailedAttempts,
        lockoutUntilMs: nextRate.nextLockedUntilMs,
      };
      saveOtpAttemptMap(attemptMap);
      res.status(nextRate.isLocked ? 429 : 400).json({
        ok: false,
        error: nextRate.errorAr || 'رمز التحقق غير صحيح',
      });
      return;
    }

    delete otpStore[email];
    delete attemptMap[email];
    saveOtpStoreMap(otpStore);
    saveOtpAttemptMap(attemptMap);
    res.json({
      ok: true,
      verified: true,
      email: record.email,
      name: record.name,
      room: record.room,
    });
  });

  // POST /api/auth/verify-master-otp
  app.post('/api/auth/verify-master-otp', (req, res) => {
    const rawCode = normalizeSixDigitOtp(String(req.body?.code || ''));
    const rawEmail = sanitizeTextInput(String(req.body?.email || ''), 120).toLowerCase();
    const clientIp = extractClientIp(req.headers, req.ip);

    const ipKey = `master_otp_ip:${clientIp}`;
    const now = Date.now();
    const attemptMap = loadOtpAttemptMap();
    const ipState = attemptMap[ipKey] || { failedAttempts: 0, lockoutUntilMs: 0 };

    if (ipState.lockoutUntilMs > now) {
      const remainingSec = Math.max(1, Math.ceil((ipState.lockoutUntilMs - now) / 1000));
      res.status(429).json({
        ok: false,
        verified: false,
        error: `تم إيقاف المحاولة مؤقتاً لمدة ${remainingSec} ثانية لتجاوز الحد المسموح من المحاولات الخاطئة.`,
      });
      return;
    }

    const storedRecord = loadPersistedMasterOtpRecord();
    const isMatched = verifyMasterOtpAgainstEnvOrRecord(
      rawCode,
      process.env.OWNER_MASTER_OTP || '',
      storedRecord
    );

    if (!isMatched) {
      const nextRate = evaluateAttemptRateLimit(
        ipState.failedAttempts,
        ipState.lockoutUntilMs,
        now,
        10
      );
      attemptMap[ipKey] = {
        failedAttempts: nextRate.nextFailedAttempts,
        lockoutUntilMs: nextRate.nextLockedUntilMs,
      };
      saveOtpAttemptMap(attemptMap);
      res.status(nextRate.isLocked ? 429 : 400).json({
        ok: false,
        verified: false,
        error: nextRate.isLocked
          ? nextRate.errorAr
          : 'رمز التحقق غير صحيح — يرجى إدخال الكود المكون من 6 أرقام المرسل لبريدك',
      });
      return;
    }

    delete attemptMap[ipKey];
    const otpStore = loadOtpStoreMap();
    if (rawEmail) {
      delete otpStore[rawEmail];
      delete attemptMap[rawEmail];
      saveOtpStoreMap(otpStore);
    }
    saveOtpAttemptMap(attemptMap);
    res.json({
      ok: true,
      verified: true,
    });
  });

  // Web Push endpoints
  app.get('/api/push/vapid-public-key', (_req, res) => {
    const keys = ensureVapidConfigured();
    res.json({ publicKey: keys.publicKey });
  });

  app.post('/api/push/subscribe', (req, res) => {
    const sub = req.body?.subscription as webpush.PushSubscription | undefined;
    const subs = Array.isArray(req.body?.subscriptions) ? req.body.subscriptions : [];
    const listToMerge = sub ? [sub, ...subs] : subs;
    if (listToMerge.length === 0) {
      res.status(400).json({ error: 'Invalid subscription' });
      return;
    }
    const merged = mergeIncomingSubscriptionsList(listToMerge);
    res.json({ ok: true, totalSubscriptions: merged.length });
  });

  app.post('/api/push/test-background', (req, res) => {
    ensureVapidConfigured();
    const sub = req.body?.subscription as webpush.PushSubscription | undefined;
    const subs = Array.isArray(req.body?.subscriptions) ? req.body.subscriptions : [];
    const delayMs = Math.max(1000, Math.min(15000, Number(req.body?.delayMs) || 4000));
    const locked = Boolean(req.body?.locked);

    mergeIncomingSubscriptionsList(sub ? [sub, ...subs] : subs);

    setTimeout(() => {
      const payload = JSON.stringify({
        locked,
        title: locked
          ? '🔒 تنبيه من المشرف: تم قفل الطلبات'
          : '🔓 تنبيه من المشرف: تم فتح الطلبات الآن',
        body: locked
          ? 'المشرف قفل استقبال الطلبات الحالية.'
          : 'المشرف فتح الطلبات دلوقتي — تقدر تسجل طلبك فوراً!',
        timestamp: Date.now(),
      });

      const targets = sub && sub.endpoint ? [sub] : loadPushSubscriptions();
      for (const targetSub of targets) {
        webpush
          .sendNotification(targetSub, payload, { urgency: 'high', TTL: 86400 })
          .catch(() => {});
      }
    }, delayMs);

    res.json({ ok: true, scheduledInMs: delayMs });
  });

  const distPath = path.join(__dirname, 'dist');
  const distIndexHtml = path.join(distPath, 'index.html');
  const isProd =
    (process.env.NODE_ENV === 'production' || process.env.npm_lifecycle_event === 'start') &&
    fs.existsSync(distIndexHtml);

  app.use((req, res, next) => {
    if (
      req.path.endsWith('manifest.webmanifest') ||
      req.path.endsWith('sw.js') ||
      req.path.endsWith('push-sw.js') ||
      req.path.endsWith('registerSW.js') ||
      req.path.endsWith('.png') ||
      req.path.endsWith('.svg')
    ) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
    next();
  });

  if (!isProd) {
    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: 'spa',
      })
    );
    vitePromise.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
    });
    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith('manifest.webmanifest') ||
            filePath.endsWith('sw.js') ||
            filePath.endsWith('push-sw.js') ||
            filePath.endsWith('registerSW.js') ||
            filePath.endsWith('index.html') ||
            filePath.endsWith('.png') ||
            filePath.endsWith('.svg')
          ) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(distIndexHtml);
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
