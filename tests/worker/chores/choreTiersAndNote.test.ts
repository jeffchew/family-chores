// Tests for Issue #31: require-note toggle on chore templates and optional tiered chore sizes.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { app, call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

interface ChoreRow {
  id: number;
  title: string;
  valueCents: number;
  requireNote: boolean;
  tiers: { label: string; valueCents: number }[] | null;
}

interface KidChoreRow {
  id: number;
  title: string;
  valueCents: number;
  requireNote: boolean;
  tiers: { label: string; valueCents: number }[] | null;
}

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  ava = await signedIn('kid', 'Ava');
  ben = await signedIn('kid', 'Ben');
});

describe('require-note toggle and tiered chore sizes (#31)', () => {
  it('creates and edits a chore with requireNote and tiers, and validates bad inputs', async () => {
    const createRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Wash dishes',
        description: '',
        valueCents: 0,
        maxPerPeriod: 3,
        requireNote: true,
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Medium', valueCents: 50 },
          { label: 'Large', valueCents: 100 },
        ],
        kidIds: [ava.id, ben.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    expect(createRes.status).toBe(201);
    const { id } = (await createRes.json()) as { id: number };

    const listRes = await call('GET', '/api/admin/chores', { as: parent });
    const chores = ((await listRes.json()) as { chores: ChoreRow[] }).chores;
    expect(chores[0]).toMatchObject({
      id,
      title: 'Wash dishes',
      valueCents: 25,
      requireNote: true,
      tiers: [
        { label: 'Small', valueCents: 25 },
        { label: 'Medium', valueCents: 50 },
        { label: 'Large', valueCents: 100 },
      ],
    });

    // Rejects invalid tier arrays and combining tiers with kidValues.
    const invalidCases: Record<string, unknown>[] = [
      { tiers: [{ label: 'Only one', valueCents: 25 }] },
      {
        tiers: [
          { label: 'A', valueCents: 10 },
          { label: 'B', valueCents: 20 },
          { label: 'C', valueCents: 30 },
          { label: 'D', valueCents: 40 },
          { label: 'E', valueCents: 50 },
          { label: 'F', valueCents: 60 },
        ],
      },
      {
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'small', valueCents: 50 },
        ],
      },
      {
        tiers: [
          { label: '   ', valueCents: 25 },
          { label: 'Large', valueCents: 100 },
        ],
      },
      {
        tiers: [
          { label: 'Small', valueCents: -5 },
          { label: 'Large', valueCents: 100 },
        ],
      },
      {
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Large', valueCents: 100 },
        ],
        kidValues: { [ava.id]: 25, [ben.id]: 50 },
      },
      { requireNote: 'yes' },
    ];
    for (const extra of invalidCases) {
      const badRes = await call('POST', '/api/admin/chores', {
        as: parent,
        body: {
          title: 'Bad chore',
          description: '',
          valueCents: 25,
          maxPerPeriod: 1,
          kidIds: [ava.id, ben.id],
          kind: 'recurring',
          cadence: { type: 'daily' },
          ...extra,
        },
      });
      expect(badRes.status).toBe(400);
    }

    // Editing can disable tiers and requireNote cleanly.
    const editRes = await call('PUT', `/api/admin/chores/${id}`, {
      as: parent,
      body: {
        title: 'Wash dishes',
        description: '',
        valueCents: 50,
        maxPerPeriod: 3,
        requireNote: false,
        tiers: null,
        kidIds: [ava.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    expect(editRes.status).toBe(200);
    const getRes = await call('GET', `/api/admin/chores/${id}`, { as: parent });
    const updated = ((await getRes.json()) as { chore: ChoreRow }).chore;
    expect(updated.requireNote).toBe(false);
    expect(updated.tiers).toBeNull();
    expect(updated.valueCents).toBe(50);
  });

  it('enforces requireNote on kid and parent-preview submissions', async () => {
    await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Read 20 minutes',
        description: '',
        valueCents: 50,
        maxPerPeriod: 2,
        requireNote: true,
        kidIds: [ava.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });

    const choresRes = await call('GET', '/api/me/chores', { as: ava });
    const chore = ((await choresRes.json()) as { chores: KidChoreRow[] }).chores[0]!;
    expect(chore.requireNote).toBe(true);
    expect(chore.tiers).toBeNull();

    // Missing or whitespace-only comment is rejected with 400 note_required.
    const noComment = await call('POST', `/api/me/chores/${chore.id}/submit`, {
      as: ava,
      body: { clientId: 'note-req-0001' },
    });
    expect(noComment.status).toBe(400);
    expect(await noComment.json()).toEqual({ error: 'note_required' });

    const blankComment = await call('POST', `/api/me/chores/${chore.id}/submit`, {
      as: ava,
      body: { clientId: 'note-req-0002', comment: '   ' },
    });
    expect(blankComment.status).toBe(400);
    expect(await blankComment.json()).toEqual({ error: 'note_required' });

    // Parent preview also enforces requireNote.
    const previewMissing = await call(
      'POST',
      `/api/admin/kids/${ava.id}/chores/${chore.id}/submit`,
      {
        as: parent,
        body: { clientId: 'note-req-0003' },
      },
    );
    expect(previewMissing.status).toBe(400);
    expect(await previewMissing.json()).toEqual({ error: 'note_required' });

    // Non-empty note succeeds.
    const ok = await call('POST', `/api/me/chores/${chore.id}/submit`, {
      as: ava,
      body: { clientId: 'note-req-0004', comment: 'Read chapter 4 of Percy Jackson' },
    });
    expect(ok.status).toBe(201);

    // Unexpected tierLabel on a flat chore is rejected.
    const badTier = await call('POST', `/api/me/chores/${chore.id}/submit`, {
      as: ava,
      body: { clientId: 'note-req-0005', comment: 'Read chapter 5', tierLabel: 'Large' },
    });
    expect(badTier.status).toBe(400);
    expect(await badTier.json()).toEqual({ error: 'invalid_tier' });
  });

  it('submits, freezes, displays, and approves tiered chores even after template edits', async () => {
    const createRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Wash dishes',
        description: '',
        valueCents: 25,
        maxPerPeriod: 3,
        requireNote: false,
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Medium', valueCents: 50 },
          { label: 'Large', valueCents: 100 },
        ],
        kidIds: [ava.id, ben.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    const { id: choreTemplateId } = (await createRes.json()) as { id: number };

    const avaChores = (
      (await (await call('GET', '/api/me/chores', { as: ava })).json()) as { chores: KidChoreRow[] }
    ).chores;
    const occurrence = avaChores[0]!;
    expect(occurrence.tiers).toEqual([
      { label: 'Small', valueCents: 25 },
      { label: 'Medium', valueCents: 50 },
      { label: 'Large', valueCents: 100 },
    ]);

    // Sibling isolation: Ben cannot submit Ava's occurrence.
    const siblingRes = await call('POST', `/api/me/chores/${occurrence.id}/submit`, {
      as: ben,
      body: { clientId: 'tier-sib-0001', tierLabel: 'Large' },
    });
    expect(siblingRes.status).toBe(404);

    // Missing or invalid tier is refused with 400.
    const missingTier = await call('POST', `/api/me/chores/${occurrence.id}/submit`, {
      as: ava,
      body: { clientId: 'tier-sub-0001' },
    });
    expect(missingTier.status).toBe(400);
    expect(await missingTier.json()).toEqual({ error: 'tier_required' });

    const wrongTier = await call('POST', `/api/me/chores/${occurrence.id}/submit`, {
      as: ava,
      body: { clientId: 'tier-sub-0002', tierLabel: 'Jumbo' },
    });
    expect(wrongTier.status).toBe(400);
    expect(await wrongTier.json()).toEqual({ error: 'invalid_tier' });

    // Valid tier submission freezes server-authoritative payout ($1.00 for Large).
    const submitLarge = await call('POST', `/api/me/chores/${occurrence.id}/submit`, {
      as: ava,
      body: { clientId: 'tier-sub-0003', tierLabel: 'Large', comment: 'Pots and pans too' },
    });
    expect(submitLarge.status).toBe(201);
    const { id: largeSubId } = (await submitLarge.json()) as { id: number };

    // Parent preview submits a Small load for Ava too.
    const submitSmall = await call(
      'POST',
      `/api/admin/kids/${ava.id}/chores/${occurrence.id}/submit`,
      {
        as: parent,
        body: { clientId: 'tier-sub-0004', tierLabel: 'Small' },
      },
    );
    expect(submitSmall.status).toBe(201);
    const { id: smallSubId } = (await submitSmall.json()) as { id: number };

    // Parent edits the chore's tiers and enables requireNote BEFORE reviewing pending items.
    await call('PUT', `/api/admin/chores/${choreTemplateId}`, {
      as: parent,
      body: {
        title: 'Wash dishes',
        description: '',
        valueCents: 10,
        maxPerPeriod: 3,
        requireNote: true,
        tiers: [
          { label: 'Quick', valueCents: 10 },
          { label: 'Full', valueCents: 200 },
        ],
        kidIds: [ava.id, ben.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });

    // Idempotent replay with the original clientId still succeeds even though tiers changed.
    const replay = await call('POST', `/api/me/chores/${occurrence.id}/submit`, {
      as: ava,
      body: { clientId: 'tier-sub-0003', tierLabel: 'Large', comment: 'Pots and pans too' },
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ id: largeSubId, replay: true });

    // Pending review queue and Kid Home still display the frozen tier labels and values.
    const parentHome = (await (await call('GET', '/api/admin/home', { as: parent })).json()) as {
      kids: {
        id: number;
        pending: { id: number; tierLabel: string | null; valueCents: number }[];
      }[];
    };
    const avaPending = parentHome.kids.find((k) => k.id === ava.id)?.pending ?? [];
    expect(avaPending).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: largeSubId, tierLabel: 'Large', valueCents: 100 }),
        expect.objectContaining({ id: smallSubId, tierLabel: 'Small', valueCents: 25 }),
      ]),
    );

    const kidHomeBefore = (await (await call('GET', '/api/me/home', { as: ava })).json()) as {
      items: { id: number; tierLabel: string | null; valueCents: number }[];
    };
    expect(kidHomeBefore.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: largeSubId, tierLabel: 'Large', valueCents: 100 }),
        expect.objectContaining({ id: smallSubId, tierLabel: 'Small', valueCents: 25 }),
      ]),
    );

    // Enable 50% Auto-Save for Ava to verify atomic Auto-Save works with tiered payouts.
    await call('PUT', '/api/me/savings/auto-save', {
      as: ava,
      body: { mode: 'percent', value: 50 },
    });

    // Standard approve pays the frozen $1.00 Large tier (and auto-saves $0.50).
    const approveLarge = await call('POST', `/api/admin/submissions/${largeSubId}/approve`, {
      as: parent,
      body: {},
    });
    expect(approveLarge.status).toBe(200);

    // Adjust & approve on Small ($0.25 -> $0.40) records "Adjusted from $0.25 to $0.40".
    const approveSmall = await call('POST', `/api/admin/submissions/${smallSubId}/approve`, {
      as: parent,
      body: { amountCents: 40, comment: 'Extra spotless' },
    });
    expect(approveSmall.status).toBe(200);

    // Check Ava's Spendable + Savings totals: earned $1.40, auto-saved $0.50 + $0.20 = $0.70.
    const balanceRes = await call('GET', '/api/me/balance', { as: ava });
    const bal = (await balanceRes.json()) as { balanceCents: number; savingsCents: number };
    expect(bal.balanceCents).toBe(70);
    expect(bal.savingsCents).toBe(70);

    // Parent History (Activity & Ledger) show the tier labels and exact amounts.
    const activityRes = await call('GET', `/api/admin/activity?kidId=${ava.id}&kind=chore`, {
      as: parent,
    });
    expect(activityRes.status).toBe(200);
    const activity = (await activityRes.json()) as {
      items: { id: number; title: string; amountCents: number; reviewComment: string | null }[];
    };
    expect(activity.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: largeSubId, title: 'Wash dishes (Large)', amountCents: 100 }),
        expect.objectContaining({
          id: smallSubId,
          title: 'Wash dishes (Small)',
          amountCents: 40,
          reviewComment: 'Adjusted from $0.25 to $0.40 · Extra spotless',
        }),
      ]),
    );

    const ledgerRes = await call('GET', `/api/admin/ledger?kidId=${ava.id}&kind=chore`, {
      as: parent,
    });
    expect(ledgerRes.status).toBe(200);
    const ledger = (await ledgerRes.json()) as {
      entries: { title: string; deltaCents: number }[];
    };
    expect(ledger.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Wash dishes (Large)', deltaCents: 100 }),
        expect.objectContaining({ title: 'Wash dishes (Small)', deltaCents: 40 }),
      ]),
    );

    // Ledger invariant I1: cached balance matches ledger sum.
    const ledgerSum = await env.DB.prepare(
      'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM point_ledger WHERE kid_id = ?',
    )
      .bind(ava.id)
      .first<{ total: number }>();
    expect(ledgerSum?.total).toBe(70);
    expect(app).toBeDefined();
  });
});
