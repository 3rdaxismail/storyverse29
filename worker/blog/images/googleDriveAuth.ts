/**
 * Google Drive auth for blog images.
 *
 * Preferred for personal Gmail Drive (e.g. 3rdaxismail@gmail.com):
 *   OAuth installed-app client + refresh token
 *     GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET / GOOGLE_DRIVE_REFRESH_TOKEN
 *
 * Fallback (shared folder + service account):
 *   GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON (JWT → access token)
 *
 * Credentials come only from Worker secrets / worker/.dev.vars — never browser or Firestore.
 */
import type { WorkerEnv } from '../../types/WorkerEnv';
import { BlogImagePolicyError } from './imagePolicy';

export type GoogleServiceAccount = {
  client_email: string;
  private_key: string;
  token_uri?: string;
};

export type GoogleOAuthClient = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenUri: string;
};

type CachedToken = { accessToken: string; expiresAtMs: number; mode: 'oauth' | 'service_account' };
let cachedToken: CachedToken | null = null;

/** Full Drive scope — matches existing SA path; needed for folder-targeted upload/delete. */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';

const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

export function parseGoogleServiceAccountJson(raw: string): GoogleServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BlogImagePolicyError(
      'Google Drive service-account JSON is invalid.',
      'BLOG_DRIVE_CREDENTIALS_INVALID',
      503,
    );
  }
  const record = parsed as Record<string, unknown>;
  const clientEmail = String(record.client_email || '').trim();
  const privateKey = String(record.private_key || '')
    .replace(/\\n/g, '\n')
    .trim();
  if (!clientEmail || !privateKey.includes('BEGIN')) {
    throw new BlogImagePolicyError(
      'Google Drive service-account JSON missing client_email or private_key.',
      'BLOG_DRIVE_CREDENTIALS_INVALID',
      503,
    );
  }
  return {
    client_email: clientEmail,
    private_key: privateKey,
    token_uri: String(record.token_uri || DEFAULT_TOKEN_URI),
  };
}

export function getGoogleServiceAccountFromEnv(env: WorkerEnv): GoogleServiceAccount {
  const raw = String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) {
    throw new BlogImagePolicyError(
      'Google Drive is not configured (GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON secret missing).',
      'BLOG_DRIVE_NOT_CONFIGURED',
      503,
    );
  }
  return parseGoogleServiceAccountJson(raw);
}

export function getGoogleOAuthClientFromEnv(env: WorkerEnv): GoogleOAuthClient | null {
  const clientId = String(env.GOOGLE_DRIVE_CLIENT_ID || '').trim();
  const clientSecret = String(env.GOOGLE_DRIVE_CLIENT_SECRET || '').trim();
  const refreshToken = String(env.GOOGLE_DRIVE_REFRESH_TOKEN || '').trim();
  if (!clientId && !clientSecret && !refreshToken) return null;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new BlogImagePolicyError(
      'Google Drive OAuth is partially configured. Set GOOGLE_DRIVE_CLIENT_ID, GOOGLE_DRIVE_CLIENT_SECRET, and GOOGLE_DRIVE_REFRESH_TOKEN (or clear all three).',
      'BLOG_DRIVE_CREDENTIALS_INVALID',
      503,
    );
  }
  return {
    clientId,
    clientSecret,
    refreshToken,
    tokenUri: DEFAULT_TOKEN_URI,
  };
}

/** True when either OAuth trio or SA JSON is present (does not validate tokens). */
export function hasGoogleDriveCredentials(env: WorkerEnv): boolean {
  const oauth = getGoogleOAuthClientFromEnv(env);
  if (oauth) return true;
  return Boolean(String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '').trim());
}

export function getGoogleDriveAuthMode(env: WorkerEnv): 'oauth' | 'service_account' | 'none' {
  try {
    if (getGoogleOAuthClientFromEnv(env)) return 'oauth';
  } catch {
    return 'none';
  }
  if (String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '').trim()) return 'service_account';
  return 'none';
}

