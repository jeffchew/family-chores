// Push notification tests: token registration, event routing, privacy, dead-token cleanup and
// the FCM HTTP v1 sender (ADR 0028). Permanent. Run by `npm test`.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import type { Context } from 'hono';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { createApp } from '../../../src/worker';
import type { AppContext } from '../../../src/worker/bindings';
import type { Mailer } from '../../../src/worker/services/mailer';
import { notifyBatchApproved, runPushInBackground } from '../../../src/worker/services/notify';
import { upsertPushToken } from '../../../src/worker/repositories/pushTokens';
import {
  ANDROID_PUSH_CHANNEL_ID,
  createFcmPushSender,
  resetPushCaches,
  type PushMessage,
  type PushSender,
  type PushSendOutcome,
} from '../../../src/worker/services/push';
import { addDevice, resetAuthTables, signedIn, type Caller } from '../../helpers';

// One recorded push sent by the fake PushSender during a route test.
interface SentPush {
  token: string;
  message: PushMessage;
}

const silentMailer: Mailer = {
  async sendLoginCode() {},
  async sendAndroidRelease() {},
};

// Builds a fresh app wired to a recording PushSender whose per-token outcomes can be overridden.
function createPushTestHarness() {
  const sent: SentPush[] = [];
  const outcomes = new Map<string, PushSendOutcome>();
  const sender: PushSender = {
    async send(token, message) {
      sent.push({ token, message });
      return outcomes.get(token) ?? 'sent';
    },
  };
  const testApp = createApp(silentMailer, sender);

  async function req(
    method: string,
    path: string,
    opts: { as?: Pick<Caller, 'cookie'>; body?: unknown } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { Origin: 'http://localhost' };
    if (opts.as) headers.Cookie = opts.as.cookie;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const ctx = createExecutionContext();
    const res = await testApp.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return res;
  }

  return { sent, outcomes, req };
}

/** Wraps base64 PKCS#8 text in PEM markers without embedding a literal private-key header for gitleaks. */
function wrapTestPkcs8Pem(body: string): string {
  const begin = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
  const end = ['-----END', 'PRIVATE KEY-----'].join(' ');
  return `${begin}\n${body}\n${end}`;
}

/** Generates a real PKCS#8 RSA private key PEM for testing RS256 JWT signing in Web Crypto. */
async function generateTestPrivateKeyPem(): Promise<string> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const exported = (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer;
  const pkcs8 = new Uint8Array(exported);
  let binary = '';
  for (let i = 0; i < pkcs8.length; i += 1) binary += String.fromCharCode(pkcs8[i] ?? 0);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join('\n') ?? b64;
  return wrapTestPkcs8Pem(lines);
}

