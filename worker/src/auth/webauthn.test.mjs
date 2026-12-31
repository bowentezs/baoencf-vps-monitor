import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthConfigurationError } from './jwt.ts';
import {
  MAX_PASSKEYS_PER_USER,
  MAX_WEBAUTHN_CREDENTIAL_ID_LENGTH,
  generateWebAuthnChallengeToken,
  getWebAuthnConfig,
  normalizePreferredAuthenticatorType,
  verifyWebAuthnChallengeToken,
} from './webauthn.ts';

const env = { JWT_SECRET: 'TEST_JWT_SECRET_0123456789abcdef0123456789' };
const payload = {
  purpose: 'authentication',
  challenge: 'challenge-value',
  userId: 'user-1',
  username: 'admin',
  sessionVersion: 3,
};

test('challenge token round trip binds purpose and identity', async () => {
  const token = await generateWebAuthnChallengeToken(payload, env);
  assert.deepEqual(await verifyWebAuthnChallengeToken(token, 'authentication', env), payload);
  assert.equal(await verifyWebAuthnChallengeToken(token, 'registration', env), null);
});

test('discoverable authentication challenge round trips without identity fields', async () => {
  const discoverablePayload = {
    purpose: 'authentication',
    challenge: 'discoverable-challenge',
    discoverable: true,
  };
  const token = await generateWebAuthnChallengeToken(discoverablePayload, env);
  assert.deepEqual(await verifyWebAuthnChallengeToken(token, 'authentication', env), discoverablePayload);
  assert.equal(await verifyWebAuthnChallengeToken(token, 'registration', env), null);
});

test('discoverable challenge rejects registration purpose and mixed identity fields', async () => {
  const regToken = await generateWebAuthnChallengeToken({
    purpose: 'registration',
    challenge: 'bad-reg',
    discoverable: true,
  }, env);
  assert.equal(await verifyWebAuthnChallengeToken(regToken, 'registration', env), null);
  assert.equal(await verifyWebAuthnChallengeToken(regToken, 'authentication', env), null);

  const mixedToken = await generateWebAuthnChallengeToken({
    purpose: 'authentication',
    challenge: 'mixed',
    discoverable: true,
    userId: 'user-1',
    username: 'admin',
    sessionVersion: 1,
  }, env);
  assert.equal(await verifyWebAuthnChallengeToken(mixedToken, 'authentication', env), null);
});

test('challenge token rejects a different secret and expired tokens', async () => {
  const token = await generateWebAuthnChallengeToken(payload, env);
  assert.equal(await verifyWebAuthnChallengeToken(token, 'authentication', {
    JWT_SECRET: 'TEST_JWT_SECRET_fedcba9876543210fedcba9876',
  }), null);

  const expired = await generateWebAuthnChallengeToken(payload, env, Date.now() - 10 * 60 * 1000);
  assert.equal(await verifyWebAuthnChallengeToken(expired, 'authentication', env), null);
});

test('verifyWebAuthnChallengeToken propagates AuthConfigurationError when JWT_SECRET is invalid', async () => {
  const token = await generateWebAuthnChallengeToken(payload, env);
  await assert.rejects(
    () => verifyWebAuthnChallengeToken(token, 'authentication', {}),
    AuthConfigurationError,
  );
  await assert.rejects(
    () => verifyWebAuthnChallengeToken(token, 'authentication', { JWT_SECRET: 'TEST_SHORT' }),
    AuthConfigurationError,
  );
});

test('credential ID limit covers the WebAuthn specification maximum and passkey cap is bounded', () => {
  // 1023-byte credential ID becomes at most 1364 base64url characters.
  assert.ok(MAX_WEBAUTHN_CREDENTIAL_ID_LENGTH >= Math.ceil(1023 * 4 / 3));
  assert.ok(MAX_PASSKEYS_PER_USER >= 5 && MAX_PASSKEYS_PER_USER <= 50);
});

test('normalizePreferredAuthenticatorType accepts valid types and ignores auto/unknown', () => {
  assert.equal(normalizePreferredAuthenticatorType('localDevice'), 'localDevice');
  assert.equal(normalizePreferredAuthenticatorType('securityKey'), 'securityKey');
  assert.equal(normalizePreferredAuthenticatorType('remoteDevice'), 'remoteDevice');
  assert.equal(normalizePreferredAuthenticatorType('auto'), undefined);
  assert.equal(normalizePreferredAuthenticatorType('invalid'), undefined);
  assert.equal(normalizePreferredAuthenticatorType(undefined), undefined);
});

test('WebAuthn config uses the request hostname and origin', () => {
  assert.deepEqual(getWebAuthnConfig('https://monitor.example.com/api/login/passkey/options'), {
    rpID: 'monitor.example.com',
    rpName: 'CF VPS Monitor',
    origin: 'https://monitor.example.com',
  });
  assert.equal(getWebAuthnConfig('http://localhost:8787/api').rpID, 'localhost');
  assert.throws(() => getWebAuthnConfig('http://example.com/api'));
});
