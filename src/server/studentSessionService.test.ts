import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildStableStudentDeviceId,
  handlePasswordLoginRequest,
  handleSetStudentPasswordRequest,
} from './studentSessionService.ts';
import { loadStudentAccountsMap } from './ordersStore.ts';
import { signStudentSessionToken } from './supervisorAuth.ts';
import {
  handleGetOrdersRequest,
  handleOrderActionRequest,
} from './ordersHandler.ts';

test('studentSessionService enforces scrypt-verified password login, rejects bare passwordHash spoofing, and isolates device tokens', async (t) => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-student-auth-test-'));
  t.after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  const envSecret = 'student_session_test_secret_at_least_32_chars';
  const opts = { runtimeDir, envPasscode: 'DormMaster#2026', envSecret };

  // 1. Stable device ID is deterministic & case-insensitive
  const devId = buildStableStudentDeviceId('Yamen@Student.Test');
  assert.equal(devId, buildStableStudentDeviceId('  yamen@student.test '));
  assert.match(devId, /^stu_[0-9a-f]{16}$/);

  // 2. Unauthenticated set-password is rejected with 401
  const unauthSet = handleSetStudentPasswordRequest({
    body: { password: 'StrongPassword123' },
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  assert.equal(unauthSet.status, 401);

  // 3. Bare client-supplied passwordHash without server password record is rejected (cannot forge tokens)
  const forgedHashLogin = handlePasswordLoginRequest({
    body: {
      email: 'yamen@student.test',
      name: 'يامن الريس',
      room: '404',
      deviceId: 'dev_victim',
      passwordHash: 'sakan_hash_v1$deadbeefdeadbeef',
    },
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  assert.equal(forgedHashLogin.status, 400);

  // 4. Non-existent server account returns 401 with needsOtpVerification=true
  const missingAcct = handlePasswordLoginRequest({
    body: { email: 'yamen@student.test', password: 'StrongPassword123' },
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  assert.equal(missingAcct.status, 401);
  assert.equal(missingAcct.body.needsOtpVerification, true);

  // 5. After OTP verification issues a student token, student sets password -> stored strictly as scrypt salt+hash
  const otpIssued = signStudentSessionToken({
    email: 'yamen@student.test',
    name: 'يامن الريس',
    room: '404',
    deviceId: devId,
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  const setOk = handleSetStudentPasswordRequest({
    body: { password: 'StrongPassword123', name: 'يامن الريس', room: '404' },
    headers: { authorization: `Bearer ${otpIssued.token}` },
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  assert.equal(setOk.status, 200);

  const savedRec = loadStudentAccountsMap(runtimeDir)['yamen@student.test'];
  assert.ok(savedRec);
  assert.notEqual(savedRec.hash, 'StrongPassword123');
  assert.match(savedRec.hash, /^[0-9a-f]{128}$/);
  assert.equal(savedRec.salt.length, 32);

  // 6. Wrong password is rejected with 401
  const wrongPwd = handlePasswordLoginRequest({
    body: { email: 'yamen@student.test', password: 'WrongPassword999' },
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  assert.equal(wrongPwd.status, 401);

  // 7. Correct password succeeds, ignores spoofed deviceId in body, and returns a working 30-day token
  const loginOk = handlePasswordLoginRequest({
    body: {
      email: 'yamen@student.test',
      password: 'StrongPassword123',
      deviceId: 'dev_someone_else',
    },
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  assert.equal(loginOk.status, 200);
  assert.equal(loginOk.body.deviceId, devId);
  assert.equal(typeof loginOk.body.token, 'string');

  const studentHeaders = { authorization: `Bearer ${String(loginOk.body.token)}` };

  // 8. Issued token works with batch submit & student GET
  const batchRes = handleOrderActionRequest({
    action: 'batch',
    body: {
      deviceId: devId,
      paymentMethod: 'cash',
      totalCashPaidAmount: 20,
      orders: [
        {
          id: 'ord_pwd_1',
          deviceId: devId,
          roommateName: 'يامن الريس',
          roomNumber: '404',
          itemName: 'شيبسي عائلي',
          quantity: 1,
          unitPrice: 20,
        },
      ],
    },
    headers: studentHeaders,
    options: opts,
  });
  assert.equal(batchRes.status, 200);

  const getOwn = handleGetOrdersRequest({
    query: { mode: 'student', deviceId: devId },
    headers: studentHeaders,
    options: opts,
  });
  assert.equal(getOwn.status, 200);
  assert.equal((getOwn.body.orders as Array<{ id: string }>).length, 1);

  // 9. Spoofing another student's deviceId with this valid token never exposes the other student's order
  const otherToken = signStudentSessionToken({
    email: 'other@student.test',
    name: 'طالب آخر',
    room: '405',
    deviceId: 'dev_someone_else',
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  }).token;
  const otherBatch = handleOrderActionRequest({
    action: 'batch',
    body: {
      deviceId: 'dev_someone_else',
      paymentMethod: 'cash',
      totalCashPaidAmount: 15,
      orders: [
        {
          id: 'ord_other_student',
          deviceId: 'dev_someone_else',
          roommateName: 'طالب آخر',
          roomNumber: '405',
          itemName: 'بيبسي كانز',
          quantity: 1,
          unitPrice: 15,
        },
      ],
    },
    headers: { authorization: `Bearer ${otherToken}` },
    options: opts,
  });
  assert.equal(otherBatch.status, 200);

  const getOther = handleGetOrdersRequest({
    query: { mode: 'student', deviceId: 'dev_someone_else' },
    headers: studentHeaders,
    options: opts,
  });
  assert.equal(getOther.status, 200);
  assert.deepEqual(
    (getOther.body.orders as Array<{ id: string }>).map((o) => o.id),
    ['ord_pwd_1']
  );

  // 10. Repeated wrong password attempts trigger 429 lockout
  for (let i = 0; i < 4; i++) {
    handlePasswordLoginRequest({
      body: { email: 'yamen@student.test', password: `BadPwd${i}` },
      runtimeDir,
      envSecret,
      envPasscode: 'DormMaster#2026',
    });
  }
  const locked = handlePasswordLoginRequest({
    body: { email: 'yamen@student.test', password: 'WrongAgain' },
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  assert.equal(locked.status, 429);
});
