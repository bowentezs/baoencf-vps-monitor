import { sign, verify } from 'hono/jwt';
import { requireJwtSecret } from './jwt.ts';

const WEBAUTHN_CHALLENGE_TTL_SECONDS = 5 * 60;
const MAX_CHALLENGE_LENGTH = 512;
const MAX_USERNAME_LENGTH = 128;

// WebAuthn 规范允许 credential ID 最长 1023 字节；base64url 后约 1364 字符。
// 这里留出余量，避免合法的大凭据 ID 在注册/登录时被误拒。
export const MAX_WEBAUTHN_CREDENTIAL_ID_LENGTH = 2048;
export const MAX_PASSKEYS_PER_USER = 10;
export const PASSKEY_AUTHENTICATOR_PREFERENCES = ['auto', 'localDevice', 'securityKey', 'remoteDevice'] as const;

export type PasskeyAuthenticatorPreference = typeof PASSKEY_AUTHENTICATOR_PREFERENCES[number];
export type PreferredAuthenticatorType = 'localDevice' | 'securityKey' | 'remoteDevice';

type WebAuthnEnv = { JWT_SECRET?: string };

export type WebAuthnChallengePurpose = 'registration' | 'authentication';

export interface NamedWebAuthnChallengePayload {
  purpose: WebAuthnChallengePurpose;
  challenge: string;
  userId: string;
  username: string;
  sessionVersion: number;
}

export interface DiscoverableWebAuthnChallengePayload {
  purpose: 'authentication';
  challenge: string;
  discoverable: true;
}

export type WebAuthnChallengePayload =
  | NamedWebAuthnChallengePayload
  | DiscoverableWebAuthnChallengePayload;

export interface WebAuthnConfig {
  rpID: string;
  rpName: string;
  origin: string;
}

export function normalizePreferredAuthenticatorType(value: unknown): PreferredAuthenticatorType | undefined {
  if (value === 'localDevice' || value === 'securityKey' || value === 'remoteDevice') {
    return value;
  }
  return undefined;
}

export function getWebAuthnConfig(requestUrl: string): WebAuthnConfig {
  const url = new URL(requestUrl);
  const rpID = url.hostname.trim().toLowerCase();
  if (!rpID) throw new Error('WebAuthn hostname is unavailable');
  if (
    url.protocol !== 'https:' &&
    rpID !== 'localhost' &&
    rpID !== '127.0.0.1' &&
    rpID !== '[::1]'
  ) {
    throw new Error('WebAuthn requires HTTPS');
  }
  return { rpID, rpName: 'CF VPS Monitor', origin: url.origin };
}

function isValidChallengeString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_CHALLENGE_LENGTH;
}

function parseChallengePayload(
  value: unknown,
  expectedPurpose: WebAuthnChallengePurpose,
): WebAuthnChallengePayload | null {
  if (!value || typeof value !== 'object') return null;
  const payload = value as Record<string, unknown>;
  if (payload.kind !== 'cf-monitor-webauthn' || payload.purpose !== expectedPurpose) {
    return null;
  }
  if (!isValidChallengeString(payload.challenge)) {
    return null;
  }

  if (payload.discoverable === true) {
    if (expectedPurpose !== 'authentication') return null;
    if (
      payload.userId !== undefined ||
      payload.username !== undefined ||
      payload.sessionVersion !== undefined
    ) {
      return null;
    }
    return {
      purpose: 'authentication',
      challenge: payload.challenge,
      discoverable: true,
    };
  }

  if (payload.discoverable !== undefined) {
    return null;
  }

  if (
    typeof payload.userId !== 'string' ||
    payload.userId.length === 0 ||
    typeof payload.username !== 'string' ||
    payload.username.length === 0 ||
    payload.username.length > MAX_USERNAME_LENGTH ||
    typeof payload.sessionVersion !== 'number' ||
    !Number.isSafeInteger(payload.sessionVersion) ||
    payload.sessionVersion < 1
  ) {
    return null;
  }

  return {
    purpose: expectedPurpose,
    challenge: payload.challenge,
    userId: payload.userId,
    username: payload.username,
    sessionVersion: payload.sessionVersion,
  };
}

export async function generateWebAuthnChallengeToken(
  payload: WebAuthnChallengePayload,
  env: WebAuthnEnv,
  nowMs = Date.now(),
): Promise<string> {
  const now = Math.floor(nowMs / 1000);
  return sign({
    ...payload,
    kind: 'cf-monitor-webauthn',
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + WEBAUTHN_CHALLENGE_TTL_SECONDS,
  }, requireJwtSecret(env), 'HS256');
}

export async function verifyWebAuthnChallengeToken(
  token: string,
  expectedPurpose: WebAuthnChallengePurpose,
  env: WebAuthnEnv,
): Promise<WebAuthnChallengePayload | null> {
  const secret = requireJwtSecret(env);
  try {
    const payload = await verify(token, secret, 'HS256');
    return parseChallengePayload(payload, expectedPurpose);
  } catch {
    return null;
  }
}
