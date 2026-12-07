import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSixDigitOtp,
  isValidSixDigitOtp,
  hashMasterOtp,
  verifyMasterOtpAgainstEnvOrRecord,
} from './masterOtpAuth.ts';
import { validateOtpCodeInput } from '../utils/emailOtpService.ts';

test('normalizeSixDigitOtp & isValidSixDigitOtp accept English/Arabic 6-digit codes and reject invalid formats', () => {
  assert.equal(normalizeSixDigitOtp('  ١٢٣٤٥٦  '), '123456');
  assert.equal(isValidSixDigitOtp('852963'), true);
  assert.equal(isValidSixDigitOtp('٨٥٢٩٦٣'), true);
  assert.equal(isValidSixDigitOtp('12345'), false);
  assert.equal(isValidSixDigitOtp('1234567'), false);
  assert.equal(isValidSixDigitOtp('12ab56'), false);
  assert.equal(isValidSixDigitOtp(''), false);
});

test('hashMasterOtp produces salted 128-hex scrypt hashes and throws on invalid input', () => {
  const first = hashMasterOtp('852963');
  const second = hashMasterOtp('852963');

  assert.match(first.salt, /^[0-9a-f]{32}$/);
  assert.match(first.hash, /^[0-9a-f]{128}$/);
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, second.hash);

  assert.throws(() => hashMasterOtp('12345'), /6 numeric digits/);
});

test('verifyMasterOtpAgainstEnvOrRecord validates against custom scrypt record and Arabic numerals', () => {
  const hashed = hashMasterOtp('741852');
  const storedRecord = {
    salt: hashed.salt,
    hash: hashed.hash,
    updatedAt: Date.now(),
  };

  assert.equal(verifyMasterOtpAgainstEnvOrRecord('741852', '', storedRecord), true);
  assert.equal(verifyMasterOtpAgainstEnvOrRecord('٧٤١٨٥٢', '', storedRecord), true);
  assert.equal(verifyMasterOtpAgainstEnvOrRecord('000000', '', storedRecord), false);
  assert.equal(verifyMasterOtpAgainstEnvOrRecord('74185', '', storedRecord), false);
  assert.equal(verifyMasterOtpAgainstEnvOrRecord('741852', '', null), false);
});

test('verifyMasterOtpAgainstEnvOrRecord checks OWNER_MASTER_OTP env alongside stored record', () => {
  const hashed = hashMasterOtp('741852');
  const storedRecord = {
    salt: hashed.salt,
    hash: hashed.hash,
    updatedAt: Date.now(),
  };

  assert.equal(verifyMasterOtpAgainstEnvOrRecord('963258', '963258', storedRecord), true);
  assert.equal(verifyMasterOtpAgainstEnvOrRecord('741852', '963258', storedRecord), true);
  assert.equal(verifyMasterOtpAgainstEnvOrRecord('111111', '963258', storedRecord), false);
  assert.equal(verifyMasterOtpAgainstEnvOrRecord('123456', 'invalid', null), false);
});

test('validateOtpCodeInput never auto-passes arbitrary 6-digit codes when expectedCode is __MASTER_ONLY__', () => {
  const result = validateOtpCodeInput('123456', '__MASTER_ONLY__', true, Date.now() + 60_000, Date.now());
  assert.equal(result.valid, false);
});
