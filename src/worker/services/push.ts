// Outgoing push notifications, as an interface plus the real FCM HTTP v1 sender (ADR 0028).
// Permanent.
//
// Why an interface: routes and notification helpers only need "send this alert to this device
// token". Hiding Firebase Cloud Messaging behind PushSender lets tests pass a fake recorder and
// lets local dev run with no Firebase credentials, matching src/worker/services/mailer.ts.
//
// Why raw Web Crypto instead of firebase-admin: Workers Free has a 10 ms CPU ceiling and no Node
// runtime. Signing a Google service-account JWT with crypto.subtle takes ~1 ms and the 1-hour
// OAuth2 access token is cached in isolate memory, keeping CPU use near zero with zero extra
// dependencies.

// What is shown on the phone and handed to the app when tapped.
export interface PushMessage {
  title: string;
  body: string;
  // Short string key-value metadata read by the app on tap or foreground receipt.
  data?: Record<string, string>;
}

// Result of one FCM send. Only 'unregistered' causes the caller to delete the token from D1.
export type PushSendOutcome = 'sent' | 'unregistered' | 'failed';

export interface PushSender {
  /** Sends one notification to a single FCM registration token. */
  send(token: string, message: PushMessage): Promise<PushSendOutcome>;
}

// Android notification channel id created by the app on start (src/web/lib/push.ts).
export const ANDROID_PUSH_CHANNEL_ID = 'family_chores_default';

// Default no-op sender for local dev (no secret set) and tests that do not care about push.
export const silentPushSender: PushSender = {
  async send() {
    return 'sent';
  },
};

// Subset of a Firebase service account JSON file needed for FCM HTTP v1.
interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

// Cached Google OAuth2 access token and imported signing key, scoped to one service account email.
interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
// Refresh 60 seconds early so a warm isolate never sends with an expiring token.
const TOKEN_REFRESH_BUFFER_MS = 60_000;
// Bound upstream Google OAuth and FCM calls so a hung connection does not stall waitUntil().
const FCM_REQUEST_TIMEOUT_MS = 10_000;

// Module-level caches live for the lifetime of a Worker isolate. Safe across requests because
// every household uses one Firebase project and cache entries are keyed on service account email
// plus a SHA-256 fingerprint of the private key.
const tokenCache = new Map<string, CachedToken>();
const tokenInFlight = new Map<string, Promise<string>>();
const keyCache = new Map<string, Promise<CryptoKey>>();
const keyHashCache = new Map<string, Promise<string>>();
let parsedAccountCache: { raw: string; account: ServiceAccount | null } | null = null;

/** Clears the in-memory OAuth token, key and secret caches. Exported for unit tests. */
export function resetPushCaches(): void {
  tokenCache.clear();
  tokenInFlight.clear();
  keyCache.clear();
  keyHashCache.clear();
  parsedAccountCache = null;
}

/** Encodes bytes to URL-safe base64 without padding, as required by JWT (RFC 7515). */
function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Encodes a UTF-8 string to URL-safe base64 without padding. */
function stringToBase64Url(text: string): string {
  return toBase64Url(new TextEncoder().encode(text));
}

/** Converts a PEM-encoded PKCS#8 private key into raw DER bytes for Web Crypto. */
function pemToDer(pem: string): ArrayBuffer {
  const body = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/** Computes and caches a SHA-256 fingerprint of the private key so rotated keys never collide. */
function getPrivateKeyHash(privateKey: string): Promise<string> {
  let pending = keyHashCache.get(privateKey);
  if (!pending) {
    pending = crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(privateKey))
      .then((buf) => toBase64Url(new Uint8Array(buf)))
      .catch((err: unknown) => {
        keyHashCache.delete(privateKey);
        throw err;
      });
    keyHashCache.set(privateKey, pending);
  }
  return pending;
}

/** Imports and caches the service account RSA private key for RS256 JWT signing. */
async function getSigningKey(account: ServiceAccount, accountKey: string): Promise<CryptoKey> {
  let pending = keyCache.get(accountKey);
  if (!pending) {
    pending = crypto.subtle
      .importKey(
        'pkcs8',
        pemToDer(account.private_key),
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['sign'],
      )
      .catch((err: unknown) => {
        keyCache.delete(accountKey);
        throw err;
      });
    keyCache.set(accountKey, pending);
  }
  return pending;
}

