import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { handleSendOtpRequest, handleVerifyOtpRequest } from './otpService.ts';
import { verifyStudentSessionToken } from './supervisorAuth.ts';

test('OTP challenges and attempt limits sync across two isolated serverless instances via Upstash KV', async (t) => {
  const instanceADir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-otp-inst-a-'));
  const instanceBDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-otp-inst-b-'));

  const kvMemory = new Map<string, string>();
  const originalFetch = globalThis.fetch;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevToken = process.env.KV_REST_API_TOKEN;
  const kvBaseUrl = 'https://kv.test.upstash.local';
  const kvToken = 'test_kv_token_value';

  process.env.KV_REST_API_URL = kvBaseUrl;
  process.env.KV_REST_API_TOKEN = kvToken;

  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!urlStr.startsWith(kvBaseUrl)) {
      throw new Error(`Unexpected external fetch in OTP KV test: ${urlStr}`);
    }

    const authHeader =
      init?.headers instanceof Headers
        ? init.headers.get('authorization')
        : (init?.headers as Record<string, string> | undefined)?.Authorization;
    assert.equal(authHeader, `Bearer ${kvToken}`);

    if (init?.method === 'GET' && urlStr.startsWith(`${kvBaseUrl}/get/`)) {
      const key = decodeURIComponent(urlStr.slice(`${kvBaseUrl}/get/`.length));
      return new Response(JSON.stringify({ result: kvMemory.get(key) ?? null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (init?.method === 'POST' && urlStr === kvBaseUrl) {
      const cmd = JSON.parse(String(init.body || '[]')) as string[];
      if (cmd[0] === 'SET' && typeof cmd[1] === 'string' && typeof cmd[2] === 'string') {
        kvMemory.set(cmd[1], cmd[2]);
        return new Response(JSON.stringify({ result: 'OK' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    return new Response(JSON.stringify({ error: 'unsupported' }), { status: 400 });
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
    if (prevUrl === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = prevUrl;
    if (prevToken === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = prevToken;
    fs.rmSync(instanceADir, { recursive: true, force: true });
    fs.rmSync(instanceBDir, { recursive: true, force: true });
  });

  const envSecret = 'otp_kv_cross_instance_secret_at_least_32_chars';
  const envPasscode = 'DormMaster#2026';
  const email = 'student.kv@example.com';

  // 1. Instance A generates and sends OTP (saved hashed into Upstash KV)
  let generatedCode = '';
  const sendA = await handleSendOtpRequest({
    body: { email, name: 'عمر حسن', room: '404' },
    runtimeDir: instanceADir,
    skipEmailDispatch: true,
    onGeneratedForTest: (c) => {
      generatedCode = c;
    },
  });
  assert.equal(sendA.status, 200);
  assert.match(generatedCode, /^\d{6}$/);

  // KV must store only the SHA-256 hash — never the plaintext code
  const rawKvOtp = kvMemory.get('sakan:shared:otp-store:v1') || '';
  assert.ok(rawKvOtp.includes(email));
  assert.equal(rawKvOtp.includes(generatedCode), false);
  assert.equal(rawKvOtp.includes('"codeHash"'), true);

  // 2. Resend cooldown is enforced on Instance B (which has NO local otp-store.json)
  const resendB = await handleSendOtpRequest({
    body: { email, name: 'عمر حسن', room: '404' },
    runtimeDir: instanceBDir,
    skipEmailDispatch: true,
  });
  assert.equal(resendB.status, 429);

  // 3. Wrong code on Instance B fails and writes attempt counter to KV
  const wrongB = await handleVerifyOtpRequest({
    body: { email, code: generatedCode === '000000' ? '111111' : '000000', deviceId: 'dev_kv_1' },
    runtimeDir: instanceBDir,
    envSecret,
    envPasscode,
  });
  assert.equal(wrongB.status, 400);
  const rawKvAttempts = kvMemory.get('sakan:shared:otp-attempts:v1') || '';
  assert.ok(rawKvAttempts.includes('"failedAttempts":1'));

  // 4. Correct code written on Instance A is verified cleanly on Instance B!
  const verifyB = await handleVerifyOtpRequest({
    body: { email, code: generatedCode, deviceId: 'dev_kv_1' },
    runtimeDir: instanceBDir,
    envSecret,
    envPasscode,
  });
  assert.equal(verifyB.status, 200);
  assert.equal(verifyB.body.verified, true);
  assert.equal(typeof verifyB.body.token, 'string');

  const tokenCheck = verifyStudentSessionToken(String(verifyB.body.token), {
    runtimeDir: instanceADir,
    envSecret,
    envPasscode,
  });
  assert.equal(tokenCheck.valid, true);
  assert.equal(tokenCheck.payload?.email, email);
  assert.equal(tokenCheck.payload?.deviceId, 'dev_kv_1');

  // 5. Consumed OTP is deleted from KV, so even Instance A (with stale local file) cannot replay it
  const replayA = await handleVerifyOtpRequest({
    body: { email, code: generatedCode, deviceId: 'dev_kv_1' },
    runtimeDir: instanceADir,
    envSecret,
    envPasscode,
  });
  assert.equal(replayA.status, 400);
  assert.equal(kvMemory.get('sakan:shared:otp-store:v1'), '{}');
  assert.equal(kvMemory.get('sakan:shared:otp-attempts:v1'), '{}');
});
