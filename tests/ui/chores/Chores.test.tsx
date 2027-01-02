// Tests for the parent "Chores" list (src/web/views/Chores.tsx), rendered in happy-dom (ADR 0039).
// Only `api` is replaced, and the side panel (tested in ChorePanel.test.tsx) is a small stand-in
// that shows what the list gave it. They protect what a parent reads and decides here: every price
// comes from cents (flat, tiered, or different for each kid), the schedule and the streak goal are
// worded right, the list is A to Z and searchable, archiving asks first and sends nothing when
// cancelled, a failure always says so, and the list is read again after a save or an archive.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chore, Person } from '../../../src/web/api';
import { callsTo, cardOf, cardOrder, openDialog, pageButton } from '../helpers';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));
vi.mock('../../../src/web/views/chores/ChorePanel', async () => {
  const { useState } = await import('react');
  return {
    ChorePanel: (p: {
      chore: Chore | null;
      kids: Person[];
      onClose: () => void;
      onArchive: () => void;
      onSaved: () => void;
    }) => {
      // Set once at mount, so a chore switch that does not remount shows up as a stale title.
      const [startedWith] = useState(p.chore?.title ?? 'a new chore');
      return (
        <div data-testid="panel">
          <p>Panel for {startedWith}</p>
          <p>Kids offered: {p.kids.map((k) => k.displayName).join(', ')}</p>
          <button onClick={p.onClose}>Panel close</button>
          <button onClick={p.onArchive}>Panel archive</button>
          <button onClick={p.onSaved}>Panel saved</button>
        </div>
      );
    },
  };
});

import { Chores } from '../../../src/web/views/chores/Chores';

const LOAD_ERROR = 'Could not load chores. Try again.';

const MAYA_REF = { id: 4, name: 'Maya' };
const LEO_REF = { id: 5, name: 'Leo' };

function chore(over: Partial<Chore> = {}): Chore {
  return {
    id: 1,
    title: 'Dishes',
    description: '',
    valueCents: 50,
    maxPerPeriod: 1,
    icon: null,
    category: null,
    kind: 'recurring',
    cadence: { type: 'daily' },
    endsOn: null,
    dueOn: null,
    kids: [MAYA_REF],
    ...over,
  };
}

function person(over: Partial<Person> = {}): Person {
  return {
    id: 4,
    role: 'kid',
    displayName: 'Maya',
    email: 'maya@example.com',
    active: true,
    avatarVersion: null,
    ...over,
  };
}

const MAYA = person({ id: 4, displayName: 'Maya' });
const LEO = person({ id: 5, displayName: 'Leo', email: 'leo@example.com' });
const PARENT = person({ id: 1, role: 'parent', displayName: 'Dana', email: 'dana@example.com' });
const GONE = person({ id: 6, displayName: 'Old kid', active: false });

/** What the Worker would answer, which a test changes to script a story. */
const server = {
  chores: [chore()] as Chore[],
  people: [MAYA, LEO, PARENT, GONE] as Person[],
  post: async (): Promise<unknown> => ({}),
};

const user = () => userEvent.setup();
const reads = () => callsTo(mocks.api, 'GET');
const posts = () => callsTo(mocks.api, 'POST');

async function show() {
  const result = render(<Chores />);
  await screen.findByRole('heading', { name: 'Chores' });
  await screen.findByRole('button', { name: 'Add chore' });
  return result;
}

/** Shows the list with these chores. */
async function showWith(...chores: Chore[]) {
  server.chores = chores;
  return show();
}

const panel = () => screen.queryByTestId('panel');

beforeEach(() => {
  vi.clearAllMocks();
  server.chores = [chore()];
  server.people = [MAYA, LEO, PARENT, GONE];
  server.post = async () => ({});
  mocks.api.mockImplementation(async (method: string, path: string) => {
    if (method === 'GET') {
      return path === '/api/admin/chores' ? { chores: server.chores } : { people: server.people };
    }
    return server.post();
  });
});