/** Builds a short-lived RS256 JWT assertion for Google's OAuth2 token endpoint. */
async function createServiceAccountJwt(
  account: ServiceAccount,
  accountKey: string,
  nowSec: number,
): Promise<string> {
  const header = stringToBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = stringToBase64Url(
    JSON.stringify({
      iss: account.client_email,
      scope: FCM_SCOPE,
      aud: GOOGLE_TOKEN_URI,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const unsigned = `${header}.${payload}`;
  const key = await getSigningKey(account, accountKey);
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${toBase64Url(new Uint8Array(sig))}`;
}

/** Exchanges a signed service-account JWT for a cached Google OAuth2 bearer token. */
async function getAccessToken(
  account: ServiceAccount,
  accountKey: string,
  fetchFn: typeof fetch,
  nowMs: () => number,
): Promise<string> {
  const now = nowMs();
  const cached = tokenCache.get(accountKey);
  if (cached && cached.expiresAtMs - TOKEN_REFRESH_BUFFER_MS > now) {
    return cached.accessToken;
  }

  // Coalesce concurrent cold-start sends (e.g. Promise.all across parent devices) onto one OAuth
  // token exchange so we do not stampede Google's token endpoint.
  let pending = tokenInFlight.get(accountKey);
  if (!pending) {
    const exchange = (async () => {
      const jwt = await createServiceAccountJwt(account, accountKey, Math.floor(now / 1000));
      const res = await fetchFn(GOOGLE_TOKEN_URI, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: jwt,
        }),
        signal: AbortSignal.timeout(FCM_REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`FCM OAuth token exchange failed (${res.status}): ${text}`);
      }
      const data = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!data.access_token) {
        throw new Error('FCM OAuth response missing access_token');
      }
      const expiresInMs = (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000;
      tokenCache.set(accountKey, {
        accessToken: data.access_token,
        expiresAtMs: now + expiresInMs,
      });
      return data.access_token;
    })();
    pending = exchange.finally(() => {
      if (tokenInFlight.get(accountKey) === pending) {
        tokenInFlight.delete(accountKey);
      }
    });
    tokenInFlight.set(accountKey, pending);
  }
  return pending;
}

/** Parses and validates the Firebase service account JSON string from Worker secrets. */
function parseServiceAccount(raw: string | undefined): ServiceAccount | null {
  if (!raw || raw.trim() === '') return null;
  if (parsedAccountCache && parsedAccountCache.raw === raw) {
    return parsedAccountCache.account;
  }
  let account: ServiceAccount | null = null;
  try {
    const parsed = JSON.parse(raw) as Partial<ServiceAccount>;
    if (
      typeof parsed.project_id === 'string' &&
      parsed.project_id.length > 0 &&
      typeof parsed.client_email === 'string' &&
      parsed.client_email.length > 0 &&
      typeof parsed.private_key === 'string' &&
      parsed.private_key.includes('PRIVATE KEY')
    ) {
      account = {
        project_id: parsed.project_id,
        client_email: parsed.client_email,
        private_key: parsed.private_key,
      };
    } else {
      console.error('FCM_SERVICE_ACCOUNT_JSON is missing required fields');
    }
  } catch (err) {
    console.error('FCM_SERVICE_ACCOUNT_JSON is not valid JSON', err);
  }
  parsedAccountCache = { raw, account };
  return account;
}

/** True when an FCM error response means the device token is permanently dead. */
function isUnregisteredError(status: number, bodyText: string): boolean {
  if (status === 404) return true;
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: {
        message?: string;
        details?: Array<{ errorCode?: string }>;
      };
    };
    const details = parsed.error?.details ?? [];
    if (details.some((d) => d.errorCode === 'UNREGISTERED')) return true;
    const msg = parsed.error?.message ?? '';
    if (status === 400 && msg.toLowerCase().includes('not a valid fcm registration token')) {
      return true;
    }
  } catch {
    // Plain-text error body; fall through to non-fatal failure.
  }
  return false;
}

/**
 * Real push sender backed by Firebase Cloud Messaging HTTP v1 (ADR 0028).
 *
 * Returns a no-op sender when `serviceAccountJson` is unset so local development works without
 * Firebase secrets. Defers JSON parsing until the first actual `send()` so API requests that do
 * not send a push do not pay to parse the secret. Accepts `fetchFn` and `nowMs` for deterministic
 * unit tests.
 */
export function createFcmPushSender(
  serviceAccountJson: string | undefined,
  fetchFn: typeof fetch = fetch,
  nowMs: () => number = () => Date.now(),
): PushSender {
  if (!serviceAccountJson || serviceAccountJson.trim() === '') {
    return silentPushSender;
  }

  return {
    async send(token, message) {
      const account = parseServiceAccount(serviceAccountJson);
      if (!account) return 'sent';
      const endpoint = `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`;

      try {
        const keyHash = await getPrivateKeyHash(account.private_key);
        const accountKey = `${account.client_email}:${keyHash}`;
        const accessToken = await getAccessToken(account, accountKey, fetchFn, nowMs);
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token,
              notification: {
                title: message.title,
                body: message.body,
              },
              data: message.data,
              android: {
                priority: 'high',
                notification: {
                  channel_id: ANDROID_PUSH_CHANNEL_ID,
                },
              },
            },
          }),
          signal: AbortSignal.timeout(FCM_REQUEST_TIMEOUT_MS),
        });
        if (res.ok) return 'sent';
        const bodyText = await res.text().catch(() => '');
        if (res.status === 401) {
          // Drop the cached bearer token so the next push mints a fresh one.
          tokenCache.delete(accountKey);
        }
        if (isUnregisteredError(res.status, bodyText)) return 'unregistered';
        console.error(`FCM send failed (${res.status}): ${bodyText}`);
        return 'failed';
      } catch (err) {
        console.error('FCM send threw', err);
        return 'failed';
      }
    },
  };
}
