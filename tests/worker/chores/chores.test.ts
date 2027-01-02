// Tests for the combined chore API: /api/admin/chores (ADR 0008). Permanent.
//
// Why: the owner's chore screen creates, edits and archives "a chore" in one step, while the
// database keeps templates and per-kid assignments apart. These tests pin the rules that join
// the two: one create makes both, an edit reaches every kid, a kid taken out is archived (not
// deleted), a schedule change clears only unsubmitted open occurrences, and archiving keeps
// history.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

interface ChoreJson {
  id: number;
  title: string;
  description: string;
  valueCents: number;
  maxPerPeriod: number;
  kind: 'recurring' | 'adhoc';
  cadence: { type: string; days?: number[] } | null;
  endsOn: string | null;
  icon: string | null;
  dueOn: string | null;
  kids: { id: number; name: string; valueCents: number }[];
}

// A valid create body. Tests override single fields.
function body(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: 'Feed the cat',
    description: 'Wet food, then fresh water',
    valueCents: 100,
    maxPerPeriod: 2,
    kidIds: [ava.id, ben.id],
    kind: 'recurring',
    cadence: { type: 'daily' },
    ...extra,
  };
}

// Creates a chore through the real API and returns its id.
async function create(extra: Record<string, unknown> = {}): Promise<number> {
  const res = await call('POST', '/api/admin/chores', { as: parent, body: body(extra) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

// Reads the chore list as the parent.
async function list(): Promise<ChoreJson[]> {
  const res = await call('GET', '/api/admin/chores', { as: parent });
  return ((await res.json()) as { chores: ChoreJson[] }).chores;
}

// A kid's open chore titles, read through the kid's own endpoint so occurrences are generated.
async function kidTitles(kid: Caller): Promise<string[]> {
  const res = await call('GET', '/api/me/chores', { as: kid });
  return ((await res.json()) as { chores: { title: string }[] }).chores.map((c) => c.title);
}

describe('/api/admin/chores', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  describe('create and read', () => {
    it('creates the template and one assignment per kid in one call', async () => {
      const id = await create();
      const chores = await list();
      expect(chores).toHaveLength(1);
      expect(chores[0]).toMatchObject({
        id,
        title: 'Feed the cat',
        valueCents: 100,
        maxPerPeriod: 2,
        kind: 'recurring',
        cadence: { type: 'daily' },
      });
      expect(chores[0]?.kids.map((k) => k.name).sort()).toEqual(['Ava', 'Ben']);
      // Both parts really exist underneath.
      const counts = await env.DB.prepare(
        `SELECT (SELECT COUNT(*) FROM chore_templates) AS t,
                (SELECT COUNT(*) FROM chore_assignments) AS a`,
      ).first<{ t: number; a: number }>();
      expect(counts).toEqual({ t: 1, a: 2 });
    });

    it('creates a one-time chore with a due date', async () => {
      await create({ kind: 'adhoc', cadence: undefined, dueOn: '2099-01-01' });
      expect((await list())[0]).toMatchObject({
        kind: 'adhoc',
        cadence: null,
        dueOn: '2099-01-01',
      });
    });

    it('stores an icon key, defaults to none, and replaces it on edit', async () => {
      const id = await create();
      const read = async () => (await list()).find((c) => c.id === id)?.icon;
      expect(await read()).toBeNull();
      const put = (extra: Record<string, unknown>) =>
        call('PUT', `/api/admin/chores/${id}`, { as: parent, body: body(extra) });
      await put({ icon: 'trash-can' });
      expect(await read()).toBe('trash-can');
      // PUT replaces the whole chore, so a body with no icon clears it.
      await put({});
      expect(await read()).toBeNull();
    });

    it.each(['Trash Can', 'trash_can', 'trash can', '-x', 'x-', 'a'.repeat(41), 7, ''])(
      'rejects the icon %j',
      async (icon) => {
        const res = await call('POST', '/api/admin/chores', { as: parent, body: body({ icon }) });
        expect(res.status).toBe(400);
      },
    );

    it('lets a kid see the icon on their own chore', async () => {
      await create({ icon: 'book' });
      const res = await call('GET', '/api/me/chores', { as: ava });
      const chores = ((await res.json()) as { chores: { icon: string | null }[] }).chores;
      expect(chores[0]?.icon).toBe('book');
    });

    it('returns one chore by id and 404 for an unknown one', async () => {
      const id = await create();
      const ok = await call('GET', `/api/admin/chores/${id}`, { as: parent });
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { chore: ChoreJson }).chore.title).toBe('Feed the cat');
      expect((await call('GET', '/api/admin/chores/9999', { as: parent })).status).toBe(404);
      expect((await call('GET', '/api/admin/chores/abc', { as: parent })).status).toBe(400);
    });

    it('lists the newest chore first', async () => {
      await create({ title: 'First' });
      await create({ title: 'Second' });
      expect((await list()).map((c) => c.title)).toEqual(['Second', 'First']);
    });

    it('shows the chore to its kids', async () => {
      await create({ kidIds: [ava.id] });
      expect(await kidTitles(ava)).toEqual(['Feed the cat']);
      expect(await kidTitles(ben)).toEqual([]);
    });
  });

  describe('validation', () => {
    const bad: [string, Record<string, unknown>][] = [
      ['no title', { title: '' }],
      ['negative value', { valueCents: -1 }],
      ['zero per period', { maxPerPeriod: 0 }],
      ['no kids', { kidIds: [] }],
      ['bad kind', { kind: 'sometimes' }],
      ['recurring without cadence', { cadence: undefined }],
      ['one-time with a cadence', { kind: 'adhoc' }],
      ['created archived', { archived: true }],
    ];
    it.each(bad)('rejects %s', async (_name, extra) => {
      const res = await call('POST', '/api/admin/chores', { as: parent, body: body(extra) });
      expect(res.status).toBe(400);
    });

    it('rejects a parent or unknown id as a kid, and creates nothing', async () => {
      const res = await call('POST', '/api/admin/chores', {
        as: parent,
        body: body({ kidIds: [ava.id, parent.id] }),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_kid');
      expect(await list()).toEqual([]);
    });

    it('rejects a body that is not an object', async () => {
      const res = await call('POST', '/api/admin/chores', { as: parent, body: [] });
      expect(res.status).toBe(400);
    });
  });

  describe('edit', () => {
    it('changes the details and schedule for every kid at once', async () => {
      const id = await create();
      const res = await call('PUT', `/api/admin/chores/${id}`, {
        as: parent,
        body: body({
          title: 'Feed the cats',
          valueCents: 250,
          cadence: { type: 'weekdays', days: [1, 3, 5] },
        }),
      });
      expect(res.status).toBe(200);
      const chore = (await list())[0]!;
      expect(chore).toMatchObject({
        title: 'Feed the cats',
        valueCents: 250,
        cadence: { type: 'weekdays', days: [1, 3, 5] },
      });
      const cadences = await env.DB.prepare(
        'SELECT DISTINCT cadence_json FROM chore_assignments WHERE archived = 0',
      ).all<{ cadence_json: string }>();
      expect(cadences.results).toHaveLength(1);
    });

    it('archives a kid who is taken out, keeps the other, and restores them later', async () => {
      const id = await create();
      await call('PUT', `/api/admin/chores/${id}`, {
        as: parent,
        body: body({ kidIds: [ava.id] }),
      });
      expect((await list())[0]?.kids.map((k) => k.name)).toEqual(['Ava']);
      expect(await kidTitles(ben)).toEqual([]);
      // Ben's assignment is archived, not deleted.
      const rows = await env.DB.prepare(
        'SELECT kid_id, archived FROM chore_assignments ORDER BY kid_id',
      ).all<{ kid_id: number; archived: number }>();
      expect(rows.results).toHaveLength(2);
      expect(rows.results.find((r) => r.kid_id === ben.id)?.archived).toBe(1);

      // Adding Ben back restores the same row instead of creating a third.
      await call('PUT', `/api/admin/chores/${id}`, { as: parent, body: body() });
      expect(
        (await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_assignments').first<{ n: number }>())
          ?.n,
      ).toBe(2);
      expect(await kidTitles(ben)).toEqual(['Feed the cat']);
    });

    it('gives a new kid an assignment', async () => {
      const id = await create({ kidIds: [ava.id] });
      await call('PUT', `/api/admin/chores/${id}`, { as: parent, body: body() });
      expect((await list())[0]?.kids).toHaveLength(2);
      expect(await kidTitles(ben)).toEqual(['Feed the cat']);
    });

    it('clears unsubmitted open occurrences when the schedule changes', async () => {
      const id = await create({ kidIds: [ava.id] });
      await kidTitles(ava); // generates today's occurrence
      expect(
        (await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_occurrences').first<{ n: number }>())
          ?.n,
      ).toBe(1);
      // Same schedule: nothing is cleared.
      await call('PUT', `/api/admin/chores/${id}`, {
        as: parent,
        body: body({ kidIds: [ava.id], title: 'Renamed' }),
      });
      expect(
        (await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_occurrences').first<{ n: number }>())
          ?.n,
      ).toBe(1);
      // A different schedule clears it, and the next read plans a fresh one.
      await call('PUT', `/api/admin/chores/${id}`, {
        as: parent,
        body: body({ kidIds: [ava.id], cadence: { type: 'weekly' } }),
      });
      expect(
        (await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_occurrences').first<{ n: number }>())
          ?.n,
      ).toBe(0);
      expect(await kidTitles(ava)).toEqual(['Feed the cat']);
    });

    it('keeps an occurrence that has a submission when the schedule changes', async () => {
      const id = await create({ kidIds: [ava.id] });
      const chores = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as {
        chores: { id: number }[];
      };
      await env.DB.prepare(
        `INSERT INTO chore_submissions (occurrence_id, kid_id, seq, client_id, submitted_at, status)
         VALUES (?, ?, 1, 'edit-keep-1', 1, 'pending')`,
      )
        .bind(chores.chores[0]!.id, ava.id)
        .run();
      await call('PUT', `/api/admin/chores/${id}`, {
        as: parent,
        body: body({ kidIds: [ava.id], cadence: { type: 'weekly' } }),
      });
      expect(
        (await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_occurrences').first<{ n: number }>())
          ?.n,
      ).toBe(1);
      expect(
        (await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_submissions').first<{ n: number }>())
          ?.n,
      ).toBe(1);
    });

    it('answers 404 for an unknown or archived chore and 400 for bad input', async () => {
      expect(
        (await call('PUT', '/api/admin/chores/9999', { as: parent, body: body() })).status,
      ).toBe(404);
      const id = await create();
      expect(
        (await call('PUT', `/api/admin/chores/${id}`, { as: parent, body: body({ title: '' }) }))
          .status,
      ).toBe(400);
      expect(
        (await call('PUT', '/api/admin/chores/abc', { as: parent, body: body() })).status,
      ).toBe(400);
      await call('POST', `/api/admin/chores/${id}/archive`, { as: parent });
      expect(
        (await call('PUT', `/api/admin/chores/${id}`, { as: parent, body: body() })).status,
      ).toBe(404);
    });

    it('refuses an edit that names a parent as a kid and changes nothing', async () => {
      const id = await create();
      const res = await call('PUT', `/api/admin/chores/${id}`, {
        as: parent,
        body: body({ title: 'X', kidIds: [parent.id] }),
      });
      expect(res.status).toBe(400);
      expect((await list())[0]?.title).toBe('Feed the cat');
    });
  });

  describe('archive', () => {
    it('hides the chore from the list and from the kids but keeps the rows', async () => {
      const id = await create();
      await kidTitles(ava);
      const res = await call('POST', `/api/admin/chores/${id}/archive`, { as: parent });
      expect(res.status).toBe(200);
      expect(await list()).toEqual([]);
      expect(await kidTitles(ava)).toEqual([]);
      const counts = await env.DB.prepare(
        `SELECT (SELECT COUNT(*) FROM chore_templates WHERE archived = 1) AS t,
                (SELECT COUNT(*) FROM chore_assignments WHERE archived = 1) AS a,
                (SELECT COUNT(*) FROM chore_occurrences) AS o`,
      ).first<{ t: number; a: number; o: number }>();
      expect(counts).toEqual({ t: 1, a: 2, o: 1 });
    });

    it('answers 404 for an unknown or already archived chore', async () => {
      expect((await call('POST', '/api/admin/chores/9999/archive', { as: parent })).status).toBe(
        404,
      );
      const id = await create();
      await call('POST', `/api/admin/chores/${id}/archive`, { as: parent });
      expect((await call('POST', `/api/admin/chores/${id}/archive`, { as: parent })).status).toBe(
        404,
      );
      expect((await call('POST', '/api/admin/chores/abc/archive', { as: parent })).status).toBe(
        400,
      );
    });
  });

  describe('per-kid values', () => {
    it('gives both kids the same default amount and leaves assignment overrides NULL', async () => {
      await create({ valueCents: 150 });
      const [chore] = await list();
      expect(chore?.valueCents).toBe(150);
      expect(chore?.kids.map((k) => k.valueCents)).toEqual([150, 150]);

      const overrides = await env.DB.prepare(
        'SELECT value_cents FROM chore_assignments ORDER BY kid_id',
      ).all<{ value_cents: number | null }>();
      expect(overrides.results).toEqual([{ value_cents: null }, { value_cents: null }]);
    });

    it('stores different amounts per kid, shows each kid their own, and pays each their amount', async () => {
      const id = await create({
        valueCents: 100,
        kidValues: { [ava.id]: 200, [ben.id]: 75 },
      });

      const [chore] = await list();
      expect(chore?.id).toBe(id);
      expect(chore?.kids.find((k) => k.id === ava.id)?.valueCents).toBe(200);
      expect(chore?.kids.find((k) => k.id === ben.id)?.valueCents).toBe(75);

      // Each kid sees only their own amount on /api/me/chores.
      const avaChores = (
        (await (await call('GET', '/api/me/chores', { as: ava })).json()) as {
          chores: { id: number; valueCents: number }[];
        }
      ).chores;
      const benChores = (
        (await (await call('GET', '/api/me/chores', { as: ben })).json()) as {
          chores: { id: number; valueCents: number }[];
        }
      ).chores;
      expect(avaChores[0]?.valueCents).toBe(200);
      expect(benChores[0]?.valueCents).toBe(75);

      // Both submit; parent queue and kid Home show each kid's respective amount.
      const avaSub = (
        (await (
          await call('POST', `/api/me/chores/${avaChores[0]!.id}/submit`, {
            as: ava,
            body: { clientId: 'per-kid-ava-1' },
          })
        ).json()) as { id: number }
      ).id;
      const benSub = (
        (await (
          await call('POST', `/api/me/chores/${benChores[0]!.id}/submit`, {
            as: ben,
            body: { clientId: 'per-kid-ben-1' },
          })
        ).json()) as { id: number }
      ).id;

      const pending = (
        (await (await call('GET', '/api/admin/submissions', { as: parent })).json()) as {
          submissions: { id: number; valueCents: number }[];
        }
      ).submissions;
      expect(pending.find((s) => s.id === avaSub)?.valueCents).toBe(200);
      expect(pending.find((s) => s.id === benSub)?.valueCents).toBe(75);

      const benHomeBefore = (
        (await (await call('GET', '/api/me/home', { as: ben })).json()) as {
          items: { id: number; valueCents: number }[];
        }
      ).items;
      expect(benHomeBefore.find((i) => i.id === benSub)?.valueCents).toBe(75);

      // Approving pays Ava $2.00 and Ben $0.75.
      const approveAva = (await (
        await call('POST', `/api/admin/submissions/${avaSub}/approve`, { as: parent })
      ).json()) as { centsAwarded: number };
      const approveBen = (await (
        await call('POST', `/api/admin/submissions/${benSub}/approve`, { as: parent })
      ).json()) as { centsAwarded: number };
      expect(approveAva.centsAwarded).toBe(200);
      expect(approveBen.centsAwarded).toBe(75);

      const avaBal = (await (await call('GET', '/api/me/balance', { as: ava })).json()) as {
        balanceCents: number;
      };
      const benBal = (await (await call('GET', '/api/me/balance', { as: ben })).json()) as {
        balanceCents: number;
      };
      expect(avaBal.balanceCents).toBe(200);
      expect(benBal.balanceCents).toBe(75);

      // Later edit resets both kids to equal ($1.25): past approvals keep frozen amounts, open
      // occurrences reflect the new amount, and DB overrides are cleared to NULL.
      await call('PUT', `/api/admin/chores/${id}`, {
        as: parent,
        body: body({ valueCents: 125 }),
      });
      const updated = (await list())[0]!;
      expect(updated.kids.map((k) => k.valueCents)).toEqual([125, 125]);
      const overridesAfter = await env.DB.prepare(
        'SELECT value_cents FROM chore_assignments ORDER BY kid_id',
      ).all<{ value_cents: number | null }>();
      expect(overridesAfter.results).toEqual([{ value_cents: null }, { value_cents: null }]);

      const benHomeAfter = (
        (await (await call('GET', '/api/me/home', { as: ben })).json()) as {
          items: { id: number; valueCents: number }[];
        }
      ).items;
      expect(benHomeAfter.find((i) => i.id === benSub)?.valueCents).toBe(75);

      const avaChoresAfter = (
        (await (await call('GET', '/api/me/chores', { as: ava })).json()) as {
          chores: { valueCents: number }[];
        }
      ).chores;
      expect(avaChoresAfter[0]?.valueCents).toBe(125);
    });

    it('allows $0.00 for one kid without writing a ledger row while paying the sibling', async () => {
      await create({
        valueCents: 100,
        kidValues: { [ava.id]: 100, [ben.id]: 0 },
      });
      const benChores = (
        (await (await call('GET', '/api/me/chores', { as: ben })).json()) as {
          chores: { id: number; valueCents: number }[];
        }
      ).chores;
      expect(benChores[0]?.valueCents).toBe(0);

      const benSub = (
        (await (
          await call('POST', `/api/me/chores/${benChores[0]!.id}/submit`, {
            as: ben,
            body: { clientId: 'per-kid-zero-1' },
          })
        ).json()) as { id: number }
      ).id;
      const approve = (await (
        await call('POST', `/api/admin/submissions/${benSub}/approve`, { as: parent })
      ).json()) as { centsAwarded: number };
      expect(approve.centsAwarded).toBe(0);

      const ledgerCount = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM point_ledger WHERE kid_id = ?',
      )
        .bind(ben.id)
        .first<{ n: number }>();
      expect(ledgerCount?.n).toBe(0);
    });

    it('rejects invalid kidValues shapes, out-of-range amounts, and unassigned kid ids', async () => {
      const badMaps: unknown[] = [
        [],
        '100',
        { [ava.id]: -1 },
        { [ava.id]: 100_001 },
        { [ava.id]: 12.5 },
        { [ava.id]: '100' },
        { abc: 100 },
        { [parent.id]: 100 },
      ];
      for (const kidValues of badMaps) {
        const res = await call('POST', '/api/admin/chores', {
          as: parent,
          body: body({ kidValues }),
        });
        expect(res.status).toBe(400);
      }

      // Kid id not in kidIds is also rejected.
      const stray = await call('POST', '/api/admin/chores', {
        as: parent,
        body: body({ kidIds: [ava.id], kidValues: { [ben.id]: 50 } }),
      });
      expect(stray.status).toBe(400);
    });
  });

  describe('access', () => {
    it('refuses kids and anonymous callers', async () => {
      const id = await create();
      for (const who of [ava, undefined]) {
        const expected = who ? 403 : 401;
        expect((await call('GET', '/api/admin/chores', { as: who })).status).toBe(expected);
        expect((await call('POST', '/api/admin/chores', { as: who, body: body() })).status).toBe(
          expected,
        );
        expect(
          (await call('PUT', `/api/admin/chores/${id}`, { as: who, body: body() })).status,
        ).toBe(expected);
        expect((await call('POST', `/api/admin/chores/${id}/archive`, { as: who })).status).toBe(
          expected,
        );
      }
    });
  });
});
