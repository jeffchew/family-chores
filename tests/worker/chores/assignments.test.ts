// Tests for the chore assignment API: /api/admin/assignments, plus the cadence and date
// validators it relies on. Permanent. Run by `npm test`.
//
// Why: an assignment decides who gets which chore and when, so the rules (both kids means two
// independent rows, only active kids, no archived templates, valid cadence) are checked through
// the real app. The parents-only guard for every route is also covered by the authorization
// matrix.
import { beforeEach, describe, expect, it } from 'vitest';
import { isLocalDate, localDate, parseCadence } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ana: Caller;
let ben: Caller;
let templateId: number;

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  ana = await signedIn('kid', 'Ana');
  ben = await signedIn('kid', 'Ben');
  const res = await call('POST', '/api/admin/templates', {
    as: parent,
    body: { title: 'Take out trash', valueCents: 50 },
  });
  templateId = ((await res.json()) as { id: number }).id;
});

// What the assignment routes return for one assignment.
interface AssignmentBody {
  id: number;
  templateId: number;
  templateTitle: string;
  kidId: number;
  kidName: string;
  kind: string;
  cadence: unknown;
  startsOn: string;
  endsOn: string | null;
  dueOn: string | null;
  valueCents: number | null;
  habitEnabled: boolean;
  weeklyBonusCents: number | null;
  habitStartedOn: string | null;
  archived: boolean;
}

// A valid recurring request. Tests override the parts they care about.
function recurring(extra: Record<string, unknown> = {}) {
  return {
    templateId,
    kidIds: [ana.id],
    kind: 'recurring',
    cadence: { type: 'daily' },
    startsOn: '2026-11-24',
    ...extra,
  };
}

// Posts an assignment as the parent.
function assign(body: unknown) {
  return call('POST', '/api/admin/assignments', { as: parent, body });
}

// Lists assignments as the parent.
async function list(query = ''): Promise<AssignmentBody[]> {
  const res = await call('GET', `/api/admin/assignments${query}`, { as: parent });
  return ((await res.json()) as { assignments: AssignmentBody[] }).assignments;
}

