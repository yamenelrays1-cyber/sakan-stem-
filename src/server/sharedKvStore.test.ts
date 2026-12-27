import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { handleSendOtpRequest, handleVerifyOtpRequest } from './otpService.ts';
import {
  disconnectSharedRedisClient,
  getSharedKvClient,
  getSharedRedisUrl,
} from './sharedKvStore.ts';

function encodeBulkString(val: string | null): string {
  if (val === null) return '$-1\r\n';
  const buf = Buffer.from(val, 'utf8');
  return `$${buf.length}\r\n${val}\r\n`;
}

function parseRespCommands(buffer: Buffer): { commands: string[][]; remainder: Buffer } {
  const commands: string[][] = [];
  let cursor = 0;

  while (cursor < buffer.length) {
    if (buffer[cursor] !== 0x2a) break; // '*'
    const headerEnd = buffer.indexOf('\r\n', cursor);
    if (headerEnd === -1) break;
    const argCount = Number.parseInt(buffer.subarray(cursor + 1, headerEnd).toString('utf8'), 10);
    if (!Number.isFinite(argCount) || argCount < 0) break;

    let pos = headerEnd + 2;
    const args: string[] = [];
    let complete = true;
    for (let i = 0; i < argCount; i++) {
      if (pos >= buffer.length || buffer[pos] !== 0x24) { // '$'
        complete = false;
        break;
      }
      const lenEnd = buffer.indexOf('\r\n', pos);
      if (lenEnd === -1) {
        complete = false;
        break;
      }
      const byteLen = Number.parseInt(buffer.subarray(pos + 1, lenEnd).toString('utf8'), 10);
      const valStart = lenEnd + 2;
      const valEnd = valStart + byteLen;
      if (!Number.isFinite(byteLen) || buffer.length < valEnd + 2) {
        complete = false;
        break;
      }
      args.push(buffer.subarray(valStart, valEnd).toString('utf8'));
      pos = valEnd + 2;
    }

    if (!complete) break;
    commands.push(args);
    cursor = pos;
  }

  return { commands, remainder: buffer.subarray(cursor) };
}

function startMockRespServer() {
  const store = new Map<string, string>();
  let connectionCount = 0;

  const server = net.createServer((socket) => {
    connectionCount += 1;
    let pending: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      const parsed = parseRespCommands(pending);
      pending = parsed.remainder;

      for (const args of parsed.commands) {
        const cmd = (args[0] || '').toUpperCase();
        if (cmd === 'PING') {
          socket.write('+PONG\r\n');
        } else if (cmd === 'CLIENT' || cmd === 'SELECT' || cmd === 'AUTH') {
          socket.write('+OK\r\n');
        } else if (cmd === 'GET') {
          const val = store.get(args[1] ?? '') ?? null;
          socket.write(encodeBulkString(val));
        } else if (cmd === 'SET') {
          store.set(args[1] ?? '', args[2] ?? '');
          socket.write('+OK\r\n');
        } else if (cmd === 'DEL') {
          let removed = 0;
          for (const key of args.slice(1)) {
            if (store.delete(key)) removed += 1;
          }
          socket.write(`:${removed}\r\n`);
        } else if (cmd === 'QUIT') {
          socket.write('+OK\r\n');
          socket.end();
        } else {
          socket.write('+OK\r\n');
        }
      }
    });
  });

  return new Promise<{
    url: string;
    store: Map<string, string>;
    getConnectionCount: () => number;
    close: () => Promise<void>;
  }>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind mock RESP server'));
        return;
      }
      resolve({
        url: `redis://127.0.0.1:${addr.port}`,
        store,
        getConnectionCount: () => connectionCount,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

test('sharedKvStore falls back to singleton ioredis client when REDIS_URL is set', async (t) => {
  const prevEnv = {
    KV_REST_API_URL: process.env.KV_REST_API_URL,
    KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN,
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
    REDIS_REST_URL: process.env.REDIS_REST_URL,
    REDIS_REST_TOKEN: process.env.REDIS_REST_TOKEN,
    REDIS_URL: process.env.REDIS_URL,
  };

  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.REDIS_REST_URL;
  delete process.env.REDIS_REST_TOKEN;

  const mockRedis = await startMockRespServer();
  const instanceADir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-redis-a-'));
  const instanceBDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-redis-b-'));

  t.after(async () => {
    await disconnectSharedRedisClient();
    await mockRedis.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(instanceADir, { recursive: true, force: true });
    fs.rmSync(instanceBDir, { recursive: true, force: true });
  });

  // Invalid REDIS_URL schemes are rejected cleanly
  process.env.REDIS_URL = 'http://not-redis.local:6379';
  assert.equal(getSharedRedisUrl(), null);
  assert.equal(getSharedKvClient(), null);

  // Valid REDIS_URL uses singleton ioredis client for get / set / del
  process.env.REDIS_URL = mockRedis.url;
  const client1 = getSharedKvClient();
  const client2 = getSharedKvClient();
  assert.ok(client1);
  assert.ok(client2);

  assert.equal(await client1.set('sakan:test:key', 'hello-redis'), true);
  assert.equal(await client2.get('sakan:test:key'), 'hello-redis');
  assert.equal(await client1.del('sakan:test:key'), true);
  assert.equal(await client2.get('sakan:test:key'), null);

  // Multiple client calls and operations reuse the exact same single TCP connection
  assert.equal(mockRedis.getConnectionCount(), 1);

  // OTP generated on Instance A verifies cleanly on Instance B through REDIS_URL
  const envSecret = 'redis_url_cross_instance_secret_at_least_32_chars';
  const envPasscode = 'DormMaster#2026';
  const email = 'redis.student@example.com';

  let generatedCode = '';
  const sendA = await handleSendOtpRequest({
    body: { email, name: 'يوسف علي', room: '205' },
    runtimeDir: instanceADir,
    skipEmailDispatch: true,
    onGeneratedForTest: (code) => {
      generatedCode = code;
    },
  });
  assert.equal(sendA.status, 200);
  assert.match(generatedCode, /^\d{6}$/);

  const rawStored = mockRedis.store.get('sakan:shared:otp-store:v1') || '';
  assert.ok(rawStored.includes(email));
  assert.equal(rawStored.includes(generatedCode), false);

  const verifyB = await handleVerifyOtpRequest({
    body: { email, code: generatedCode, deviceId: 'dev_redis_1' },
    runtimeDir: instanceBDir,
    envSecret,
    envPasscode,
  });
  assert.equal(verifyB.status, 200);
  assert.equal(verifyB.body.verified, true);

  // Replay on Instance A is blocked because Redis store was cleared after verification
  const replayA = await handleVerifyOtpRequest({
    body: { email, code: generatedCode, deviceId: 'dev_redis_1' },
    runtimeDir: instanceADir,
    envSecret,
    envPasscode,
  });
  assert.equal(replayA.status, 400);
  assert.equal(mockRedis.getConnectionCount(), 1);

  // REST KV env vars take precedence over REDIS_URL when both are configured
  const origFetch = globalThis.fetch;
  let restCalled = false;
  process.env.UPSTASH_REDIS_REST_URL = 'https://rest-priority.test.local';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'rest_priority_token';
  globalThis.fetch = (async (input: URL | RequestInfo) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (urlStr.startsWith('https://rest-priority.test.local/get/')) {
      restCalled = true;
      return new Response(JSON.stringify({ result: 'from-rest' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  }) as typeof fetch;

  try {
    const preferred = getSharedKvClient();
    assert.ok(preferred);
    assert.equal(await preferred.get('any-key'), 'from-rest');
    assert.equal(restCalled, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});