describe('Chores loading and errors', () => {
  it('shows progress, and no Add button, until the lists arrive', () => {
    mocks.api.mockReturnValue(new Promise(() => {}));
    render(<Chores />);
    expect(screen.getByText('Loading chores')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add chore' })).toBeNull();
  });

  it('reads the chores and the people together', async () => {
    await show();
    expect(
      reads()
        .map((c) => c[1])
        .sort(),
    ).toEqual(['/api/admin/chores', '/api/admin/people']);
  });

  it('says it could not load, with no spinner and no Add button, when the chores fail', async () => {
    mocks.api.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/chores') throw new Error('boom');
      return { people: [] };
    });
    render(<Chores />);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.queryByText('Loading chores')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add chore' })).toBeNull();
  });

  it('says it could not load when only the people fail, rather than showing a list with no kids', async () => {
    mocks.api.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/people') throw new Error('boom');
      return { chores: [chore()] };
    });
    render(<Chores />);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.queryByText('Dishes')).toBeNull();
  });
});

describe('Chores list', () => {
  it('says there are none, with the way to add one, when the list is empty', async () => {
    await showWith();
    expect(screen.getByText('No chores yet. Add the first one.')).toBeTruthy();
    expect(screen.queryByText('No chores match that search.')).toBeNull();
    expect(pageButton('Add chore')).toBeTruthy();
  });

  it('lists the chores A to Z by title, ignoring case, whatever order the server sent', async () => {
    await showWith(
      chore({ id: 1, title: 'cherry pick' }),
      chore({ id: 2, title: 'Banana peel' }),
      chore({ id: 3, title: 'apple core' }),
      chore({ id: 4, title: 'Zebra' }),
    );
    expect(cardOrder(['apple core', 'Banana peel', 'cherry pick', 'Zebra'])).toEqual([
      'apple core',
      'Banana peel',
      'cherry pick',
      'Zebra',
    ]);
  });

  it('shows an Edit button for each chore, named for it', async () => {
    await showWith(chore({ id: 1, title: 'Dishes' }), chore({ id: 2, title: 'Laundry' }));
    expect(screen.getByLabelText('Edit Dishes')).toBeTruthy();
    expect(screen.getByLabelText('Edit Laundry')).toBeTruthy();
  });

  it('words each kind of schedule', async () => {
    await showWith(
      chore({ id: 1, title: 'Daily', cadence: { type: 'daily' } }),
      chore({ id: 2, title: 'Weekdays', cadence: { type: 'weekdays', days: [1, 3, 5] } }),
      chore({ id: 3, title: 'Weekly', cadence: { type: 'weekly' } }),
      chore({ id: 4, title: 'Monthly', cadence: { type: 'monthly' } }),
      chore({ id: 5, title: 'Once', kind: 'adhoc', cadence: null, dueOn: null }),
      chore({ id: 6, title: 'Due', kind: 'adhoc', cadence: null, dueOn: '2026-11-30' }),
    );
    expect(within(cardOf('Daily')).getByText('Every day')).toBeTruthy();
    expect(within(cardOf('Weekdays')).getByText('Mon, Wed, Fri')).toBeTruthy();
    expect(within(cardOf('Weekly')).getByText('Every week')).toBeTruthy();
    expect(within(cardOf('Monthly')).getByText('Every month')).toBeTruthy();
    expect(within(cardOf('Once')).getByText('One time')).toBeTruthy();
    expect(within(cardOf('Due')).getByText('One time, due Nov 30')).toBeTruthy();
  });

  it('lists the kids A to Z, or says no kids yet', async () => {
    await showWith(
      chore({ id: 1, title: 'Both', kids: [MAYA_REF, LEO_REF] }),
      chore({ id: 2, title: 'One', kids: [MAYA_REF] }),
      chore({ id: 3, title: 'Nobody', kids: [] }),
    );
    expect(within(cardOf('Both')).getByText('Leo and Maya')).toBeTruthy();
    expect(within(cardOf('One')).getByText('Maya')).toBeTruthy();
    expect(within(cardOf('Nobody')).getByText('No kids yet')).toBeTruthy();
  });

  it('shows the category as a tag, and none for an uncategorized chore', async () => {
    await showWith(
      chore({ id: 1, title: 'Study', category: 'learning' }),
      chore({ id: 2, title: 'Plain', category: null }),
    );
    expect(within(cardOf('Study')).getByText('Learning')).toBeTruthy();
    expect(within(cardOf('Plain')).queryByText('Learning')).toBeNull();
    expect(cardOf('Plain').querySelectorAll('.cds--tag')).toHaveLength(1);
  });

  it('says a note is required only when it is', async () => {
    await showWith(
      chore({ id: 1, title: 'Needs', requireNote: true }),
      chore({ id: 2, title: 'Free', requireNote: false }),
      chore({ id: 3, title: 'Unset' }),
    );
    expect(within(cardOf('Needs')).getByText('Note required')).toBeTruthy();
    expect(within(cardOf('Free')).queryByText('Note required')).toBeNull();
    expect(within(cardOf('Unset')).queryByText('Note required')).toBeNull();
  });
});

