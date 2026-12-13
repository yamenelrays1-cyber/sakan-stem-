# Security Summary

**Reviewed Files**: 22
**Issues Resolved**: 6

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Hardcoded Admin Passcode in Client Bundle | `src/App.tsx`, `src/utils/orderAggregator.ts`, `src/lib/firebase.ts`, `public/standalone.html` | App state & utils | A 4-digit supervisor passcode (`0902`) was embedded in client-side source code and verified locally in the browser, allowing anyone inspecting page source to unlock supervisor views and mutate all dorm orders. | High | Fixed | Removed all client-side passcode constants and verification; added server-side salted `scrypt` hashing, timing-safe checks, 5-attempt IP lockout, first-run passcode setup (`POST /api/supervisor/setup`), and HMAC-SHA256 Bearer session tokens stored only in memory. |
| Public Unauthenticated MQTT Sync | `src/lib/mqttSync.ts`, `src/App.tsx`, `index.html`, `public/standalone.html` | Live sync layer | Dorm orders, student names, room numbers, amounts, and lock toggles were broadcast over an unauthenticated public broker (`broker.emqx.io`) and loaded from an external CDN script (`unpkg.com/mqtt`). | High | Fixed | Deleted `src/lib/mqttSync.ts` and removed all external broker connections and CDN scripts; migrated all sync to same-origin REST (`/api/orders`), Server-Sent Events (`/api/orders/stream`), 5-second polling fallback, and optional opt-in Firebase sign-in. |
| Unauthenticated Supervisor API & Cross-Student Exposure | `src/server/ordersHandler.ts`, `server.ts`, `api/orders/index.ts`, `api/orders/[action].ts` | Orders API handlers | Supervisor endpoints lacked server-side Bearer token verification and student fetches included full-session summary fields from other students. | High | Fixed | Enforced `isSupervisorRequest` Bearer verification (`401` on unauthorized access) on `GET /api/orders?mode=master` and all supervisor mutations (`lock`, `session-status`, `delivery`, `syrian-menu`, `clear`, settlement, delivery toggles); strictly omitted `allSessionItems` and foreign students' rows on student `GET`. |
| Missing HTTP Security Headers & Restrictive CSP | `src/server/securityHeaders.ts`, `server.ts`, `vercel.json`, `api/*` | HTTP middleware & headers | Responses lacked a Content Security Policy, `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy`. | Medium | Fixed | Added unified security headers via `applySecurityHeaders` across Express and Vercel handlers plus `vercel.json` headers configuration, permitting only self, EmailJS, Google Fonts, and explicitly opted-in Firebase endpoints. |
| Eager Anonymous Firebase Auto-Sign-In | `src/App.tsx`, `src/lib/firebase.ts` | Client initialization | The app eagerly imported and ran `testConnection()` and `signInAnonymously()` on startup, causing failing background auth requests when anonymous sign-in was disabled and slowing initial load. | Medium | Fixed | Switched Firebase integration to on-demand dynamic `import('./lib/firebase')` invoked only when a supervisor explicitly opts into Google sign-in cloud sync. |
| Broken 5 KB Dummy APK Download Route | `server.ts`, `public/stem-arish-orders.apk`, `src/components/PWAInstallModal.tsx` | Download & install UI | Links pointed to `/api/download-apk` and a 5 KB placeholder `.apk` file returning 404 on Vercel. | Low | Fixed | Deleted the placeholder APK asset and `/api/download-apk` endpoint, replacing the modal with native browser PWA install triggers and Chrome/Safari home-screen instructions. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Passcode Storage & Comparison | `src/server/supervisorAuth.ts` | Supervisor credentials use random 16-byte salts with `crypto.scryptSync` and constant-time `crypto.timingSafeEqual` comparisons (`timingSafeSha256Compare` for env overrides). |
| Rate Limiting & Setup Flow | `src/server/supervisorAuth.ts` | Repeated failed supervisor logins trigger a 60-second IP lockout (`429`) after 5 failures; unconfigured deployments enter a one-time setup flow requiring `>= 6` characters instead of hardcoding a fallback secret. |
| Student Ownership Enforcement | `src/server/ordersHandler.ts` | Student `PATCH`, `DELETE`, and payment updates verify matching `deviceId` (or profile ownership) and reject changes (`403`) once the supervisor advances the session out of `open`. |
| Build & Env Configuration | `.env.example`, `vercel.json` | Secret configuration (`SUPERVISOR_PASSCODE`, `SESSION_SECRET`, `OWNER_MASTER_OTP`) is kept exclusively on the server side (`process.env`); `/api/*` routes are excluded from SPA HTML rewrites in `vercel.json`. |