/** Base64url without padding (JWT). */
function b64url(data: ArrayBuffer | Uint8Array | string): string {
  let bytes: Uint8Array;
  if (typeof data === 'string') bytes = new TextEncoder().encode(data);
  else if (data instanceof Uint8Array) bytes = data;
  else bytes = new Uint8Array(data);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = Uint8Array.from(atob(cleaned), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey(
    'pkcs8',
    binary.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

export async function createGoogleJwtAssertion(
  sa: GoogleServiceAccount,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: DRIVE_SCOPE,
      aud: sa.token_uri || DEFAULT_TOKEN_URI,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const unsigned = `${header}.${claim}`;
  const key = await importPrivateKey(sa.private_key);
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${b64url(signature)}`;
}

async function exchangeRefreshToken(
  oauth: GoogleOAuthClient,
  fetchImpl: typeof fetch,
): Promise<{ accessToken: string; expiresIn: number }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  let response: Response;
  try {
    response = await fetchImpl(oauth.tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        refresh_token: oauth.refreshToken,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    throw new BlogImagePolicyError(
      `Google OAuth refresh failed: ${error instanceof Error ? error.message : 'network error'}`,
      'BLOG_DRIVE_TOKEN_FAILED',
      503,
    );
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    throw new BlogImagePolicyError(
      `Google OAuth refresh HTTP ${response.status}.`,
      'BLOG_DRIVE_TOKEN_FAILED',
      503,
    );
  }
  const json = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) {
    throw new BlogImagePolicyError(
      'Google OAuth refresh response missing access_token.',
      'BLOG_DRIVE_TOKEN_FAILED',
      503,
    );
  }
  return { accessToken: json.access_token, expiresIn: Number(json.expires_in) || 3600 };
}

async function exchangeServiceAccountJwt(
  sa: GoogleServiceAccount,
  fetchImpl: typeof fetch,
): Promise<{ accessToken: string; expiresIn: number }> {
  const assertion = await createGoogleJwtAssertion(sa);
  const tokenUri = sa.token_uri || DEFAULT_TOKEN_URI;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  let response: Response;
  try {
    response = await fetchImpl(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    throw new BlogImagePolicyError(
      `Google token exchange failed: ${error instanceof Error ? error.message : 'network error'}`,
      'BLOG_DRIVE_TOKEN_FAILED',
      503,
    );
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    throw new BlogImagePolicyError(
      `Google token exchange HTTP ${response.status}.`,
      'BLOG_DRIVE_TOKEN_FAILED',
      503,
    );
  }
  const json = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) {
    throw new BlogImagePolicyError(
      'Google token response missing access_token.',
      'BLOG_DRIVE_TOKEN_FAILED',
      503,
    );
  }
  return { accessToken: json.access_token, expiresIn: Number(json.expires_in) || 3600 };
}

/**
 * Obtain a short-lived Drive access token.
 * Prefers OAuth refresh token (personal Gmail), then service-account JWT.
 * Uses in-memory cache within the isolate; refreshes ~60s before expiry.
 */
export async function getGoogleAccessToken(
  env: WorkerEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const now = Date.now();
  if (cachedToken && cachedToken.expiresAtMs > now + 60_000) {
    return cachedToken.accessToken;
  }

  const oauth = getGoogleOAuthClientFromEnv(env);
  if (oauth) {
    const { accessToken, expiresIn } = await exchangeRefreshToken(oauth, fetchImpl);
    cachedToken = {
      accessToken,
      expiresAtMs: now + expiresIn * 1000,
      mode: 'oauth',
    };
    return accessToken;
  }

  if (!String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '').trim()) {
    throw new BlogImagePolicyError(
      'Google Drive is not configured. Set OAuth (GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET / GOOGLE_DRIVE_REFRESH_TOKEN) or GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON.',
      'BLOG_DRIVE_NOT_CONFIGURED',
      503,
    );
  }

  const sa = getGoogleServiceAccountFromEnv(env);
  const { accessToken, expiresIn } = await exchangeServiceAccountJwt(sa, fetchImpl);
  cachedToken = {
    accessToken,
    expiresAtMs: now + expiresIn * 1000,
    mode: 'service_account',
  };
  return accessToken;
}

/** Test helper — clears isolate token cache. */
export function resetGoogleAccessTokenCacheForTests(): void {
  cachedToken = null;
}
