import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing marker: ${endMarker}`);
  return source.slice(start, end);
}

const adminSource = await readFile(new URL('./admin.ts', import.meta.url), 'utf8');
const publicSource = await readFile(new URL('./public.ts', import.meta.url), 'utf8');

test('admin passkey registration enforces residentKey required, preference hints, cap, and DO replay guard', () => {
  const optionsRoute = sliceBetween(
    adminSource,
    "adminRoutes.post('/account/passkeys/options'",
    "adminRoutes.post('/account/passkeys'",
  );
  assert.match(optionsRoute, /readRequestBytesWithLimit\(/);
  assert.match(optionsRoute, /normalizePreferredAuthenticatorType\(/);
  assert.match(optionsRoute, /passkeys\.length >= MAX_PASSKEYS_PER_USER/);
  assert.match(optionsRoute, /residentKey:\s*'required'/);
  assert.match(optionsRoute, /userVerification:\s*'required'/);
  assert.match(optionsRoute, /preferredAuthenticatorType/);

  const createRoute = sliceBetween(
    adminSource,
    "adminRoutes.post('/account/passkeys',",
    "adminRoutes.post('/account/passkeys/rename'",
  );
  assert.match(createRoute, /existingPasskeys\.length >= MAX_PASSKEYS_PER_USER/);
  assert.match(createRoute, /requireUserVerification:\s*true/);
  assert.match(createRoute, /bucket:\s*'webauthn-reg-challenge'/);
});

test('admin passkey rename route validates input and handles missing RPC migration', () => {
  const renameRoute = sliceBetween(
    adminSource,
    "adminRoutes.post('/account/passkeys/rename'",
    "adminRoutes.post('/account/passkeys/delete'",
  );
  assert.match(renameRoute, /db\.renameUserPasskey\(/);
  assert.match(renameRoute, /SupabaseApiError && error\.status === 404/);
  assert.match(renameRoute, /passkey_renamed/);
});

test('public passkey login supports discoverable credentials with safe upgrade fallback', () => {
  const optionsRoute = sliceBetween(
    publicSource,
    "publicRoutes.post('/login/passkey/options'",
    "publicRoutes.post('/login/passkey/verify'",
  );
  assert.match(optionsRoute, /discoverable:\s*true/);
  assert.match(optionsRoute, /userVerification:\s*'required'/);

  const verifyRoute = sliceBetween(
    publicSource,
    "publicRoutes.post('/login/passkey/verify'",
    '// 退出登录',
  );
  assert.match(verifyRoute, /db\.getPasskeyByCredentialId\(/);
  assert.match(verifyRoute, /PASSKEY_DB_UPGRADE_REQUIRED/);
  assert.match(verifyRoute, /decodedUserHandle !== user\.uuid/);
  assert.match(verifyRoute, /requireUserVerification:\s*true/);
  const discoverableBranch = sliceBetween(verifyRoute, "if ('discoverable' in payload)", '} else {');
  const bucketsPos = discoverableBranch.indexOf('passkeyRateLimitBuckets(');
  const userHandlePos = discoverableBranch.indexOf('decodedUserHandle !== user.uuid');
  assert.ok(bucketsPos !== -1 && userHandlePos !== -1 && bucketsPos < userHandlePos);
});