## PoC Verification

### 1. Client-Side Supervisor Bypass Elimination (`0902` Removal & Bearer Token Enforcement)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Hardcoded Client Passcode & Missing Server-Side Authorization |
| Impact | High |
| Affected File | `src/server/supervisorAuth.ts:385-484`, `src/server/ordersHandler.ts:109-120,486-488` |
| Test Scenario | Attempt `GET /api/orders?mode=master` and `POST /api/orders/session-status` without a valid HMAC Bearer token, attempt setup with short `0902`, and brute-force 5 wrong passcodes. |

#### How It Was Fixed
Removed the `0902` constant from all frontend files and implemented salted `scrypt` verification plus signed `v1.<payload>.<sig>` HMAC-SHA256 Bearer tokens in `src/server/supervisorAuth.ts`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Client requests `GET /api/orders?mode=master` or `POST /api/orders/session-status` without `Authorization: Bearer <token>` (or with a forged token). | Reaches `handleGetOrdersRequest` / `handleOrderActionRequest` in `src/server/ordersHandler.ts`. |
| 2 | `isSupervisorRequest` (`ordersHandler.ts:61-72`) extracts the token and calls `verifySupervisorSessionToken` (`supervisorAuth.ts:246-298`). | Missing/invalid HMAC signature or expired `exp` returns `{ valid: false }`. |
| 3 | Handler immediately executes `unauthorizedSupervisorResult()` (`ordersHandler.ts:74-82`). | Returns HTTP `401` with zero order records leaked and zero state mutated. |
| 4 | Calling `setupInitialSupervisorPasscode('0902')` hits `validateNewSupervisorPasscode` (`supervisorAuth.ts:80-86`). | Returns HTTP `400` rejecting passcodes shorter than 6 characters. |

#### Conclusion
**Fix Verified** - Neither inspecting the frontend bundle nor calling supervisor endpoints without a server-signed HMAC Bearer token can unlock the supervisor dashboard or alter session state.

---

### 2. Student Mode Cross-User Data Isolation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-User Data Exposure & Unauthorized Order Modification |
| Impact | High |
| Affected File | `src/server/ordersHandler.ts:122-138,289-298,421-430` |
| Test Scenario | Request `GET /api/orders?mode=student&deviceId=dev_student_a` while `dev_student_b` has an active order, then attempt `PATCH /api/orders/ord_a1` using `dev_student_b`. |

#### How It Was Fixed
Scoped `GET /api/orders?mode=student` strictly to `order.deviceId === deviceId` without `allSessionItems`, eliminated all public MQTT subscriptions/publishes (`broker.emqx.io`), and enforced ownership checks on `PATCH`/`DELETE`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `GET /api/orders?mode=student&deviceId=dev_student_a` enters `handleGetOrdersRequest` (`ordersHandler.ts:122-138`). | Filters `state.orders` strictly by `order.deviceId === 'dev_student_a'` and omits `allSessionItems`. |
| 2 | Response returns only `dev_student_a`'s orders plus public session toggles (`sessionStatus`, `isDeliveryEnabled`, `isSyrianMenuEnabled`). | Foreign students' names, rooms, and items never enter the HTTP response or network wire. |
| 3 | Intruder sends `PATCH /api/orders/ord_a1` with `deviceId: 'dev_student_b'` to `handlePatchOrderRequest` (`ordersHandler.ts:289-298`). | `canUserModifyOrder` fails ownership match and returns HTTP `403`. |

#### Conclusion
**Fix Verified** - Student traffic stays isolated over authenticated same-origin HTTPS requests with zero public MQTT exposure and strict ownership enforcement.
