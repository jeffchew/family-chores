// Tests for the chore template API: /api/admin/templates. Permanent. Run by `npm test`.
//
// Why: templates are the base of every chore and carry the money value, so the validation
// limits, the archive-not-delete rule, and the parents-only guard are all checked here through
// the real app (the guard itself is also covered for every route by the authorization matrix).
import { beforeEach, describe, expect, it } from 'vitest';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let kid: Caller;

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  kid = await signedIn('kid', 'Ana');
});

// What GET /templates/:id returns.
interface TemplateBody {
  template: {
    id: number;
    title: string;
    description: string;
    valueCents: number;
    maxPerPeriod: number;
    archived: boolean;
  };
}

// Creates a template as the parent and returns its id.
async function makeTemplate(body: Record<string, unknown> = { title: 'Take out trash' }) {
  const res = await call('POST', '/api/admin/templates', { as: parent, body });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

// Reads one template back as the parent.
async function getTemplate(id: number): Promise<TemplateBody['template']> {
  const res = await call('GET', `/api/admin/templates/${id}`, { as: parent });
  return ((await res.json()) as TemplateBody).template;
}

describe('create', () => {
  it('applies defaults: pays nothing, one per period, active', async () => {
    const id = await makeTemplate({ title: '  Take out trash  ' });
    expect(await getTemplate(id)).toEqual({
      id,
      title: 'Take out trash',
      description: '',
      valueCents: 0,
      maxPerPeriod: 1,
      icon: null,
      category: null,
      requireNote: false,
      tiers: null,
      weeklyTargetDays: null,
      monthlyTargetWeeks: null,
      weeklyBonusCents: 0,
      streakTheme: null,
      habitStartedOn: null,
      archived: false,
    });
  });

  it('stores value, cap and description', async () => {
    const id = await makeTemplate({
      title: 'Dishes',
      description: 'After dinner',
      valueCents: 50,
      maxPerPeriod: 5,
    });
    expect(await getTemplate(id)).toMatchObject({
      valueCents: 50,
      maxPerPeriod: 5,
      description: 'After dinner',
    });
  });

  it.each([
    ['no title', {}],
    ['blank title', { title: '   ' }],
    ['title too long', { title: 'x'.repeat(81) }],
    ['title not a string', { title: 5 }],
    ['description too long', { title: 'A', description: 'x'.repeat(501) }],
    ['negative value', { title: 'A', valueCents: -1 }],
    ['fractional value', { title: 'A', valueCents: 0.5 }],
    ['value as a string', { title: 'A', valueCents: '50' }],
    ['value over the limit', { title: 'A', valueCents: 100_001 }],
    ['cap of zero', { title: 'A', maxPerPeriod: 0 }],
    ['fractional cap', { title: 'A', maxPerPeriod: 1.5 }],
    ['cap over the limit', { title: 'A', maxPerPeriod: 51 }],
    ['created as archived', { title: 'A', archived: true }],
  ])('rejects %s', async (_name, body) => {
    const res = await call('POST', '/api/admin/templates', { as: parent, body });
    expect(res.status).toBe(400);
  });

  it('rejects a body that is not an object', async () => {
    for (const body of [[], 'title', null]) {
      const res = await call('POST', '/api/admin/templates', { as: parent, body });
      expect(res.status).toBe(400);
    }
  });
});

describe('list and get', () => {
  it('lists newest first and hides archived ones by default', async () => {
    const first = await makeTemplate({ title: 'First' });
    const second = await makeTemplate({ title: 'Second' });
    await call('PATCH', `/api/admin/templates/${first}`, { as: parent, body: { archived: true } });

    const shown = (await (await call('GET', '/api/admin/templates', { as: parent })).json()) as {
      templates: { id: number }[];
    };
    expect(shown.templates.map((t) => t.id)).toEqual([second]);

    const all = (await (
      await call('GET', '/api/admin/templates?includeArchived=true', { as: parent })
    ).json()) as { templates: { id: number }[] };
    expect(all.templates.map((t) => t.id)).toEqual([second, first]);
  });

  it('still returns an archived template by id', async () => {
    const id = await makeTemplate();
    await call('PATCH', `/api/admin/templates/${id}`, { as: parent, body: { archived: true } });
    expect((await call('GET', `/api/admin/templates/${id}`, { as: parent })).status).toBe(200);
  });

  it('answers 404 for an unknown id and 400 for a bad id', async () => {
    expect((await call('GET', '/api/admin/templates/999999', { as: parent })).status).toBe(404);
    expect((await call('GET', '/api/admin/templates/abc', { as: parent })).status).toBe(400);
    expect((await call('GET', '/api/admin/templates/0', { as: parent })).status).toBe(400);
  });
});

describe('update and archive', () => {
  it('changes only the fields that were sent', async () => {
    const id = await makeTemplate({ title: 'Dishes', valueCents: 50, maxPerPeriod: 2 });
    const res = await call('PATCH', `/api/admin/templates/${id}`, {
      as: parent,
      body: { valueCents: 75 },
    });
    expect(res.status).toBe(200);
    expect(await getTemplate(id)).toMatchObject({
      title: 'Dishes',
      valueCents: 75,
      maxPerPeriod: 2,
    });
  });

  it('archives and restores, and never deletes', async () => {
    const id = await makeTemplate();
    await call('PATCH', `/api/admin/templates/${id}`, { as: parent, body: { archived: true } });
    expect((await getTemplate(id)).archived).toBe(true);

    await call('PATCH', `/api/admin/templates/${id}`, { as: parent, body: { archived: false } });
    expect((await getTemplate(id)).archived).toBe(false);

    // There is no delete route at all.
    expect((await call('DELETE', `/api/admin/templates/${id}`, { as: parent })).status).toBe(404);
  });

  it('rejects invalid edits and leaves the template unchanged', async () => {
    const id = await makeTemplate({ title: 'Dishes', valueCents: 50 });
    const bad = [{ title: '' }, { valueCents: -5 }, { maxPerPeriod: 0 }, { archived: 'yes' }];
    for (const body of bad) {
      const res = await call('PATCH', `/api/admin/templates/${id}`, { as: parent, body });
      expect(res.status).toBe(400);
    }
    expect(await getTemplate(id)).toMatchObject({ title: 'Dishes', valueCents: 50 });
  });

  it('answers 404 for an unknown id', async () => {
    const res = await call('PATCH', '/api/admin/templates/999999', {
      as: parent,
      body: { title: 'x' },
    });
    expect(res.status).toBe(404);
  });
});

describe('who may use it', () => {
  it('refuses a kid and an anonymous caller on every verb', async () => {
    const id = await makeTemplate();
    const attempts: [string, string, unknown][] = [
      ['GET', '/api/admin/templates', undefined],
      ['GET', `/api/admin/templates/${id}`, undefined],
      ['POST', '/api/admin/templates', { title: 'Sneaky' }],
      ['PATCH', `/api/admin/templates/${id}`, { valueCents: 100_000 }],
    ];
    for (const [method, path, body] of attempts) {
      expect((await call(method, path, { as: kid, body })).status).toBe(403);
      expect((await call(method, path, { body })).status).toBe(401);
    }
    // The kid's attempt to raise the value changed nothing.
    expect((await getTemplate(id)).valueCents).toBe(0);
  });
});