describe('Chores prices', () => {
  it('shows a flat price as dollars from cents', async () => {
    await showWith(
      chore({ id: 1, title: 'Small', valueCents: 5 }),
      chore({ id: 2, title: 'Medium', valueCents: 1250 }),
      chore({ id: 3, title: 'Free', valueCents: 0 }),
    );
    expect(within(cardOf('Small')).getByText('$0.05')).toBeTruthy();
    expect(within(cardOf('Medium')).getByText('$12.50')).toBeTruthy();
    expect(within(cardOf('Free')).getByText('$0.00')).toBeTruthy();
  });

  it('shows one price when every kid is paid the same', async () => {
    await showWith(
      chore({
        title: 'Same',
        valueCents: 100,
        kids: [
          { ...MAYA_REF, valueCents: 100 },
          { ...LEO_REF, valueCents: 100 },
        ],
      }),
    );
    const card = cardOf('Same');
    expect(within(card).getByText('$1.00')).toBeTruthy();
    expect(within(card).getByText('Leo and Maya')).toBeTruthy();
  });

  it("uses the chore's price for a kid with no price of their own", async () => {
    await showWith(
      chore({
        title: 'Mixed',
        valueCents: 100,
        kids: [{ ...MAYA_REF, valueCents: 250 }, LEO_REF],
      }),
    );
    const card = cardOf('Mixed');
    expect(within(card).getByText('Leo · $1.00')).toBeTruthy();
    expect(within(card).getByText('Maya · $2.50')).toBeTruthy();
  });

  it('shows each kid with their own price, A to Z, and no names line, when the prices differ', async () => {
    await showWith(
      chore({
        title: 'Split',
        valueCents: 100,
        kids: [
          { ...MAYA_REF, valueCents: 150 },
          { ...LEO_REF, valueCents: 75 },
        ],
      }),
    );
    const card = cardOf('Split');
    expect(within(card).getByText('Leo · $0.75')).toBeTruthy();
    expect(within(card).getByText('Maya · $1.50')).toBeTruthy();
    expect(within(card).queryByText('Leo and Maya')).toBeNull();
    expect(card.textContent).not.toContain('No kids yet');
  });

  it('does not split the price for a single kid', async () => {
    await showWith(chore({ title: 'Solo', kids: [{ ...MAYA_REF, valueCents: 300 }] }));
    const card = cardOf('Solo');
    expect(within(card).getByText('$3.00')).toBeTruthy();
    expect(within(card).getByText('Maya')).toBeTruthy();
  });

  it('shows the range of the sizes, and how many, for a chore with sizes', async () => {
    await showWith(
      chore({
        title: 'Sized',
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Medium', valueCents: 50 },
          { label: 'Large', valueCents: 100 },
        ],
      }),
    );
    const card = cardOf('Sized');
    expect(within(card).getByText('$0.25–$1.00')).toBeTruthy();
    expect(within(card).getByText('3 sizes')).toBeTruthy();
  });

  it('shows one price, not a range, when every size costs the same', async () => {
    await showWith(
      chore({
        title: 'Even',
        tiers: [
          { label: 'A', valueCents: 50 },
          { label: 'B', valueCents: 50 },
        ],
      }),
    );
    const card = cardOf('Even');
    expect(within(card).getByText('$0.50')).toBeTruthy();
    expect(within(card).getByText('2 sizes')).toBeTruthy();
  });

  it('treats a single size as a flat price, with no sizes tag', async () => {
    await showWith(
      chore({ title: 'One size', valueCents: 80, tiers: [{ label: 'A', valueCents: 40 }] }),
    );
    const card = cardOf('One size');
    expect(within(card).getByText('$0.80')).toBeTruthy();
    expect(card.textContent).not.toContain('sizes');
  });

  it('shows the sizes, not a price for each kid, when a chore has both', async () => {
    await showWith(
      chore({
        title: 'Both',
        valueCents: 100,
        tiers: [
          { label: 'S', valueCents: 25 },
          { label: 'L', valueCents: 100 },
        ],
        kids: [
          { ...MAYA_REF, valueCents: 150 },
          { ...LEO_REF, valueCents: 75 },
        ],
      }),
    );
    const card = cardOf('Both');
    expect(within(card).getByText('$0.25–$1.00')).toBeTruthy();
    expect(within(card).getByText('Leo and Maya')).toBeTruthy();
    expect(card.textContent).not.toContain('Maya · ');
  });
});