describe('create', () => {
  it('creates one recurring assignment for one kid', async () => {
    const res = await assign(recurring({ endsOn: '2026-12-31' }));
    expect(res.status).toBe(201);
    const { ids } = (await res.json()) as { ids: number[] };
    expect(ids).toHaveLength(1);

    const got = await call('GET', `/api/admin/assignments/${ids[0]}`, { as: parent });
    expect(((await got.json()) as { assignment: AssignmentBody }).assignment).toEqual({
      id: ids[0],
      templateId,
      templateTitle: 'Take out trash',
      kidId: ana.id,
      kidName: 'Ana',
      kind: 'recurring',
      cadence: { type: 'daily' },
      startsOn: '2026-11-24',
      endsOn: '2026-12-31',
      dueOn: null,
      valueCents: null,
      habitEnabled: true,
      weeklyBonusCents: null,
      habitStartedOn: null,
      archived: false,
    });
  });

  it('both kids creates two independent rows', async () => {
    const res = await assign(recurring({ kidIds: [ana.id, ben.id] }));
    expect(res.status).toBe(201);
    const { ids } = (await res.json()) as { ids: number[] };
    expect(ids).toHaveLength(2);

    const all = await list();
    expect(all.map((a) => a.kidId).sort()).toEqual([ana.id, ben.id].sort());

    // Archiving one kid's row leaves the other kid's row alone.
    await call('PATCH', `/api/admin/assignments/${ids[0]}`, {
      as: parent,
      body: { archived: true },
    });
    const active = await list();
    expect(active).toHaveLength(1);
    expect(active[0]?.id).toBe(ids[1]);
  });

  it('ignores a kid listed twice', async () => {
    const res = await assign(recurring({ kidIds: [ana.id, ana.id] }));
    expect(((await res.json()) as { ids: number[] }).ids).toHaveLength(1);
  });

  it('defaults the start to today in New York', async () => {
    const body = recurring();
    delete (body as Record<string, unknown>).startsOn;
    const before = localDate(new Date());
    const res = await assign(body);
    const after = localDate(new Date());
    const { ids } = (await res.json()) as { ids: number[] };
    const got = await call('GET', `/api/admin/assignments/${ids[0]}`, { as: parent });
    const { startsOn } = ((await got.json()) as { assignment: AssignmentBody }).assignment;
    // Two reads of the clock so the test cannot fail if it runs across local midnight.
    expect([before, after]).toContain(startsOn);
  });

  it('creates an ad-hoc chore with an optional due date', async () => {
    const res = await assign({
      templateId,
      kidIds: [ben.id],
      kind: 'adhoc',
      startsOn: '2026-11-24',
      dueOn: '2026-11-30',
    });
    expect(res.status).toBe(201);
    const [a] = await list();
    expect(a).toMatchObject({ kind: 'adhoc', cadence: null, dueOn: '2026-11-30', endsOn: null });
  });

  it('stores weekdays sorted and de-duplicated', async () => {
    await assign(recurring({ cadence: { type: 'weekdays', days: [5, 1, 3, 1] } }));
    const [a] = await list();
    expect(a?.cadence).toEqual({ type: 'weekdays', days: [1, 3, 5] });
  });

  it.each([
    ['no template', { templateId: undefined }],
    ['template id as a string', { templateId: '1' }],
    ['no kids', { kidIds: [] }],
    ['kids not a list', { kidIds: 5 }],
    ['kid id as a string', { kidIds: ['1'] }],
    ['too many kids', { kidIds: Array.from({ length: 11 }, (_, i) => i + 1) }],
    ['unknown kind', { kind: 'weekly' }],
    ['recurring with no cadence', { cadence: undefined }],
    ['unknown cadence', { cadence: { type: 'hourly' } }],
    ['weekdays with no days', { cadence: { type: 'weekdays', days: [] } }],
    ['weekday 0', { cadence: { type: 'weekdays', days: [0] } }],
    ['weekday 8', { cadence: { type: 'weekdays', days: [8] } }],
    ['weekday as a string', { cadence: { type: 'weekdays', days: ['1'] } }],
    ['recurring with a due date', { dueOn: '2026-12-01' }],
    ['bad start date', { startsOn: '2026-02-31' }],
    ['start date wrong format', { startsOn: '11/24/2026' }],
    ['end before start', { endsOn: '2026-11-23' }],
    ['bad end date', { endsOn: 'soon' }],
  ])('rejects %s', async (_name, extra) => {
    const res = await assign(recurring(extra));
    expect(res.status).toBe(400);
    expect(await list('?includeArchived=true')).toEqual([]);
  });

  it.each([
    ['ad-hoc with a cadence', { cadence: { type: 'daily' } }],
    ['ad-hoc with an end date', { endsOn: '2026-12-31' }],
    ['ad-hoc due before start', { dueOn: '2026-11-23' }],
  ])('rejects %s', async (_name, extra) => {
    const res = await assign({
      templateId,
      kidIds: [ana.id],
      kind: 'adhoc',
      startsOn: '2026-11-24',
      ...extra,
    });
    expect(res.status).toBe(400);
  });

  it('rejects a body that is not an object', async () => {
    for (const body of [[], 'x', null]) {
      expect((await assign(body)).status).toBe(400);
    }
  });

  it('refuses an unknown template with 404', async () => {
    const res = await assign(recurring({ templateId: 999999 }));
    expect(res.status).toBe(404);
  });

  it('refuses an archived template with 409', async () => {
    await call('PATCH', `/api/admin/templates/${templateId}`, {
      as: parent,
      body: { archived: true },
    });
    const res = await assign(recurring());
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('template_archived');
  });

  it('keeps assignments working after their template is archived', async () => {
    await assign(recurring());
    await call('PATCH', `/api/admin/templates/${templateId}`, {
      as: parent,
      body: { archived: true },
    });
    expect(await list()).toHaveLength(1);
  });

  it('refuses a parent, an unknown id and a deactivated kid, and creates nothing', async () => {
    expect((await assign(recurring({ kidIds: [parent.id] }))).status).toBe(400);
    expect((await assign(recurring({ kidIds: [999999] }))).status).toBe(400);

    await call('PATCH', `/api/admin/people/${ben.id}`, { as: parent, body: { active: false } });
    // Ana is fine but Ben is not, so the whole request fails and Ana gets nothing either.
    const res = await assign(recurring({ kidIds: [ana.id, ben.id] }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_kid');
    expect(await list('?includeArchived=true')).toEqual([]);
  });
});

describe('list, get and archive', () => {
  it('filters by kid and hides archived ones by default', async () => {
    const { ids } = (await (await assign(recurring({ kidIds: [ana.id, ben.id] }))).json()) as {
      ids: number[];
    };
    expect(await list()).toHaveLength(2);
    expect((await list(`?kidId=${ben.id}`)).map((a) => a.kidName)).toEqual(['Ben']);

    await call('PATCH', `/api/admin/assignments/${ids[0]}`, {
      as: parent,
      body: { archived: true },
    });
    expect(await list()).toHaveLength(1);
    expect(await list('?includeArchived=true')).toHaveLength(2);
  });

  it('restores an archived assignment', async () => {
    const { ids } = (await (await assign(recurring())).json()) as { ids: number[] };
    const path = `/api/admin/assignments/${ids[0]}`;
    await call('PATCH', path, { as: parent, body: { archived: true } });
    await call('PATCH', path, { as: parent, body: { archived: false } });
    expect(await list()).toHaveLength(1);
    // There is no delete route.
    expect((await call('DELETE', path, { as: parent })).status).toBe(404);
  });

  it('answers 400 for bad ids and bodies, 404 for unknown ids', async () => {
    expect((await call('GET', '/api/admin/assignments?kidId=abc', { as: parent })).status).toBe(
      400,
    );
    expect((await call('GET', '/api/admin/assignments/abc', { as: parent })).status).toBe(400);
    expect((await call('GET', '/api/admin/assignments/999999', { as: parent })).status).toBe(404);
    const patch = (path: string, body: unknown) => call('PATCH', path, { as: parent, body });
    expect((await patch('/api/admin/assignments/999999', { archived: true })).status).toBe(404);
    expect((await patch('/api/admin/assignments/1', { archived: 'yes' })).status).toBe(400);
    expect((await patch('/api/admin/assignments/1', {})).status).toBe(400);
  });
});

describe('who may use it', () => {
  it('refuses a kid and an anonymous caller on every verb', async () => {
    const { ids } = (await (await assign(recurring())).json()) as { ids: number[] };
    const attempts: [string, string, unknown][] = [
      ['GET', '/api/admin/assignments', undefined],
      ['GET', `/api/admin/assignments/${ids[0]}`, undefined],
      ['POST', '/api/admin/assignments', recurring({ kidIds: [ana.id, ben.id] })],
      ['PATCH', `/api/admin/assignments/${ids[0]}`, { archived: true }],
    ];
    for (const [method, path, body] of attempts) {
      expect((await call(method, path, { as: ana, body })).status).toBe(403);
      expect((await call(method, path, { body })).status).toBe(401);
    }
    // Nothing the kid tried changed anything.
    const all = await list();
    expect(all).toHaveLength(1);
    expect(all[0]?.archived).toBe(false);
  });
});

describe('parseCadence', () => {
  it('accepts the four cadences', () => {
    expect(parseCadence({ type: 'daily' })).toEqual({ type: 'daily' });
    expect(parseCadence({ type: 'weekly' })).toEqual({ type: 'weekly' });
    expect(parseCadence({ type: 'monthly' })).toEqual({ type: 'monthly' });
    expect(parseCadence({ type: 'weekdays', days: [7, 1] })).toEqual({
      type: 'weekdays',
      days: [1, 7],
    });
  });

  it('drops stray fields and rejects anything else', () => {
    expect(parseCadence({ type: 'daily', days: [1] })).toEqual({ type: 'daily' });
    for (const bad of [null, undefined, 'daily', [], {}, { type: 'weekdays' }, { type: 'x' }]) {
      expect(parseCadence(bad)).toBeNull();
    }
  });
});

describe('isLocalDate', () => {
  it('accepts real dates including a leap day', () => {
    expect(isLocalDate('2026-11-24')).toBe(true);
    expect(isLocalDate('2028-02-29')).toBe(true);
  });

  it('rejects impossible dates and other shapes', () => {
    for (const bad of ['2026-02-31', '2027-02-29', '2026-13-01', '2026-1-1', '', 20261124, null]) {
      expect(isLocalDate(bad)).toBe(false);
    }
  });
});
