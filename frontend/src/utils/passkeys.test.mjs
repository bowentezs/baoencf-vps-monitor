import assert from 'node:assert/strict';
import test from 'node:test';
import { WebAuthnError } from '@simplewebauthn/browser';
import { passkeyErrorMessage } from './passkeys.ts';

test('maps native DOMException errors to Chinese messages', () => {
  assert.match(passkeyErrorMessage(new DOMException('timed out', 'NotAllowedError')), /已取消/);
  assert.equal(passkeyErrorMessage(new DOMException('invalid rpId', 'SecurityError')), '当前域名不允许使用通行密钥');
  assert.equal(passkeyErrorMessage(new DOMException('already registered', 'InvalidStateError')), '该通行密钥已经绑定');
});

test('maps real @simplewebauthn/browser WebAuthnError instances', () => {
  const notAllowed = new WebAuthnError({
    message: 'The operation either timed out or was not allowed.',
    code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
    cause: new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'),
  });
  assert.match(passkeyErrorMessage(notAllowed), /换个通行密钥/);

  const invalidState = new WebAuthnError({
    message: 'The authenticator was previously registered',
    code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED',
    cause: new DOMException('already registered', 'InvalidStateError'),
  });
  assert.equal(passkeyErrorMessage(invalidState), '该通行密钥已经绑定');
});

test('falls back to cause.name when outer WebAuthnError name is generic', () => {
  const wrapped = new WebAuthnError({
    message: 'wrapped',
    code: 'ERROR_AUTHENTICATOR_GENERAL_ERROR',
    name: 'WebAuthnError',
    cause: new DOMException('already bound', 'InvalidStateError'),
  });
  assert.equal(passkeyErrorMessage(wrapped), '该通行密钥已经绑定');
});

test('maps additional WebAuthn error names', () => {
  assert.equal(
    passkeyErrorMessage(new WebAuthnError({
      message: 'aborted',
      code: 'ERROR_CEREMONY_ABORTED',
      cause: new DOMException('aborted', 'AbortError'),
    })),
    '通行密钥验证已中止，请重试',
  );
  assert.match(
    passkeyErrorMessage(new WebAuthnError({
      message: 'uv missing',
      code: 'ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT',
      cause: new DOMException('uv missing', 'ConstraintError'),
    })),
    /PIN 或生物识别/,
  );
  assert.equal(
    passkeyErrorMessage(new WebAuthnError({
      message: 'unsupported',
      code: 'ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG',
      cause: new DOMException('unsupported', 'NotSupportedError'),
    })),
    '当前浏览器或设备不支持此通行密钥方式',
  );
  assert.match(
    passkeyErrorMessage(new WebAuthnError({
      message: 'unknown',
      code: 'ERROR_AUTHENTICATOR_GENERAL_ERROR',
      cause: new DOMException('unknown', 'UnknownError'),
    })),
    /重试或更换/,
  );
});

test('handles generic Error, plain objects, prototype keys, and non-Error values gracefully', () => {
  assert.equal(passkeyErrorMessage(new Error('自定义错误')), '自定义错误');
  assert.equal(passkeyErrorMessage(new Error('   ')), '通行密钥操作失败');
  assert.equal(passkeyErrorMessage(null), '通行密钥操作失败');
  assert.equal(passkeyErrorMessage('boom'), '通行密钥操作失败');
  assert.equal(passkeyErrorMessage(Object.create(null)), '通行密钥操作失败');
  assert.equal(passkeyErrorMessage({ name: 'toString' }), '通行密钥操作失败');
  assert.equal(passkeyErrorMessage({ name: '__proto__' }), '通行密钥操作失败');
  assert.equal(passkeyErrorMessage({ name: 'WebAuthnError', cause: 'non-object' }), '通行密钥操作失败');
  assert.match(passkeyErrorMessage({ name: 'NotAllowedError' }), /换个通行密钥/);
});