describe('Chores streak goal tags', () => {
  const tagsOf = (title: string) =>
    Array.from(cardOf(title).querySelectorAll('.cds--tag--teal')).map((t) => t.textContent);

  it('shows nothing when the chore has no streak goal', async () => {
    await showWith(chore({ title: 'Plain' }));
    expect(tagsOf('Plain')).toEqual([]);
  });

  it('shows the days a week, and the bonus in dollars from cents when there is one', async () => {
    await showWith(
      chore({ id: 1, title: 'No bonus', weeklyTargetDays: 5, weeklyBonusCents: 0 }),
      chore({ id: 2, title: 'Bonus', weeklyTargetDays: 3, weeklyBonusCents: 250 }),
      chore({ id: 3, title: 'Unset bonus', weeklyTargetDays: 7 }),
    );
    expect(tagsOf('No bonus')).toEqual(['5d/wk']);
    expect(tagsOf('Bonus')).toEqual(['3d/wk · +$2.50']);
    expect(tagsOf('Unset bonus')).toEqual(['7d/wk']);
  });

  it('shows the weeks a month for a monthly goal', async () => {
    await showWith(
      chore({ id: 1, title: 'Every', monthlyTargetWeeks: 0, weeklyBonusCents: 100 }),
      chore({ id: 2, title: 'Three', monthlyTargetWeeks: 3 }),
      chore({ id: 3, title: 'Four', monthlyTargetWeeks: 4 }),
    );
    expect(tagsOf('Every')).toEqual(['Every wk/mo · +$1.00']);
    expect(tagsOf('Three')).toEqual(['3 wks/mo']);
    expect(tagsOf('Four')).toEqual(['4 wks/mo']);
  });

  it('shows the weekly goal, not the monthly one, when both are set', async () => {
    await showWith(chore({ title: 'Both', weeklyTargetDays: 4, monthlyTargetWeeks: 3 }));
    expect(tagsOf('Both')).toEqual(['4d/wk']);
  });

  it('does not name the kids when every kid has the goal', async () => {
    await showWith(
      chore({
        title: 'All',
        weeklyTargetDays: 5,
        weeklyBonusCents: 100,
        kids: [
          { ...MAYA_REF, habitEnabled: true },
          { ...LEO_REF, habitEnabled: true },
        ],
      }),
    );
    expect(tagsOf('All')).toEqual(['5d/wk · +$1.00']);
  });

  it('names the one kid who has the goal when some kids do not', async () => {
    await showWith(
      chore({
        title: 'Some',
        weeklyTargetDays: 5,
        weeklyBonusCents: 100,
        kids: [
          { ...MAYA_REF, habitEnabled: true },
          { ...LEO_REF, habitEnabled: false },
        ],
      }),
    );
    expect(tagsOf('Some')).toEqual(['5d/wk · Maya · +$1.00']);
  });

  it('gives the bonus once, then one tag per kid, when several but not all kids have the goal', async () => {
    await showWith(
      chore({
        title: 'Two of three',
        weeklyTargetDays: 5,
        weeklyBonusCents: 100,
        kids: [
          { ...MAYA_REF, habitEnabled: true },
          { ...LEO_REF, habitEnabled: true },
          { id: 6, name: 'Ava', habitEnabled: false },
        ],
      }),
    );
    expect(tagsOf('Two of three')).toEqual(['5d/wk · +$1.00', 'Leo', 'Maya']);
  });

  it('gives each kid their own bonus when the bonuses differ, and just the name when a kid has none', async () => {
    await showWith(
      chore({
        title: 'Different',
        weeklyTargetDays: 5,
        weeklyBonusCents: 100,
        kids: [
          { ...MAYA_REF, weeklyBonusCents: 300 },
          { ...LEO_REF, weeklyBonusCents: 0 },
        ],
      }),
    );
    expect(tagsOf('Different')).toEqual(['5d/wk', 'Leo', 'Maya +$3.00']);
  });

  it("uses the chore's bonus for a kid with no bonus of their own", async () => {
    await showWith(
      chore({
        title: 'Fallback',
        weeklyTargetDays: 5,
        weeklyBonusCents: 100,
        kids: [{ ...MAYA_REF, weeklyBonusCents: 300 }, LEO_REF],
      }),
    );
    expect(tagsOf('Fallback')).toEqual(['5d/wk', 'Leo +$1.00', 'Maya +$3.00']);
  });

  it('counts a kid with the goal switched off as having no goal, but one with it unset as having it', async () => {
    await showWith(
      chore({
        title: 'Unset',
        weeklyTargetDays: 3,
        weeklyBonusCents: 200,
        kids: [{ ...MAYA_REF }, { ...LEO_REF, habitEnabled: false }],
      }),
    );
    expect(tagsOf('Unset')).toEqual(['3d/wk · Maya · +$2.00']);
  });
});

