import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';

export function passkeySupported(): boolean {
  return typeof window !== 'undefined' && browserSupportsWebAuthn();
}

const PASSKEY_ERROR_MESSAGES: Record<string, string> = {
  NotAllowedError: '已取消、验证超时或当前通行密钥提供方不可用（可点击「换个通行密钥」切换到 Windows Hello 或其他设备）',
  AbortError: '通行密钥验证已中止，请重试',
  SecurityError: '当前域名不允许使用通行密钥',
  InvalidStateError: '该通行密钥已经绑定',
  ConstraintError: '当前设备不支持所需的用户验证（请先启用设备 PIN 或生物识别）',
  NotSupportedError: '当前浏览器或设备不支持此通行密钥方式',
  UnknownError: '通行密钥处理失败，请重试或更换其他通行密钥',
};

function isGenericErrorName(name: string): boolean {
  return !name || name === 'Error' || name === 'WebAuthnError';
}

function readErrorName(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const name = (value as { name?: unknown }).name;
  return typeof name === 'string' ? name.trim() : '';
}

function readWebAuthnErrorName(error: unknown): string {
  const ownName = readErrorName(error);
  if (!isGenericErrorName(ownName)) return ownName;

  if (error && typeof error === 'object') {
    const causeName = readErrorName((error as { cause?: unknown }).cause);
    if (!isGenericErrorName(causeName)) return causeName;
  }

  return ownName;
}

export function passkeyErrorMessage(error: unknown): string {
  const name = readWebAuthnErrorName(error);
  if (name && Object.prototype.hasOwnProperty.call(PASSKEY_ERROR_MESSAGES, name)) {
    return PASSKEY_ERROR_MESSAGES[name];
  }
  return error instanceof Error && error.message.trim() ? error.message : '通行密钥操作失败';
}

export { startAuthentication, startRegistration };