describe('push token registration and lifecycle', () => {
  beforeEach(async () => {
    await resetAuthTables();
  });

  it('validates push token shape on PUT and DELETE', async () => {
    const { req } = createPushTestHarness();
    const kid = await signedIn('kid', 'Maya');

    expect((await req('PUT', '/api/me/push-token', { as: kid, body: {} })).status).toBe(400);
    expect(
      (await req('PUT', '/api/me/push-token', { as: kid, body: { token: 'short' } })).status,
    ).toBe(400);
    expect(
      (await req('PUT', '/api/me/push-token', { as: kid, body: { token: 'has space token' } }))
        .status,
    ).toBe(400);
    expect(
      (await req('PUT', '/api/me/push-token', { as: kid, body: { token: 'fcm-token-maya-001' } }))
        .status,
    ).toBe(200);
    expect(
      (await req('DELETE', '/api/me/push-token', { as: kid, body: { token: 'bad' } })).status,
    ).toBe(400);
    expect((await req('DELETE', '/api/me/push-token', { as: kid })).status).toBe(200);
  });

  it('replaces rotated tokens on the same session and caps total tokens per user', async () => {
    const { req } = createPushTestHarness();
    const kid = await signedIn('kid', 'Maya');

    // Registering a new token on the same session replaces the old one (FCM token rotation).
    expect(
      (await req('PUT', '/api/me/push-token', { as: kid, body: { token: 'fcm-rotated-001' } }))
        .status,
    ).toBe(200);
    expect(
      (await req('PUT', '/api/me/push-token', { as: kid, body: { token: 'fcm-rotated-002' } }))
        .status,
    ).toBe(200);
    const sameSessionRows = await env.DB.prepare('SELECT token FROM push_tokens WHERE user_id = ?')
      .bind(kid.id)
      .all<{ token: string }>();
    expect(sameSessionRows.results.map((r) => r.token)).toEqual(['fcm-rotated-002']);

    // Across many devices, total stored tokens per user stay capped at 10.
    for (let i = 0; i < 12; i += 1) {
      const dev = await addDevice(kid.id);
      const res = await req('PUT', '/api/me/push-token', {
        as: dev,
        body: { token: `fcm-cap-token-${String(i).padStart(3, '0')}` },
      });
      expect(res.status).toBe(200);
    }
    const cappedRows = await env.DB.prepare('SELECT token FROM push_tokens WHERE user_id = ?')
      .bind(kid.id)
      .all<{ token: string }>();
    expect(cappedRows.results.length).toBeLessThanOrEqual(10);
  });

  it('reassigns a shared phone token to whoever signed in last', async () => {
    const { sent, req } = createPushTestHarness();
    const parent = await signedIn('parent', 'Alex');
    const maya = await signedIn('kid', 'Maya');
    const leo = await signedIn('kid', 'Leo');
    const sharedToken = 'fcm-shared-phone-001';

    await req('PUT', '/api/me/push-token', { as: maya, body: { token: sharedToken } });
    await req('PUT', '/api/me/push-token', { as: leo, body: { token: sharedToken } });

    // Adjusting Maya should NOT ping the phone now owned by Leo.
    await req('POST', `/api/admin/kids/${maya.id}/adjustments`, {
      as: parent,
      body: { clientId: 'adj-shared-1', direction: 'add', amountCents: 100, reason: 'Bonus' },
    });
    expect(sent).toHaveLength(0);

    // Adjusting Leo DOES ping that phone.
    await req('POST', `/api/admin/kids/${leo.id}/adjustments`, {
      as: parent,
      body: { clientId: 'adj-shared-2', direction: 'add', amountCents: 100, reason: 'Bonus' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe(sharedToken);
  });

  it('stops pushes on logout, device revocation, deactivation, and DELETE scoped to session', async () => {
    const { sent, req } = createPushTestHarness();
    const parent = await signedIn('parent', 'Alex');
    const kid = await signedIn('kid', 'Maya');
    const secondDevice = await addDevice(kid.id);

    await req('PUT', '/api/me/push-token', { as: kid, body: { token: 'fcm-device-one-001' } });
    await req('PUT', '/api/me/push-token', {
      as: secondDevice,
      body: { token: 'fcm-device-two-002' },
    });

    // Device 1 calling DELETE cannot remove device 2's token.
    await req('DELETE', '/api/me/push-token', { as: kid, body: { token: 'fcm-device-two-002' } });
    await req('POST', `/api/admin/kids/${kid.id}/adjustments`, {
      as: parent,
      body: { clientId: 'adj-life-1', direction: 'add', amountCents: 50, reason: 'Check' },
    });
    expect(sent.map((s) => s.token).sort()).toEqual(['fcm-device-one-001', 'fcm-device-two-002']);

    // Logging out device 1 removes its token; only device 2 still receives pushes.
    sent.length = 0;
    await req('POST', '/api/me/logout', { as: kid });
    await req('POST', `/api/admin/kids/${kid.id}/adjustments`, {
      as: parent,
      body: { clientId: 'adj-life-2', direction: 'add', amountCents: 50, reason: 'After logout' },
    });
    expect(sent.map((s) => s.token)).toEqual(['fcm-device-two-002']);

    // Parent revoking device 2 stops pushes immediately.
    sent.length = 0;
    await req('DELETE', `/api/admin/people/${kid.id}/sessions/${secondDevice.sessionId}`, {
      as: parent,
    });
    await req('POST', `/api/admin/kids/${kid.id}/adjustments`, {
      as: parent,
      body: { clientId: 'adj-life-3', direction: 'add', amountCents: 50, reason: 'After revoke' },
    });
    expect(sent).toHaveLength(0);
  });

  it('auto-deletes unregistered tokens reported by FCM', async () => {
    const { sent, outcomes, req } = createPushTestHarness();
    const parent = await signedIn('parent', 'Alex');
    const kid = await signedIn('kid', 'Maya');
    outcomes.set('fcm-dead-token-001', 'unregistered');

    await req('PUT', '/api/me/push-token', { as: kid, body: { token: 'fcm-dead-token-001' } });
    await req('POST', `/api/admin/kids/${kid.id}/adjustments`, {
      as: parent,
      body: { clientId: 'adj-dead-1', direction: 'add', amountCents: 100, reason: 'First' },
    });
    expect(sent).toHaveLength(1);

    // Second event does not retry the deleted token.
    sent.length = 0;
    await req('POST', `/api/admin/kids/${kid.id}/adjustments`, {
      as: parent,
      body: { clientId: 'adj-dead-2', direction: 'add', amountCents: 100, reason: 'Second' },
    });
    expect(sent).toHaveLength(0);
  });
});

describe('household notification events', () => {
  beforeEach(async () => {
    await resetAuthTables();
  });

  it('notifies parents on chore submit (not on replay, not self on View as kid) and kid on decision', async () => {
    const { sent, req } = createPushTestHarness();
    const parentA = await signedIn('parent', 'Alex');
    const parentB = await signedIn('parent', 'Morgan');
    const kid = await signedIn('kid', 'Leo');

    await req('PUT', '/api/me/push-token', { as: parentA, body: { token: 'fcm-parent-a-001' } });
    await req('PUT', '/api/me/push-token', { as: parentB, body: { token: 'fcm-parent-b-001' } });
    await req('PUT', '/api/me/push-token', { as: kid, body: { token: 'fcm-kid-leo-001' } });

    // Create a repeatable daily chore so we can test both approve and reject.
    await req('POST', '/api/admin/chores', {
      as: parentA,
      body: {
        title: 'Take out trash',
        description: '',
        valueCents: 150,
        maxPerPeriod: 3,
        kidIds: [kid.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    const listRes = await req('GET', '/api/me/chores', { as: kid });
    const occId = ((await listRes.json()) as { chores: { id: number }[] }).chores[0]!.id;

    // 1. Kid submits chore -> both parents notified.
    const subRes = await req('POST', `/api/me/chores/${occId}/submit`, {
      as: kid,
      body: { clientId: 'push-chore-001' },
    });
    const subId = ((await subRes.json()) as { id: number }).id;
    expect(sent.map((s) => s.token).sort()).toEqual(['fcm-parent-a-001', 'fcm-parent-b-001']);
    expect(sent[0]?.message.title).toBe('Leo finished a chore');
    expect(sent[0]?.message.body).toContain('Take out trash');
    expect(sent[0]?.message.body).toContain('$1.50');

    // Replay does NOT notify again.
    sent.length = 0;
    await req('POST', `/api/me/chores/${occId}/submit`, {
      as: kid,
      body: { clientId: 'push-chore-001' },
    });
    expect(sent).toHaveLength(0);

    // 2. Parent A approves -> kid notified with payout.
    await req('POST', `/api/admin/submissions/${subId}/approve`, { as: parentA, body: {} });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe('fcm-kid-leo-001');
    expect(sent[0]?.message.title).toBe('Chore approved');
    expect(sent[0]?.message.body).toContain('+$1.50');

    // 3. Parent A submits for kid via View as kid -> only parent B notified (not parent A).
    sent.length = 0;
    const previewSubRes = await req('POST', `/api/admin/kids/${kid.id}/chores/${occId}/submit`, {
      as: parentA,
      body: { clientId: 'push-chore-002' },
    });
    const previewSubId = ((await previewSubRes.json()) as { id: number }).id;
    expect(sent.map((s) => s.token)).toEqual(['fcm-parent-b-001']);

    // 4. Parent B rejects with a note -> kid notified with note.
    sent.length = 0;
    await req('POST', `/api/admin/submissions/${previewSubId}/reject`, {
      as: parentB,
      body: { comment: 'Forgot the recycling bin' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe('fcm-kid-leo-001');
    expect(sent[0]?.message.title).toBe('Chore not approved');
    expect(sent[0]?.message.body).toContain('Forgot the recycling bin');
  });

  it('notifies on reward requests, approvals, refusals and money adjustments', async () => {
    const { sent, req } = createPushTestHarness();
    const parent = await signedIn('parent', 'Alex');
    const kid = await signedIn('kid', 'Maya');

    await req('PUT', '/api/me/push-token', { as: parent, body: { token: 'fcm-parent-001' } });
    await req('PUT', '/api/me/push-token', { as: kid, body: { token: 'fcm-kid-maya-001' } });

    // Parent adds money -> kid notified (and replay does not duplicate).
    await req('POST', `/api/admin/kids/${kid.id}/adjustments`, {
      as: parent,
      body: {
        clientId: 'adj-push-001',
        direction: 'add',
        amountCents: 1000,
        reason: 'Birthday gift',
      },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe('fcm-kid-maya-001');
    expect(sent[0]?.message.title).toBe('Money added');
    expect(sent[0]?.message.body).toContain('+$10.00');
    expect(sent[0]?.message.body).toContain('Birthday gift');

    sent.length = 0;
    await req('POST', `/api/admin/kids/${kid.id}/adjustments`, {
      as: parent,
      body: {
        clientId: 'adj-push-001',
        direction: 'add',
        amountCents: 1000,
        reason: 'Birthday gift',
      },
    });
    expect(sent).toHaveLength(0);

    // Parent deducts money -> kid notified.
    await req('POST', `/api/admin/kids/${kid.id}/adjustments`, {
      as: parent,
      body: {
        clientId: 'adj-push-002',
        direction: 'deduct',
        amountCents: 200,
        reason: 'Lost library book',
      },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.message.title).toBe('Money deducted');
    expect(sent[0]?.message.body).toContain('-$2.00');

    // Create a reward.
    const rewardRes = await req('POST', '/api/admin/rewards', {
      as: parent,
      body: { title: 'Ice cream', priceCents: 300, dailyLimit: 5, kidIds: [kid.id] },
    });
    const rewardId = ((await rewardRes.json()) as { id: number }).id;

    // Kid requests reward -> parent notified.
    sent.length = 0;
    const reqRes = await req('POST', `/api/me/rewards/${rewardId}/request`, {
      as: kid,
      body: { clientId: 'buy-push-001' },
    });
    const redId1 = ((await reqRes.json()) as { id: number }).id;
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe('fcm-parent-001');
    expect(sent[0]?.message.title).toBe('Maya wants a reward');
    expect(sent[0]?.message.body).toContain('Ice cream');
    expect(sent[0]?.message.body).toContain('$3.00');

    // Parent approves reward -> kid notified.
    sent.length = 0;
    await req('POST', `/api/admin/redemptions/${redId1}/approve`, { as: parent, body: {} });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe('fcm-kid-maya-001');
    expect(sent[0]?.message.title).toBe('Reward approved');

    // Second request -> parent refuses -> kid notified with reason.
    const reqRes2 = await req('POST', `/api/me/rewards/${rewardId}/request`, {
      as: kid,
      body: { clientId: 'buy-push-002' },
    });
    const redId2 = ((await reqRes2.json()) as { id: number }).id;
    sent.length = 0;
    await req('POST', `/api/admin/redemptions/${redId2}/reject`, {
      as: parent,
      body: { comment: 'Too close to dinner' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe('fcm-kid-maya-001');
    expect(sent[0]?.message.title).toBe('Reward refused');
    expect(sent[0]?.message.body).toContain('Too close to dinner');
  });

  it('notifies appropriately on pending, approved, refused and auto-approved transfers', async () => {
    const { sent, req } = createPushTestHarness();
    const parent = await signedIn('parent', 'Alex');
    const maya = await signedIn('kid', 'Maya');
    const leo = await signedIn('kid', 'Leo');

    await req('PUT', '/api/me/push-token', { as: parent, body: { token: 'fcm-parent-001' } });
    await req('PUT', '/api/me/push-token', { as: maya, body: { token: 'fcm-maya-001' } });
    await req('PUT', '/api/me/push-token', { as: leo, body: { token: 'fcm-leo-001' } });

    // Fund Maya so he can send transfers.
    await req('POST', `/api/admin/kids/${maya.id}/adjustments`, {
      as: parent,
      body: { clientId: 'fund-maya-001', direction: 'add', amountCents: 1000, reason: 'Seed' },
    });

    // 1. Transfer needing approval -> parent notified only.
    sent.length = 0;
    const tx1Res = await req('POST', '/api/me/transfers', {
      as: maya,
      body: {
        toKidId: leo.id,
        amountCents: 200,
        comment: 'For snacks',
        clientId: 'tx-push-001',
      },
    });
    const tx1Id = ((await tx1Res.json()) as { id: number }).id;
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe('fcm-parent-001');
    expect(sent[0]?.message.title).toBe('Maya wants to send $2.00');

    // 2. Parent approves -> BOTH sender and recipient notified.
    sent.length = 0;
    await req('POST', `/api/admin/transfers/${tx1Id}/approve`, { as: parent, body: {} });
    expect(sent.map((s) => s.token).sort()).toEqual(['fcm-leo-001', 'fcm-maya-001']);
    const senderAlert = sent.find((s) => s.token === 'fcm-maya-001');
    const recipientAlert = sent.find((s) => s.token === 'fcm-leo-001');
    expect(senderAlert?.message.title).toBe('Transfer approved');
    expect(recipientAlert?.message.title).toBe('Maya sent you $2.00');
    expect(recipientAlert?.message.body).toBe('For snacks');

    // 3. Pending transfer rejected -> SENDER ONLY notified (sibling privacy).
    const tx2Res = await req('POST', '/api/me/transfers', {
      as: maya,
      body: { toKidId: leo.id, amountCents: 100, clientId: 'tx-push-002' },
    });
    const tx2Id = ((await tx2Res.json()) as { id: number }).id;
    sent.length = 0;
    await req('POST', `/api/admin/transfers/${tx2Id}/reject`, {
      as: parent,
      body: { comment: 'Save it for later' },
    });
    expect(sent.map((s) => s.token)).toEqual(['fcm-maya-001']);
    expect(sent[0]?.message.title).toBe('Transfer refused');
    expect(sent[0]?.message.body).toContain('Save it for later');

    // 4. Turn on "Send money without approval" -> recipient AND parent notified immediately.
    const settingsRes = await req('PATCH', '/api/admin/settings', {
      as: parent,
      body: { autoApproveTransfers: true },
    });
    expect(settingsRes.status).toBe(200);
    sent.length = 0;
    await req('POST', '/api/me/transfers', {
      as: maya,
      body: { toKidId: leo.id, amountCents: 150, comment: 'Thanks!', clientId: 'tx-push-003' },
    });
    expect(sent.map((s) => s.token).sort()).toEqual(['fcm-leo-001', 'fcm-parent-001']);
    expect(sent.find((s) => s.token === 'fcm-leo-001')?.message.title).toBe('Maya sent you $1.50');
    expect(sent.find((s) => s.token === 'fcm-parent-001')?.message.title).toBe(
      'Maya sent $1.50 to Leo',
    );
  });
});

describe('createFcmPushSender', () => {
  beforeEach(() => {
    resetPushCaches();
  });

  it('signs a service-account JWT, caches the OAuth token, sends FCM HTTP v1 and detects UNREGISTERED', async () => {
    const privateKey = await generateTestPrivateKeyPem();
    const saJson = JSON.stringify({
      project_id: 'family-chores-test',
      client_email: 'fcm@family-chores-test.iam.gserviceaccount.com',
      private_key: privateKey,
    });

    const requests: Array<{ url: string; init?: RequestInit }> = [];
    let fcmCount = 0;
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requests.push({ url, init });
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'oauth-token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      fcmCount += 1;
      if (fcmCount === 1) {
        return new Response(JSON.stringify({ name: 'projects/family-chores-test/messages/1' }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({
          error: {
            code: 404,
            message: 'Requested entity was not found.',
            details: [
              {
                '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
                errorCode: 'UNREGISTERED',
              },
            ],
          },
        }),
        { status: 404 },
      );
    };

    const sender = createFcmPushSender(saJson, fakeFetch, () => 1_700_000_000_000);
    const first = await sender.send('device-token-a', {
      title: 'Chore approved',
      body: 'Trash · +$1.00',
      data: { type: 'chore_approved', target: 'home' },
    });
    const second = await sender.send('device-token-dead', {
      title: 'Reward approved',
      body: 'Ice cream',
    });

    expect(first).toBe('sent');
    expect(second).toBe('unregistered');
    // Only ONE OAuth exchange happened for two FCM sends because the token was cached.
    expect(requests.filter((r) => r.url === 'https://oauth2.googleapis.com/token')).toHaveLength(1);
    const fcmReqs = requests.filter((r) =>
      r.url.startsWith('https://fcm.googleapis.com/v1/projects/family-chores-test/messages:send'),
    );
    expect(fcmReqs).toHaveLength(2);
    const payload = JSON.parse(String(fcmReqs[0]?.init?.body)) as {
      message: {
        token: string;
        notification: { title: string; body: string };
        android: { priority: string; notification: { channel_id: string } };
      };
    };
    expect(payload.message.token).toBe('device-token-a');
    expect(payload.message.notification).toEqual({
      title: 'Chore approved',
      body: 'Trash · +$1.00',
    });
    expect(payload.message.android.priority).toBe('high');
    expect(payload.message.android.notification.channel_id).toBe(ANDROID_PUSH_CHANNEL_ID);
  });

  it('falls back to a no-op sender when the secret is unset', async () => {
    const sender = createFcmPushSender(undefined);
    expect(await sender.send('any-token-value', { title: 'Hi', body: 'Test' })).toBe('sent');
  });

  it('coalesces concurrent cold-start OAuth exchanges and passes timeout signals', async () => {
    const privateKey = await generateTestPrivateKeyPem();
    const saJson = JSON.stringify({
      project_id: 'family-chores-test',
      client_email: 'fcm@family-chores-test.iam.gserviceaccount.com',
      private_key: privateKey,
    });

    let oauthCalls = 0;
    let fcmCalls = 0;
    const signals: Array<AbortSignal | null | undefined> = [];
    let releaseOAuth!: () => void;
    const oauthGate = new Promise<void>((resolve) => {
      releaseOAuth = resolve;
    });

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      signals.push(init?.signal);
      if (url === 'https://oauth2.googleapis.com/token') {
        oauthCalls += 1;
        await oauthGate;
        return new Response(
          JSON.stringify({ access_token: 'shared-oauth-token', expires_in: 3600 }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      fcmCalls += 1;
      return new Response(
        JSON.stringify({ name: `projects/family-chores-test/messages/${fcmCalls}` }),
        {
          status: 200,
        },
      );
    };

    const sender = createFcmPushSender(saJson, fakeFetch, () => 1_700_000_000_000);
    const pending = Promise.all([
      sender.send('token-1', { title: 'One', body: 'A' }),
      sender.send('token-2', { title: 'Two', body: 'B' }),
      sender.send('token-3', { title: 'Three', body: 'C' }),
    ]);
    // Release the single OAuth exchange after all three sends have started.
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseOAuth();

    expect(await pending).toEqual(['sent', 'sent', 'sent']);
    expect(oauthCalls).toBe(1);
    expect(fcmCalls).toBe(3);
    expect(signals).toHaveLength(4);
    for (const signal of signals) {
      expect(signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('does not collide in key/token cache when rotating to a same-length RSA key', async () => {
    const keyA = await generateTestPrivateKeyPem();
    const keyB = await generateTestPrivateKeyPem();
    expect(keyA).not.toBe(keyB);

    const assertions: string[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        const params = new URLSearchParams(String(init?.body ?? ''));
        assertions.push(params.get('assertion') ?? '');
        return new Response(
          JSON.stringify({ access_token: `token-${assertions.length}`, expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ name: 'projects/family-chores-test/messages/1' }), {
        status: 200,
      });
    };

    const now = () => 1_700_000_000_000;
    const senderA = createFcmPushSender(
      JSON.stringify({
        project_id: 'family-chores-test',
        client_email: 'fcm@family-chores-test.iam.gserviceaccount.com',
        private_key: keyA,
      }),
      fakeFetch,
      now,
    );
    const senderB = createFcmPushSender(
      JSON.stringify({
        project_id: 'family-chores-test',
        client_email: 'fcm@family-chores-test.iam.gserviceaccount.com',
        private_key: keyB,
      }),
      fakeFetch,
      now,
    );

    expect(await senderA.send('device-1', { title: 'A', body: '1' })).toBe('sent');
    expect(await senderB.send('device-1', { title: 'B', body: '2' })).toBe('sent');

    // Both keys signed distinct JWTs and minted separate OAuth tokens despite sharing client_email.
    expect(assertions).toHaveLength(2);
    expect(assertions[0]).not.toBe(assertions[1]);
  });

  it('defers parsing FCM_SERVICE_ACCOUNT_JSON until a push is actually sent', () => {
    const originalParse = JSON.parse;
    let parseCalls = 0;
    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
      parseCalls += 1;
      return originalParse(...args);
    }) as typeof JSON.parse;
    try {
      createFcmPushSender('{"project_id":"p","client_email":"e","private_key":"PRIVATE KEY"}');
      expect(parseCalls).toBe(0);
    } finally {
      JSON.parse = originalParse;
    }
  });
});

describe('createFcmPushSender failures and edge cases', () => {
  const OAUTH_URL = 'https://oauth2.googleapis.com/token';
  const message: PushMessage = { title: 'Hi', body: 'Test' };

  let errorSpy: MockInstance<typeof console.error>;
  let pem: string;

  // One key for the whole block: generating a 2048-bit RSA key is the slow part of each test.
  beforeAll(async () => {
    pem = await generateTestPrivateKeyPem();
  });

  beforeEach(() => {
    resetPushCaches();
    // The sender logs every failure it swallows. Keep the test output clean and assert on it.
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  function serviceAccountJson(over: Record<string, unknown> = {}): string {
    return JSON.stringify({
      project_id: 'family-chores-test',
      client_email: 'fcm@family-chores-test.iam.gserviceaccount.com',
      private_key: pem,
      ...over,
    });
  }

  // A scripted Google: one reply for the OAuth endpoint and one for FCM, each replaceable per call.
  function scriptedFetch(script: {
    oauth?: (call: number) => Response | undefined | Promise<Response>;
    fcm?: (call: number) => Response | undefined | Promise<Response>;
  }) {
    const calls = { oauth: 0, fcm: 0, bearer: [] as string[] };
    const fetchFn: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === OAUTH_URL) {
        calls.oauth += 1;
        return (
          script.oauth?.(calls.oauth) ??
          new Response(JSON.stringify({ access_token: `token-${calls.oauth}`, expires_in: 3600 }))
        );
      }
      calls.fcm += 1;
      const auth = new Headers(init?.headers).get('Authorization');
      calls.bearer.push(auth ?? '');
      return script.fcm?.(calls.fcm) ?? new Response('{}', { status: 200 });
    };
    return { fetchFn, calls };
  }

  it('does not send, and reports sent, when the secret is not valid JSON', async () => {
    const { fetchFn, calls } = scriptedFetch({});
    const sender = createFcmPushSender('not json at all', fetchFn);
    expect(await sender.send('token-1', message)).toBe('sent');
    expect(calls.oauth + calls.fcm).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith(
      'FCM_SERVICE_ACCOUNT_JSON is not valid JSON',
      expect.anything(),
    );
  });

  it.each([
    ['a project id', { project_id: '' }],
    ['a project id of the wrong type', { project_id: 7 }],
    ['a client email', { client_email: '' }],
    ['a private key', { private_key: 'not a key' }],
    ['a private key of the wrong type', { private_key: null }],
  ])('does not send when the secret has no %s', async (_label, over) => {
    const { fetchFn, calls } = scriptedFetch({});
    const sender = createFcmPushSender(serviceAccountJson(over), fetchFn);
    expect(await sender.send('token-1', message)).toBe('sent');
    expect(calls.oauth + calls.fcm).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith('FCM_SERVICE_ACCOUNT_JSON is missing required fields');
  });

  it('reads the same secret once, however many pushes are sent', async () => {
    const { fetchFn } = scriptedFetch({});
    const sender = createFcmPushSender('{ broken', fetchFn);
    await sender.send('token-1', message);
    await sender.send('token-2', message);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('reads a changed secret again', async () => {
    const { fetchFn } = scriptedFetch({});
    await createFcmPushSender('{ broken', fetchFn).send('token-1', message);
    await createFcmPushSender('{ also broken', fetchFn).send('token-1', message);
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  it('fails the push, and tries Google again next time, when the token exchange is refused', async () => {
    const { fetchFn, calls } = scriptedFetch({
      oauth: (n) => (n === 1 ? new Response('invalid_grant', { status: 400 }) : undefined),
    });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => 1_700_000_000_000);

    expect(await sender.send('token-1', message)).toBe('failed');
    expect(calls.fcm).toBe(0);
    expect(errorSpy.mock.calls.flat().join(' ')).toContain('FCM OAuth token exchange failed (400)');

    // The failed exchange is not remembered: the next push asks Google again and works.
    expect(await sender.send('token-1', message)).toBe('sent');
    expect(calls.oauth).toBe(2);
    expect(calls.bearer).toEqual(['Bearer token-2']);
  });

  it('fails the push when Google answers with no access token', async () => {
    const { fetchFn, calls } = scriptedFetch({
      oauth: () => new Response(JSON.stringify({ expires_in: 3600 })),
    });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn);
    expect(await sender.send('token-1', message)).toBe('failed');
    expect(calls.fcm).toBe(0);
    expect(errorSpy.mock.calls.flat().join(' ')).toContain('missing access_token');
  });

  it('fails the push when the token exchange cannot be reached', async () => {
    const { fetchFn, calls } = scriptedFetch({
      oauth: () => {
        throw new TypeError('network down');
      },
    });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn);
    expect(await sender.send('token-1', message)).toBe('failed');
    expect(calls.fcm).toBe(0);
  });

  it('fails the push, and forgets the key, when the private key cannot be imported', async () => {
    const { fetchFn, calls } = scriptedFetch({});
    const badKey = wrapTestPkcs8Pem('AAAA');
    const sender = createFcmPushSender(serviceAccountJson({ private_key: badKey }), fetchFn);
    expect(await sender.send('token-1', message)).toBe('failed');
    expect(await sender.send('token-2', message)).toBe('failed');
    expect(calls.oauth + calls.fcm).toBe(0);
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  it('assumes a one hour token when Google does not say how long it lasts', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchFn, calls } = scriptedFetch({
      oauth: (n) => new Response(JSON.stringify({ access_token: `token-${n}` })),
    });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => nowMs);

    await sender.send('token-1', message);
    // 58 minutes later the cached token is still good (it is renewed one minute early).
    nowMs += 58 * 60_000;
    await sender.send('token-1', message);
    expect(calls.oauth).toBe(1);

    // 59 minutes and 30 seconds in, it is inside the one-minute margin, so a new one is fetched.
    nowMs += 90_000;
    await sender.send('token-1', message);
    expect(calls.oauth).toBe(2);
    expect(calls.bearer).toEqual(['Bearer token-1', 'Bearer token-1', 'Bearer token-2']);
  });

  it('renews a token that Google said lasts only two minutes after one minute', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchFn, calls } = scriptedFetch({
      oauth: (n) => new Response(JSON.stringify({ access_token: `short-${n}`, expires_in: 120 })),
    });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => nowMs);

    await sender.send('token-1', message);
    nowMs += 30_000;
    await sender.send('token-1', message);
    expect(calls.oauth).toBe(1);
    nowMs += 31_000;
    await sender.send('token-1', message);
    expect(calls.oauth).toBe(2);
  });

  it('throws away a token Google rejects with 401 and mints a new one for the next push', async () => {
    const { fetchFn, calls } = scriptedFetch({
      fcm: (n) =>
        n === 1
          ? new Response(
              '{"error":{"message":"Request had invalid authentication credentials."}}',
              {
                status: 401,
              },
            )
          : new Response('{}', { status: 200 }),
    });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => 1_700_000_000_000);

    expect(await sender.send('token-1', message)).toBe('failed');
    expect(await sender.send('token-1', message)).toBe('sent');
    expect(calls.oauth).toBe(2);
    expect(calls.bearer).toEqual(['Bearer token-1', 'Bearer token-2']);
  });

  it('keeps the token when FCM fails for another reason', async () => {
    const { fetchFn, calls } = scriptedFetch({ fcm: () => new Response('boom', { status: 500 }) });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => 1_700_000_000_000);
    expect(await sender.send('token-1', message)).toBe('failed');
    expect(await sender.send('token-1', message)).toBe('failed');
    expect(calls.oauth).toBe(1);
    expect(errorSpy.mock.calls.flat().join(' ')).toContain('FCM send failed (500): boom');
  });

  it.each([
    ['404 with a plain text body', 404, 'Not Found', 'unregistered'],
    [
      '400 naming an invalid registration token',
      400,
      JSON.stringify({
        error: { message: 'The registration token is not a valid FCM registration token' },
      }),
      'unregistered',
    ],
    [
      '400 naming an invalid registration token in capitals',
      400,
      JSON.stringify({ error: { message: 'NOT A VALID FCM REGISTRATION TOKEN' } }),
      'unregistered',
    ],
    [
      '403 naming UNREGISTERED in its details',
      403,
      JSON.stringify({
        error: { details: [{ errorCode: 'INVALID' }, { errorCode: 'UNREGISTERED' }] },
      }),
      'unregistered',
    ],
    [
      '400 with another message',
      400,
      JSON.stringify({ error: { message: 'Invalid JSON payload received.' } }),
      'failed',
    ],
    [
      '500 repeating the invalid token wording',
      500,
      JSON.stringify({ error: { message: 'not a valid fcm registration token' } }),
      'failed',
    ],
    [
      '400 with details that are not UNREGISTERED',
      400,
      JSON.stringify({ error: { details: [{}] } }),
      'failed',
    ],
    [
      '400 with an error that has no message or details',
      400,
      JSON.stringify({ error: {} }),
      'failed',
    ],
    ['400 with a body that has no error', 400, '{}', 'failed'],
    ['400 with a plain text body', 400, 'Bad Request', 'failed'],
    ['429 with an empty body', 429, '', 'failed'],
  ])('reads a %s as %s', async (_label, status, body, outcome) => {
    const { fetchFn } = scriptedFetch({ fcm: () => new Response(body, { status }) });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => 1_700_000_000_000);
    expect(await sender.send('token-1', message)).toBe(outcome);
  });

  it('only logs a failure, not a dead token', async () => {
    const { fetchFn } = scriptedFetch({ fcm: () => new Response('Not Found', { status: 404 }) });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => 1_700_000_000_000);
    expect(await sender.send('token-1', message)).toBe('unregistered');
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('fails the push when FCM cannot be reached', async () => {
    const { fetchFn } = scriptedFetch({
      fcm: () => {
        throw new TypeError('network down');
      },
    });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => 1_700_000_000_000);
    expect(await sender.send('token-1', message)).toBe('failed');
    expect(errorSpy).toHaveBeenCalledWith('FCM send threw', expect.any(TypeError));
  });

  it('copes with a failure body that cannot be read', async () => {
    const unreadable = new Response('x', { status: 500 });
    vi.spyOn(unreadable, 'text').mockRejectedValue(new Error('stream broke'));
    const { fetchFn } = scriptedFetch({ fcm: () => unreadable });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => 1_700_000_000_000);
    expect(await sender.send('token-1', message)).toBe('failed');
  });

  it('copes with an OAuth refusal whose body cannot be read', async () => {
    const unreadable = new Response('x', { status: 503 });
    vi.spyOn(unreadable, 'text').mockRejectedValue(new Error('stream broke'));
    const { fetchFn } = scriptedFetch({ oauth: () => unreadable });
    const sender = createFcmPushSender(serviceAccountJson(), fetchFn, () => 1_700_000_000_000);
    expect(await sender.send('token-1', message)).toBe('failed');
    expect(errorSpy.mock.calls.flat().join(' ')).toContain('FCM OAuth token exchange failed (503)');
  });

  it('sends the data and message for the device it was asked about', async () => {
    const bodies: unknown[] = [];
    const { fetchFn } = scriptedFetch({
      fcm: () => new Response('{}', { status: 200 }),
    });
    const spyFetch: typeof fetch = async (input, init) => {
      if (init?.body && typeof init.body === 'string') bodies.push(JSON.parse(init.body));
      return fetchFn(input, init);
    };
    const sender = createFcmPushSender(serviceAccountJson(), spyFetch, () => 1_700_000_000_000);
    await sender.send('device-9', { title: 'T', body: 'B', data: { type: 'x', target: 'home' } });
    expect(bodies).toEqual([
      {
        message: {
          token: 'device-9',
          notification: { title: 'T', body: 'B' },
          data: { type: 'x', target: 'home' },
          android: { priority: 'high', notification: { channel_id: ANDROID_PUSH_CHANNEL_ID } },
        },
      },
    ]);
  });
});

describe('notifyBatchApproved', () => {
  beforeEach(async () => {
    await resetAuthTables();
  });

  // Registers a live token for a signed-in kid, as the push-token route does.
  async function withToken(kid: Caller, token: string): Promise<void> {
    await upsertPushToken(env.DB, {
      token,
      userId: kid.id,
      sessionHash: kid.sessionId,
      now: Math.floor(Date.now() / 1000),
    });
  }

  function recorder() {
    const sent: SentPush[] = [];
    const outcomes = new Map<string, PushSendOutcome>();
    const sender: PushSender = {
      async send(token, message) {
        sent.push({ token, message });
        return outcomes.get(token) ?? 'sent';
      },
    };
    return { sent, outcomes, sender };
  }

  const summary = (
    kidId: number,
    over: Partial<Parameters<typeof notifyBatchApproved>[2][0]> = {},
  ) => ({
    kidId,
    count: 1,
    earnedCents: 0,
    spentCents: 0,
    autoSavedCents: 0,
    ...over,
  });

  it('sends one summary per kid, in singular and plural, with only the amounts that apply', async () => {
    const { sent, sender } = recorder();
    const maya = await signedIn('kid', 'Maya');
    const leo = await signedIn('kid', 'Leo');
    await withToken(maya, 'fcm-maya-001');
    await withToken(leo, 'fcm-leo-001');

    await notifyBatchApproved(env.DB, sender, [
      summary(maya.id, { count: 1, earnedCents: 150 }),
      summary(leo.id, { count: 3, earnedCents: 200, spentCents: 50, autoSavedCents: 75 }),
    ]);

    const byToken = new Map(sent.map((s) => [s.token, s.message]));
    expect(byToken.get('fcm-maya-001')).toMatchObject({
      title: '1 item approved',
      body: '+$1.50 earned',
      data: { type: 'batch_approved', target: 'home' },
    });
    expect(byToken.get('fcm-leo-001')).toMatchObject({
      title: '3 items approved',
      body: '+$2.00 earned · -$0.50 spent · $0.75 auto-saved',
    });
    expect(sent).toHaveLength(2);
  });

  it('says the balance is updated when no amount applies', async () => {
    const { sent, sender } = recorder();
    const maya = await signedIn('kid', 'Maya');
    await withToken(maya, 'fcm-maya-001');
    await notifyBatchApproved(env.DB, sender, [summary(maya.id, { count: 2 })]);
    expect(sent[0]?.message).toMatchObject({
      title: '2 items approved',
      body: 'Your balance is updated',
    });
  });

  it('skips a kid with nothing approved and a kid with no live device', async () => {
    const { sent, sender } = recorder();
    const maya = await signedIn('kid', 'Maya');
    const leo = await signedIn('kid', 'Leo');
    await withToken(maya, 'fcm-maya-001');
    await notifyBatchApproved(env.DB, sender, [
      summary(maya.id, { count: 0, earnedCents: 100 }),
      summary(leo.id, { count: 2, earnedCents: 100 }),
    ]);
    expect(sent).toHaveLength(0);
  });

  it('removes a token that FCM reports as unregistered', async () => {
    const { sent, outcomes, sender } = recorder();
    const maya = await signedIn('kid', 'Maya');
    await withToken(maya, 'fcm-maya-dead');
    outcomes.set('fcm-maya-dead', 'unregistered');
    await notifyBatchApproved(env.DB, sender, [summary(maya.id, { earnedCents: 100 })]);
    expect(sent).toHaveLength(1);
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_tokens').first<{
      n: number;
    }>();
    expect(left?.n).toBe(0);
  });
});

describe('runPushInBackground', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hands the task to the Worker so the response is not held up', async () => {
    const waitUntil = vi.fn();
    const c = { executionCtx: { waitUntil } } as unknown as Context<AppContext>;
    runPushInBackground(c, Promise.resolve());
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toBeUndefined();
  });

  it('logs a failed push instead of letting it escape', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const waitUntil = vi.fn();
    const c = { executionCtx: { waitUntil } } as unknown as Context<AppContext>;
    const boom = new Error('fcm down');
    runPushInBackground(c, Promise.reject(boom));
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith('push dispatch failed', boom);
  });

  it('still logs a failure when there is no execution context (some unit tests)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const c = {
      get executionCtx(): never {
        throw new Error('no execution context');
      },
    } as unknown as Context<AppContext>;
    const boom = new Error('fcm down');
    expect(() => runPushInBackground(c, Promise.reject(boom))).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(error).toHaveBeenCalledWith('push dispatch failed', boom);
  });
});