describe('Chores search', () => {
  beforeEach(() => {
    server.chores = [
      chore({ id: 1, title: 'Dishes' }),
      chore({ id: 2, title: 'Laundry' }),
      chore({ id: 3, title: 'DISHWASHER load' }),
    ];
  });

  it('keeps only the chores whose title contains the text, ignoring case and outer spaces', async () => {
    const u = user();
    await show();
    await u.type(screen.getByRole('searchbox'), '  dish ');
    expect(screen.getByText('Dishes')).toBeTruthy();
    expect(screen.getByText('DISHWASHER load')).toBeTruthy();
    expect(screen.queryByText('Laundry')).toBeNull();
    await u.clear(screen.getByRole('searchbox'));
    await u.type(screen.getByRole('searchbox'), 'WASHER');
    expect(screen.getByText('DISHWASHER load')).toBeTruthy();
    expect(screen.queryByText('Dishes')).toBeNull();
  });

  it('says nothing matches, not that there are none, then brings the list back when cleared', async () => {
    const u = user();
    await show();
    await u.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('No chores match that search.')).toBeTruthy();
    expect(screen.queryByText('No chores yet. Add the first one.')).toBeNull();
    await u.click(screen.getByRole('button', { name: /clear search/i }));
    expect(screen.queryByText('No chores match that search.')).toBeNull();
    expect(screen.getByText('Laundry')).toBeTruthy();
  });

  it('does not search the kids or the description', async () => {
    const u = user();
    server.chores = [chore({ id: 1, title: 'Dishes', description: 'secret', kids: [MAYA_REF] })];
    await show();
    await u.type(screen.getByRole('searchbox'), 'maya');
    expect(screen.getByText('No chores match that search.')).toBeTruthy();
    await u.clear(screen.getByRole('searchbox'));
    await u.type(screen.getByRole('searchbox'), 'secret');
    expect(screen.getByText('No chores match that search.')).toBeTruthy();
  });

  it('keeps the matches A to Z', async () => {
    const u = user();
    server.chores = [
      chore({ id: 1, title: 'Wash car' }),
      chore({ id: 2, title: 'wash dog' }),
      chore({ id: 3, title: 'Wash bike' }),
      chore({ id: 4, title: 'Other' }),
    ];
    await show();
    await u.type(screen.getByRole('searchbox'), 'wash');
    expect(cardOrder(['Wash bike', 'Wash car', 'wash dog', 'Other'])).toEqual([
      'Wash bike',
      'Wash car',
      'wash dog',
    ]);
  });
});

describe('Chores side panel', () => {
  it('opens empty for a new chore, offering only the active kids', async () => {
    const u = user();
    await show();
    expect(panel()).toBeNull();
    await u.click(pageButton('Add chore'));
    expect(within(panel()!).getByText('Panel for a new chore')).toBeTruthy();
    // Not the parent, and not the kid who was turned off.
    expect(within(panel()!).getByText('Kids offered: Maya, Leo')).toBeTruthy();
  });

  it('opens on the chore whose Edit was pressed', async () => {
    const u = user();
    await showWith(chore({ id: 1, title: 'Dishes' }), chore({ id: 2, title: 'Laundry' }));
    await u.click(screen.getByLabelText('Edit Laundry'));
    expect(within(panel()!).getByText('Panel for Laundry')).toBeTruthy();
  });

  it('starts fresh for a different chore instead of keeping the last one', async () => {
    const u = user();
    await showWith(chore({ id: 1, title: 'Dishes' }), chore({ id: 2, title: 'Laundry' }));
    await u.click(screen.getByLabelText('Edit Dishes'));
    expect(within(panel()!).getByText('Panel for Dishes')).toBeTruthy();
    await u.click(screen.getByLabelText('Edit Laundry'));
    expect(within(panel()!).getByText('Panel for Laundry')).toBeTruthy();
    await u.click(pageButton('Add chore'));
    expect(within(panel()!).getByText('Panel for a new chore')).toBeTruthy();
  });

  it('closes without sending or reading anything', async () => {
    const u = user();
    await show();
    await u.click(pageButton('Add chore'));
    const readsBefore = reads().length;
    await u.click(screen.getByRole('button', { name: 'Panel close' }));
    expect(panel()).toBeNull();
    expect(reads()).toHaveLength(readsBefore);
    expect(posts()).toHaveLength(0);
  });

  it('closes after a save and reads the list again, so the change shows', async () => {
    const u = user();
    await show();
    await u.click(pageButton('Add chore'));
    server.chores = [chore({ id: 1, title: 'Dishes' }), chore({ id: 7, title: 'Brand new' })];
    await u.click(screen.getByRole('button', { name: 'Panel saved' }));
    expect(panel()).toBeNull();
    expect(await screen.findByText('Brand new')).toBeTruthy();
  });
});

describe('Chores archiving', () => {
  async function askToArchive(title = 'Dishes') {
    const u = user();
    await show();
    await u.click(screen.getByLabelText(`Edit ${title}`));
    await u.click(screen.getByRole('button', { name: 'Panel archive' }));
    return u;
  }

  it('closes the panel first, then asks, naming the chore, and sends nothing yet', async () => {
    await askToArchive();
    expect(panel()).toBeNull();
    const dialog = within(openDialog()!);
    expect(dialog.getByText('Archive this chore?')).toBeTruthy();
    expect(
      dialog.getByText(/Dishes will disappear from the chore list and from the kids/),
    ).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it('sends nothing and keeps the chore when the parent cancels', async () => {
    const u = await askToArchive();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Cancel' }));
    expect(openDialog()).toBeNull();
    expect(posts()).toHaveLength(0);
    expect(screen.getByText('Dishes')).toBeTruthy();
  });

  it('archives the chore by id, closes the question and reads the list again', async () => {
    const u = await askToArchive();
    server.chores = [];
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(screen.getByText('No chores yet. Add the first one.')).toBeTruthy());
    expect(posts()).toHaveLength(1);
    expect(posts()[0]![1]).toBe('/api/admin/chores/1/archive');
    expect(openDialog()).toBeNull();
  });

  it('archives the one that was chosen when there are several', async () => {
    server.chores = [chore({ id: 1, title: 'Dishes' }), chore({ id: 2, title: 'Laundry' })];
    const u = await askToArchive('Laundry');
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1]).toBe('/api/admin/chores/2/archive');
  });

  it('says it could not archive, closes the question and keeps the chore when it fails', async () => {
    server.post = async () => {
      throw new Error('boom');
    };
    const u = await askToArchive();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('Could not archive that chore.')).toBeTruthy();
    expect(openDialog()).toBeNull();
    expect(screen.getByText('Dishes')).toBeTruthy();
    // Only the first read of each list: no reload after a failure.
    expect(reads()).toHaveLength(2);
  });

  it('clears the archive error when the next try works', async () => {
    server.post = async () => {
      throw new Error('boom');
    };
    const u = await askToArchive();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    await screen.findByText('Could not archive that chore.');
    server.post = async () => ({});
    await u.click(screen.getByLabelText('Edit Dishes'));
    await u.click(screen.getByRole('button', { name: 'Panel archive' }));
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(screen.queryByText('Could not archive that chore.')).toBeNull());
    expect(posts()).toHaveLength(2);
  });
});
