// Tests for the parent page for countdown challenges and chore badges
// (src/web/views/ChallengesAndBadges.tsx), rendered in happy-dom (ADR 0039). Only the network is
// replaced: `api` answers by URL, so the page and its two side panels run for real. The page sets
// what a kid is paid for finishing a challenge or reaching a badge tier, so what these tests protect
// is that the dollars a parent types become the right whole cents in the right request, that a
// typo or a bad date is caught before it is sent, and that every state of the page says what is
// going on: loading, empty, failed to load, and failed to save.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chore, ChoreBadgeRecord, CountdownChallengeRecord } from '../../../src/web/api';
import { householdToday } from '../../../src/web/lib/format';
import { callsTo, openDialog, pageButton, pageButtons } from '../helpers';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: apiMock,
}));

import { ApiError } from '../../../src/web/api';
import { ChallengesAndBadges } from '../../../src/web/views/achievements/ChallengesAndBadges';

function chore(over: Partial<Chore> = {}): Chore {
  return {
    id: 1,
    title: 'Reading',
    description: '',
    valueCents: 100,
    maxPerPeriod: 1,
    icon: null,
    category: null,
    kind: 'recurring',
    cadence: { type: 'daily' },
    endsOn: null,
    dueOn: null,
    kids: [{ id: 1, name: 'Maya' }],
    ...over,
  };
}

function challenge(over: Partial<CountdownChallengeRecord> = {}): CountdownChallengeRecord {
  return {
    id: 10,
    title: 'Christmas Practice Challenge',
    description: '',
    startsOn: '2027-12-01',
    endsOn: '2027-12-25',
    targetCount: 12,
    bonusCents: 500,
    icon: null,
    archived: false,
    createdAt: 0,
    choreIds: [],
    choreTitles: [],
    ...over,
  };
}

function badge(over: Partial<ChoreBadgeRecord> = {}): ChoreBadgeRecord {
  return {
    id: 20,
    templateId: 1,
    choreTitle: 'Reading',
    choreIcon: null,
    choreWeeklyTargetDays: null,
    title: 'Bookworm',
    description: '',
    seasonLabel: '',
    metric: 'total_completions',
    threshold: 7,
    bonusCents: 100,
    icon: null,
    startsOn: '2020-01-01',
    endsOn: null,
    archived: false,
    createdAt: 0,
    ...over,
  };
}

interface Data {
  chores: Chore[];
  challenges: CountdownChallengeRecord[];
  badges: ChoreBadgeRecord[];
}

const empty: Data = { chores: [], challenges: [], badges: [] };

/** Answers each of the three reads by URL and every write with `{}`. `data` is what the next read says. */
function serve(initial: Partial<Data> = {}) {
  const data: Data = { ...empty, ...initial };
  apiMock.mockImplementation((method: string, url: string) => {
    if (method !== 'GET') return Promise.resolve({});
    if (url === '/api/admin/chores') return Promise.resolve({ chores: data.chores });
    if (url === '/api/admin/challenges') return Promise.resolve({ challenges: data.challenges });
    if (url === '/api/admin/chore-badges') return Promise.resolve({ badges: data.badges });
    return Promise.reject(new Error(`unexpected read ${url}`));
  });
  return data;
}

/** Like `serve`, but every write calls `fail` and rejects with whatever it returns. */
function serveFailingWrites(initial: Partial<Data>, fail: () => unknown) {
  serve(initial);
  const reads = apiMock.getMockImplementation()!;
  apiMock.mockImplementation((method: string, url: string) =>
    method === 'GET' ? reads(method, url) : Promise.reject(fail()),
  );
}

const user = () => userEvent.setup();
type User = ReturnType<typeof user>;

async function open(data: Partial<Data> = {}) {
  serve(data);
  render(<ChallengesAndBadges />);
  await waitFor(() => expect(screen.queryByText('Loading')).toBeNull());
}

async function openBadges(u: User, data: Partial<Data> = {}) {
  await open(data);
  await u.click(screen.getByRole('tab', { name: 'Chore badges' }));
}

const textbox = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const saveButton = () => screen.getByRole('button', { name: /^(Save|Saving)$/ });
const lastWrite = () => callsTo(apiMock, 'POST').at(-1) ?? callsTo(apiMock, 'PUT').at(-1);
const reads = () => callsTo(apiMock, 'GET').length;

async function replace(u: User, label: string, text: string) {
  await u.clear(textbox(label));
  if (text !== '') await u.type(textbox(label), text);
}

function setDate(label: string, value: string) {
  fireEvent.change(textbox(label), { target: { value } });
}

/** The fieldset with this legend, so one group's chips are not confused with another's. */
function group(legend: string): HTMLElement {
  const found = screen.getByText(legend).closest('fieldset');
  if (!found) throw new Error(`No group called "${legend}"`);
  return found;
}

/** The card of one challenge or badge, so a test looks only at its own tags and amounts. */
function card(title: string): HTMLElement {
  const found = screen.getByRole('heading', { name: title }).closest<HTMLElement>('.cds--tile');
  if (!found) throw new Error(`"${title}" is not in a card`);
  return found;
}

const today = householdToday();
const tomorrow = householdToday(1);
const nextWeek = householdToday(7);
const lastWeek = householdToday(-7);
const lastMonth = householdToday(-30);
const nextChristmas =
  today <= `${today.slice(0, 4)}-12-25`
    ? `${today.slice(0, 4)}-12-25`
    : `${Number(today.slice(0, 4)) + 1}-12-25`;

beforeEach(() => {
  apiMock.mockReset();
});

describe('ChallengesAndBadges loading, empty and error states', () => {
  it('shows a loading indicator until the lists arrive', async () => {
    let release: (v: unknown) => void = () => undefined;
    apiMock.mockReturnValue(new Promise((r) => (release = r)));
    render(<ChallengesAndBadges />);
    expect(screen.getByText('Loading')).toBeTruthy();
    expect(screen.queryByText(/No countdown challenges yet/)).toBeNull();

    release({ chores: [], challenges: [challenge()], badges: [] });
    expect(await screen.findByText('Christmas Practice Challenge')).toBeTruthy();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('reads the chores, the challenges and the badges', async () => {
    await open();
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/admin/chores');
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/admin/challenges');
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/admin/chore-badges');
  });

  it.each([
    ['a server error', new ApiError(500, 'server_error')],
    ['being offline', new TypeError('offline')],
  ])('says so, instead of an endless spinner, when the page cannot load (%s)', async (_, err) => {
    apiMock.mockRejectedValue(err);
    render(<ChallengesAndBadges />);
    expect(
      await screen.findByText('Could not load challenges and badges. Try again.'),
    ).toBeTruthy();
    // The lists never arrived, so the page keeps saying it is loading rather than showing "none yet".
    expect(screen.queryByText(/No countdown challenges yet/)).toBeNull();
  });

  it('is on Challenges first, with a friendly line when there are none', async () => {
    await open();
    expect(screen.getByText(/No countdown challenges yet/)).toBeTruthy();
    expect(pageButton('Add challenge')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add chore badge' })).toBeNull();
  });

  it('has a friendly line on the Chore badges tab when there are none', async () => {
    const u = user();
    await openBadges(u, { chores: [chore()] });
    expect(screen.getByText(/No chore badges yet/)).toBeTruthy();
    expect(pageButton('Add chore badge')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add challenge' })).toBeNull();
  });

  it('cannot add a badge until there is a chore to put it on', async () => {
    const u = user();
    await openBadges(u, { chores: [] });
    expect(pageButton('Add chore badge').disabled).toBe(true);
  });
});

describe('ChallengesAndBadges the challenge list', () => {
  it('shows each challenge with its dates, goal, bonus in dollars and chores', async () => {
    await open({
      challenges: [
        challenge({
          description: 'Practice before Christmas.',
          targetCount: 12,
          bonusCents: 550,
          choreTitles: ['Piano', 'Reading'],
        }),
      ],
    });
    const c = card('Christmas Practice Challenge');
    expect(within(c).getByText('Dec 1 – Dec 25')).toBeTruthy();
    expect(within(c).getByText('Practice before Christmas.')).toBeTruthy();
    expect(within(c).getByText('Goal: 12')).toBeTruthy();
    expect(within(c).getByText('+$5.50')).toBeTruthy();
    expect(within(c).getByText('Piano, Reading')).toBeTruthy();
  });

  it('says "Any approved chore" when the challenge is not tied to chores', async () => {
    await open({ challenges: [challenge({ choreTitles: [] })] });
    expect(
      within(card('Christmas Practice Challenge')).getByText('Any approved chore'),
    ).toBeTruthy();
  });

  it('leaves out the note when there is none', async () => {
    await open({ challenges: [challenge({ description: '' })] });
    expect(card('Christmas Practice Challenge').querySelector('.card-desc')).toBeNull();
  });
});

describe('ChallengesAndBadges the badge list', () => {
  it('groups badges under their chore, in the order the Worker sent them', async () => {
    const u = user();
    await openBadges(u, {
      chores: [chore()],
      badges: [
        badge({ id: 1, choreTitle: 'Reading', title: 'Bookworm' }),
        badge({ id: 2, choreTitle: 'Piano', title: 'Maestro' }),
        badge({ id: 3, choreTitle: 'Reading', title: 'Page Turner' }),
      ],
    });
    const groupTitles = document.querySelectorAll('.badge-group-title');
    expect(Array.from(groupTitles).map((h) => h.textContent)).toEqual(['Reading', 'Piano']);
    const reading = groupTitles[0]!.parentElement!;
    expect(
      within(reading)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['Bookworm', 'Page Turner']);
  });

  it.each([
    ['day_streak', 1, '1-day streak', 'Consecutive days'],
    ['day_streak', 5, '5-day streak', 'Consecutive days'],
    ['weekly_streak', 1, '1 week in a row', 'Weekly goals in a row'],
    ['weekly_streak', 3, '3 weeks in a row', 'Weekly goals in a row'],
    ['total_completions', 1, '1 time done', 'Total times completed'],
    ['total_completions', 7, '7 times done', 'Total times completed'],
  ] as const)('describes a %s badge at %i in words', async (metric, threshold, words, label) => {
    const u = user();
    await openBadges(u, { chores: [chore()], badges: [badge({ metric, threshold })] });
    const c = card('Bookworm');
    expect(within(c).getByText(words)).toBeTruthy();
    expect(within(c).getByText(label)).toBeTruthy();
  });

  it('shows the payout in dollars, or "Trophy" when the badge pays nothing', async () => {
    const u = user();
    await openBadges(u, {
      chores: [chore()],
      badges: [
        badge({ id: 1, title: 'Paid', bonusCents: 250 }),
        badge({ id: 2, title: 'Honor', bonusCents: 0 }),
      ],
    });
    expect(within(card('Paid')).getByText('+$2.50')).toBeTruthy();
    expect(within(card('Honor')).getByText('Trophy')).toBeTruthy();
  });

  it('shows the season, the sizes it is limited to, and when it counts', async () => {
    const u = user();
    await openBadges(u, {
      chores: [chore()],
      badges: [
        badge({
          seasonLabel: '2027 Winter',
          qualifyingTiers: ['Medium', 'Large'],
          startsOn: '2027-01-05',
          endsOn: '2027-03-19',
        }),
      ],
    });
    const c = card('Bookworm');
    expect(within(c).getByText('2027 Winter')).toBeTruthy();
    expect(within(c).getByText('Medium, Large only')).toBeTruthy();
    expect(within(c).getByText('Jan 5 – Mar 19')).toBeTruthy();
  });

  it('says "Counts from" when there is no end date', async () => {
    const u = user();
    await openBadges(u, { chores: [chore()], badges: [badge({ startsOn: '2020-02-03' })] });
    expect(within(card('Bookworm')).getByText('Counts from Feb 3')).toBeTruthy();
  });

  it('marks a badge that starts later as queued, and one that is over as ended', async () => {
    const u = user();
    await openBadges(u, {
      chores: [chore()],
      badges: [
        badge({ id: 1, title: 'Later', startsOn: nextWeek }),
        badge({ id: 2, title: 'Over', startsOn: lastMonth, endsOn: lastWeek }),
        badge({ id: 3, title: 'Now', startsOn: lastWeek, endsOn: nextWeek }),
      ],
    });
    expect(within(card('Later')).getByText(/^Queued · starts /)).toBeTruthy();
    expect(within(card('Later')).queryByText(/^Ended /)).toBeNull();
    expect(within(card('Over')).getByText(/^Ended /)).toBeTruthy();
    expect(within(card('Over')).queryByText(/^Queued/)).toBeNull();
    expect(within(card('Now')).queryByText(/^Queued/)).toBeNull();
    expect(within(card('Now')).queryByText(/^Ended /)).toBeNull();
  });

  it('does not mark a badge that ends today as ended', async () => {
    const u = user();
    await openBadges(u, {
      chores: [chore()],
      badges: [badge({ startsOn: lastWeek, endsOn: today })],
    });
    expect(within(card('Bookworm')).queryByText(/^Ended /)).toBeNull();
  });
});

describe('ChallengesAndBadges adding a challenge', () => {
  it('opens an empty form with a $5.00 bonus and a goal of 10, and no Archive button', async () => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    expect(screen.getAllByText('Add countdown challenge').length).toBeGreaterThan(0);
    expect(textbox('Challenge name').value).toBe('');
    expect(textbox('Completion bonus in dollars').value).toBe('5.00');
    expect(textbox('Approved completions needed').value).toBe('10');
    expect(textbox('Start date').value).toBe(today);
    expect(pageButtons('Archive')).toEqual([]);
    expect(screen.getByRole('button', { name: 'Fill Christmas Countdown preset' })).toBeTruthy();
  });

  it('closes without sending anything on Cancel', async () => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    await u.type(textbox('Challenge name'), 'Half typed');
    await u.click(pageButton('Cancel'));
    await waitFor(() => expect(screen.queryByLabelText('Challenge name')).toBeNull());
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it('asks for a name', async () => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    await u.click(saveButton());
    expect(screen.getByText('Enter a name for the challenge.')).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it('does not accept a name of only spaces', async () => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    await u.type(textbox('Challenge name'), '    ');
    await u.click(saveButton());
    expect(screen.getByText('Enter a name for the challenge.')).toBeTruthy();
  });

  it('asks for both dates', async () => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    await u.type(textbox('Challenge name'), 'Reading race');
    setDate('Countdown end date', '');
    await u.click(saveButton());
    expect(screen.getByText('Pick both a start date and an end date.')).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it('refuses an end date before the start date', async () => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    await u.type(textbox('Challenge name'), 'Reading race');
    setDate('Start date', nextWeek);
    setDate('Countdown end date', tomorrow);
    await u.click(saveButton());
    expect(screen.getByText('End date must be on or after the start date.')).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it('accepts a challenge that starts and ends on the same day', async () => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    await u.type(textbox('Challenge name'), 'One day');
    setDate('Start date', nextWeek);
    setDate('Countdown end date', nextWeek);
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject(['POST', '/api/admin/challenges', { startsOn: nextWeek }]);
  });

  it.each(['0', '501'])('refuses a goal of %s', async (text) => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    await u.type(textbox('Challenge name'), 'Reading race');
    await replace(u, 'Approved completions needed', text);
    await u.click(saveButton());
    expect(screen.getByText('Target must be a whole number from 1 to 500.')).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it.each(['', 'abc', '-1', '1.234', '1000.01', '5,00'])(
    'refuses %j as the bonus',
    async (text) => {
      const u = user();
      await open();
      await u.click(pageButton('Add challenge'));
      await u.type(textbox('Challenge name'), 'Reading race');
      await replace(u, 'Completion bonus in dollars', text);
      await u.click(saveButton());
      expect(screen.getByText('Enter the bonus as dollars, for example 5.00.')).toBeTruthy();
      expect(callsTo(apiMock, 'POST')).toEqual([]);
    },
  );

  it.each([
    ['5', 500],
    ['$5', 500],
    ['7.5', 750],
    ['0', 0],
    ['0.07', 7],
    ['1000', 100000],
  ])('turns the bonus %j into %i cents', async (text, cents) => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    await u.type(textbox('Challenge name'), 'Reading race');
    await replace(u, 'Completion bonus in dollars', text);
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject(['POST', '/api/admin/challenges', { bonusCents: cents }]);
  });

  it('sends the whole challenge, trimmed, and reads the lists again once saved', async () => {
    const u = user();
    await open({ chores: [chore({ id: 1, title: 'Reading' }), chore({ id: 2, title: 'Piano' })] });
    await u.click(pageButton('Add challenge'));
    await u.type(textbox('Challenge name'), '  Reading race  ');
    await u.type(textbox('Short note (optional)'), '  Read every day  ');
    setDate('Start date', tomorrow);
    setDate('Countdown end date', nextWeek);
    await replace(u, 'Approved completions needed', '20');
    await replace(u, 'Completion bonus in dollars', '2.5');
    await u.click(
      within(group('Qualifying chores (leave empty for any chore)')).getByText('Piano'),
    );
    const before = reads();
    await u.click(saveButton());
    expect(callsTo(apiMock, 'POST')).toEqual([
      [
        'POST',
        '/api/admin/challenges',
        {
          title: 'Reading race',
          profileTitle: '',
          description: 'Read every day',
          seasonLabel: '',
          startsOn: tomorrow,
          endsOn: nextWeek,
          targetCount: 20,
          bonusCents: 250,
          icon: 'trophy',
          choreIds: [2],
        },
      ],
    ]);
    // The panel closes and the list is read again, so the new challenge shows up.
    await waitFor(() => expect(screen.queryByLabelText('Challenge name')).toBeNull());
    expect(reads()).toBe(before + 3);
  });

  it('lists the chores to choose from by name, A to Z', async () => {
    const u = user();
    await open({
      chores: [
        chore({ id: 1, title: 'trash' }),
        chore({ id: 2, title: 'Dishes' }),
        chore({ id: 3, title: 'Apples' }),
      ],
    });
    await u.click(pageButton('Add challenge'));
    const names = Array.from(
      group('Qualifying chores (leave empty for any chore)').querySelectorAll('.chip-row > *'),
    ).map((e) => e.textContent);
    expect(names).toEqual(['Apples', 'Dishes', 'trash']);
  });

  it('fills the Christmas preset, tied to the learning chores', async () => {
    const u = user();
    await open({
      chores: [
        chore({ id: 1, title: 'Piano', category: 'learning' }),
        chore({ id: 2, title: 'Dishes', category: 'kitchen' }),
        chore({ id: 3, title: 'Reading', category: 'learning' }),
      ],
    });
    await u.click(pageButton('Add challenge'));
    await u.click(screen.getByRole('button', { name: 'Fill Christmas Countdown preset' }));
    expect(textbox('Challenge name').value).toBe('Christmas Practice Challenge');
    expect(textbox('Approved completions needed').value).toBe('12');
    expect(textbox('Completion bonus in dollars').value).toBe('5.00');
    expect(textbox('Start date').value).toBe(today);
    expect(textbox('Countdown end date').value).toBe(nextChristmas);
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject([
      'POST',
      '/api/admin/challenges',
      {
        title: 'Christmas Practice Challenge',
        startsOn: today,
        endsOn: nextChristmas,
        targetCount: 12,
        bonusCents: 500,
        choreIds: [1, 3],
      },
    ]);
  });

  it('targets the current year on or before Dec 25 and next year after Dec 25', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
      const u = user();
      await open();
      await u.click(pageButton('Add challenge'));
      await u.click(screen.getByRole('button', { name: 'Fill Christmas Countdown preset' }));
      expect(textbox('Countdown end date').value).toBe('2026-12-25');
      await u.click(saveButton());
      expect(lastWrite()).toMatchObject([
        'POST',
        '/api/admin/challenges',
        { endsOn: '2026-12-25', icon: 'badge-2026-christmas-practice' },
      ]);
      await waitFor(() => expect(screen.queryByLabelText('Challenge name')).toBeNull());

      vi.setSystemTime(new Date('2026-12-29T12:00:00Z'));
      await u.click(pageButton('Add challenge'));
      await u.click(screen.getByRole('button', { name: 'Fill Christmas Countdown preset' }));
      expect(textbox('Countdown end date').value).toBe('2027-12-25');
      await u.click(saveButton());
      expect(lastWrite()).toMatchObject([
        'POST',
        '/api/admin/challenges',
        { endsOn: '2027-12-25', icon: 'trophy' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the chores alone when the preset is used and no chore is a learning chore', async () => {
    const u = user();
    await open({ chores: [chore({ id: 2, title: 'Dishes', category: 'kitchen' })] });
    await u.click(pageButton('Add challenge'));
    await u.click(screen.getByRole('button', { name: 'Fill Christmas Countdown preset' }));
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject(['POST', '/api/admin/challenges', { choreIds: [] }]);
  });
});

describe('ChallengesAndBadges saving a challenge', () => {
  async function openFilledForm(u: User) {
    await u.click(pageButton('Add challenge'));
    await u.type(textbox('Challenge name'), 'Reading race');
  }

  it('explains a failed save and leaves the form ready to try again', async () => {
    const u = user();
    serveFailingWrites({}, () => new ApiError(400, 'bad_request'));
    render(<ChallengesAndBadges />);
    await waitFor(() => expect(screen.queryByText('Loading')).toBeNull());
    await openFilledForm(u);
    await u.click(saveButton());
    expect(
      await screen.findByText('Could not save that challenge. Check the fields and try again.'),
    ).toBeTruthy();
    expect(textbox('Challenge name').value).toBe('Reading race');
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
    expect(callsTo(apiMock, 'POST')).toHaveLength(1);
  });

  it('explains a save that failed because the connection dropped', async () => {
    const u = user();
    serveFailingWrites({}, () => new TypeError('offline'));
    render(<ChallengesAndBadges />);
    await waitFor(() => expect(screen.queryByText('Loading')).toBeNull());
    await openFilledForm(u);
    await u.click(saveButton());
    expect(
      await screen.findByText('Could not save that challenge. Check the fields and try again.'),
    ).toBeTruthy();
  });

  it('clears an earlier message when the next save is tried', async () => {
    const u = user();
    await open();
    await u.click(pageButton('Add challenge'));
    await u.click(saveButton());
    expect(screen.getByText('Enter a name for the challenge.')).toBeTruthy();
    await u.type(textbox('Challenge name'), 'Reading race');
    await u.click(saveButton());
    await waitFor(() => expect(screen.queryByText('Enter a name for the challenge.')).toBeNull());
  });

  it('shows Saving and ignores a second tap while the request is out', async () => {
    const u = user();
    await open();
    const reads = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((method: string, url: string) =>
      method === 'GET' ? reads(method, url) : new Promise(() => undefined),
    );
    await openFilledForm(u);
    await u.click(saveButton());
    const saving = screen.getByRole('button', { name: 'Saving' }) as HTMLButtonElement;
    expect(saving.disabled).toBe(true);
    await u.click(saving);
    expect(callsTo(apiMock, 'POST')).toHaveLength(1);
  });
});

describe('ChallengesAndBadges editing and archiving a challenge', () => {
  const stored = challenge({
    id: 10,
    title: 'Summer reading',
    description: 'Read daily',
    startsOn: nextWeek,
    endsOn: householdToday(40),
    targetCount: 30,
    bonusCents: 1250,
    icon: 'trophy',
    choreIds: [1],
    choreTitles: ['Reading'],
  });

  it('opens a stored challenge as "Edit countdown challenge", showing what is stored', async () => {
    const u = user();
    await open({ chores: [chore()], challenges: [stored] });
    await u.click(screen.getByLabelText('Edit Summer reading'));
    expect(screen.getAllByText('Edit countdown challenge').length).toBeGreaterThan(0);
    expect(textbox('Challenge name').value).toBe('Summer reading');
    expect(textbox('Short note (optional)').value).toBe('Read daily');
    expect(textbox('Start date').value).toBe(nextWeek);
    expect(textbox('Countdown end date').value).toBe(householdToday(40));
    expect(textbox('Approved completions needed').value).toBe('30');
    expect(textbox('Completion bonus in dollars').value).toBe('12.50');
    expect(screen.queryByRole('button', { name: 'Fill Christmas Countdown preset' })).toBeNull();
    expect(pageButton('Archive')).toBeTruthy();
  });

  it('sends the change to that challenge’s own address and reads the lists again', async () => {
    const u = user();
    await open({ chores: [chore()], challenges: [stored] });
    await u.click(screen.getByLabelText('Edit Summer reading'));
    await replace(u, 'Completion bonus in dollars', '15');
    const before = reads();
    await u.click(saveButton());
    expect(callsTo(apiMock, 'PUT')).toEqual([
      [
        'PUT',
        '/api/admin/challenges/10',
        {
          title: 'Summer reading',
          profileTitle: '',
          description: 'Read daily',
          seasonLabel: '',
          startsOn: nextWeek,
          endsOn: householdToday(40),
          targetCount: 30,
          bonusCents: 1500,
          icon: 'trophy',
          choreIds: [1],
        },
      ],
    ]);
    expect(callsTo(apiMock, 'POST')).toEqual([]);
    await waitFor(() => expect(reads()).toBe(before + 3));
  });

  it('asks before archiving, and changes nothing on Cancel', async () => {
    const u = user();
    await open({ chores: [chore()], challenges: [stored] });
    await u.click(screen.getByLabelText('Edit Summer reading'));
    await u.click(pageButton('Archive'));
    const dialog = openDialog()!;
    expect(within(dialog).getByText('Archive "Summer reading"?')).toBeTruthy();
    expect(
      within(dialog).getByText(/Anyone who already earned it keeps their trophy/),
    ).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
    await u.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it('archives the challenge once confirmed, then reads the lists again', async () => {
    const u = user();
    await open({ chores: [chore()], challenges: [stored] });
    await u.click(screen.getByLabelText('Edit Summer reading'));
    await u.click(pageButton('Archive'));
    const before = reads();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(callsTo(apiMock, 'POST')).toEqual([['POST', '/api/admin/challenges/10/archive']]),
    );
    await waitFor(() => expect(reads()).toBe(before + 3));
    await waitFor(() => expect(openDialog()).toBeNull());
  });

  it.each([
    ['a server error', new ApiError(500, 'server_error')],
    ['being offline', new TypeError('offline')],
  ])('says so when the archive fails (%s), and does not read again', async (_, err) => {
    const u = user();
    serveFailingWrites({ chores: [chore()], challenges: [stored] }, () => err);
    render(<ChallengesAndBadges />);
    await screen.findByText('Summer reading');
    await u.click(screen.getByLabelText('Edit Summer reading'));
    await u.click(pageButton('Archive'));
    const before = reads();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('Could not archive that challenge.')).toBeTruthy();
    expect(reads()).toBe(before);
    await waitFor(() => expect(openDialog()).toBeNull());
  });
});

describe('ChallengesAndBadges adding a badge ladder', () => {
  const reading = chore({ id: 1, title: 'Reading' });
  const piano = chore({ id: 2, title: 'Piano', weeklyTargetDays: 3 });

  async function openForm(u: User, chores: Chore[] = [reading, piano]) {
    await openBadges(u, { chores });
    await u.click(pageButton('Add chore badge'));
  }
  const names = () => screen.getAllByLabelText('Badge name') as HTMLInputElement[];
  const thresholds = () => screen.getAllByLabelText('Times done') as HTMLInputElement[];
  const payouts = () => screen.getAllByLabelText('Payout ($)') as HTMLInputElement[];

  /** The smallest valid ladder: both tiers named, and a start date that is not in the past. */
  async function fillValid(u: User) {
    await u.type(names()[0]!, 'Bookworm');
    await u.type(names()[1]!, 'Library legend');
    setDate('Start date', tomorrow);
    setDate('End date (optional)', '');
  }

  it('opens with two empty tiers, at 7 and 30 times for $1.00 and $3.00, and no Archive button', async () => {
    const u = user();
    await openForm(u);
    expect(screen.getAllByText('Add chore badge ladder').length).toBeGreaterThan(0);
    expect(names().map((n) => n.value)).toEqual(['', '']);
    expect(thresholds().map((t) => t.value)).toEqual(['7', '30']);
    expect(payouts().map((p) => p.value)).toEqual(['1.00', '3.00']);
    expect(screen.getByText('Tier 1')).toBeTruthy();
    expect(screen.getByText('Tier 2')).toBeTruthy();
    expect(pageButtons('Archive')).toEqual([]);
  });

  it('lists the chores by name, A to Z, with the first one chosen', async () => {
    const u = user();
    await openForm(u);
    const select = textbox('Chore') as unknown as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.text)).toEqual(['Piano', 'Reading']);
    expect(select.value).toBe('2');
  });

  it('closes without sending anything on Cancel', async () => {
    const u = user();
    await openForm(u);
    await u.type(names()[0]!, 'Half typed');
    await u.click(pageButton('Cancel'));
    await waitFor(() => expect(screen.queryByLabelText('Badge name')).toBeNull());
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it('asks for a name on every tier', async () => {
    const u = user();
    await openForm(u);
    await u.type(names()[0]!, 'Bookworm');
    setDate('Start date', tomorrow);
    await u.click(saveButton());
    expect(screen.getByText('Enter a fun badge name for every tier.')).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it('asks for a start date', async () => {
    const u = user();
    await openForm(u);
    await fillValid(u);
    setDate('Start date', '');
    await u.click(saveButton());
    expect(screen.getByText('Pick a start date.')).toBeTruthy();
  });

  it('allows a start date in the past so parents can backdate a mid-season ladder', async () => {
    const u = user();
    await openForm(u);
    await fillValid(u);
    setDate('Start date', lastWeek);
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject(['POST', '/api/admin/chore-badges', { startsOn: lastWeek }]);
  });

  it('accepts a badge that starts today', async () => {
    const u = user();
    await openForm(u);
    await fillValid(u);
    setDate('Start date', today);
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject(['POST', '/api/admin/chore-badges', { startsOn: today }]);
  });

  it('refuses an end date before the start date', async () => {
    const u = user();
    await openForm(u);
    await fillValid(u);
    setDate('Start date', nextWeek);
    setDate('End date (optional)', tomorrow);
    await u.click(saveButton());
    expect(screen.getByText('End date must be on or after the start date.')).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it.each(['0', '3651'])('refuses %s times as a tier threshold', async (text) => {
    const u = user();
    await openForm(u);
    await fillValid(u);
    await u.clear(thresholds()[1]!);
    await u.type(thresholds()[1]!, text);
    await u.click(saveButton());
    expect(
      screen.getByText('Every tier threshold must be a whole number from 1 to 3,650.'),
    ).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it.each(['', 'abc', '-1', '1.234', '1000.01'])('refuses %j as a tier payout', async (text) => {
    const u = user();
    await openForm(u);
    await fillValid(u);
    await u.clear(payouts()[0]!);
    if (text !== '') await u.type(payouts()[0]!, text);
    await u.click(saveButton());
    expect(screen.getByText('Enter each tier bonus as dollars, for example 1.00.')).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it('needs a weekly goal on the chore before it can count weekly goals in a row', async () => {
    const u = user();
    await openForm(u);
    await u.selectOptions(screen.getByLabelText('Chore'), 'Reading');
    await fillValid(u);
    await u.selectOptions(screen.getByLabelText('How kids earn it'), 'weekly_streak');
    await u.click(saveButton());
    expect(
      screen.getByText(
        'Enable a Weekly streak goal on this chore in Manage chores before using Weekly goals in a row.',
      ),
    ).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it('sends the ladder in cents for a chore that does have a weekly goal', async () => {
    const u = user();
    await openForm(u);
    await fillValid(u);
    await u.selectOptions(screen.getByLabelText('How kids earn it'), 'weekly_streak');
    expect(screen.getAllByLabelText('Weeks in a row')).toHaveLength(2);
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject([
      'POST',
      '/api/admin/chore-badges',
      { templateId: 2, metric: 'weekly_streak' },
    ]);
  });

  it('labels the threshold for what is being counted', async () => {
    const u = user();
    await openForm(u);
    const how = screen.getByLabelText('How kids earn it');
    await u.selectOptions(how, 'day_streak');
    expect(screen.getAllByLabelText('Days in a row')).toHaveLength(2);
    await u.selectOptions(how, 'total_completions');
    expect(screen.getAllByLabelText('Times done')).toHaveLength(2);
  });

  it('sends the whole ladder, trimmed, with each payout as whole cents, and reads again once saved', async () => {
    const u = user();
    await openForm(u);
    await u.selectOptions(screen.getByLabelText('Chore'), 'Reading');
    await u.type(names()[0]!, '  Bookworm  ');
    await u.type(names()[1]!, 'Library legend');
    await u.clear(thresholds()[0]!);
    await u.type(thresholds()[0]!, '10');
    await u.clear(payouts()[1]!);
    await u.type(payouts()[1]!, '$2.5');
    await replace(u, 'Season label (optional)', '  Reading year  ');
    setDate('Start date', tomorrow);
    setDate('End date (optional)', nextWeek);
    const before = reads();
    await u.click(saveButton());
    expect(callsTo(apiMock, 'POST')).toEqual([
      [
        'POST',
        '/api/admin/chore-badges',
        {
          templateId: 1,
          seasonLabel: 'Reading year',
          startsOn: tomorrow,
          endsOn: nextWeek,
          metric: 'total_completions',
          icon: null,
          qualifyingTiers: null,
          tiers: [
            { title: 'Bookworm', profileTitle: '', threshold: 10, bonusCents: 100, icon: null },
            {
              title: 'Library legend',
              profileTitle: '',
              threshold: 30,
              bonusCents: 250,
              icon: null,
            },
          ],
        },
      ],
    ]);
    await waitFor(() => expect(screen.queryByLabelText('Badge name')).toBeNull());
    expect(reads()).toBe(before + 3);
  });

  it('sends no end date when the end date is left blank', async () => {
    const u = user();
    await openForm(u);
    await fillValid(u);
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject(['POST', '/api/admin/chore-badges', { endsOn: null }]);
  });

  it('adds a tier at double the last threshold, up to ten tiers', async () => {
    const u = user();
    await openForm(u);
    await u.click(screen.getByRole('button', { name: 'Add another tier' }));
    expect(thresholds().map((t) => t.value)).toEqual(['7', '30', '60']);
    expect(payouts().map((p) => p.value)).toEqual(['1.00', '3.00', '1.00']);
    for (let i = 0; i < 7; i++) {
      await u.click(screen.getByRole('button', { name: 'Add another tier' }));
    }
    expect(names()).toHaveLength(10);
    expect(screen.queryByRole('button', { name: 'Add another tier' })).toBeNull();
  });

  it('removes a tier, and keeps the last one', async () => {
    const u = user();
    await openForm(u);
    await u.type(names()[1]!, 'Library legend');
    await u.click(screen.getByLabelText('Remove tier 1'));
    expect(names().map((n) => n.value)).toEqual(['Library legend']);
    expect(screen.queryByLabelText(/^Remove tier/)).toBeNull();
  });

  it('fills four seasonal tiers for a chore preset, and follows the season when it changes', async () => {
    const u = user();
    await openForm(u);
    await u.selectOptions(
      screen.getByLabelText('Chore preset (auto-fills seasonal names)'),
      'Reading',
    );
    expect(names().map((n) => n.value)).toEqual([
      'Snowy Page Turner',
      'Fireside Bookworm',
      'Winter Chapter Champ',
      'Frosty Library Legend',
    ]);
    expect(thresholds().map((t) => t.value)).toEqual(['7', '21', '45', '75']);
    expect(payouts().map((p) => p.value)).toEqual(['1.00', '2.00', '4.00', '8.00']);

    const year = (screen.getByLabelText('Year') as HTMLSelectElement).value;
    expect(textbox('Season label (optional)').value).toBe(`${year} Winter`);
    await u.selectOptions(screen.getByLabelText('Season'), 'Summer');
    expect(textbox('Season label (optional)').value).toBe(`${year} Summer`);
    expect(names().map((n) => n.value)).toEqual([
      'Sunny Page Turner',
      'Beachside Bookworm',
      'Campfire Chapter Champ',
      'Summer Library Legend',
    ]);
  });

  it('sets the season label and keeps the typed tiers when only the season changes', async () => {
    const u = user();
    await openForm(u);
    await u.type(names()[0]!, 'Bookworm');
    await u.selectOptions(screen.getByLabelText('Season'), 'Fall');
    const year = (screen.getByLabelText('Year') as HTMLSelectElement).value;
    expect(textbox('Season label (optional)').value).toBe(`${year} Fall`);
    expect(names()[0]!.value).toBe('Bookworm');
  });

  it('offers four years, starting no earlier than 2027', async () => {
    const u = user();
    await openForm(u);
    const years = Array.from((screen.getByLabelText('Year') as HTMLSelectElement).options).map(
      (o) => Number(o.value),
    );
    expect(years).toHaveLength(4);
    expect(years[0]).toBeGreaterThanOrEqual(2027);
    expect(years).toEqual([years[0]!, years[0]! + 1, years[0]! + 2, years[0]! + 3]);
  });

  describe('for a chore with sizes', () => {
    const sized = chore({
      id: 3,
      title: 'Laundry',
      tiers: [
        { label: 'Small', valueCents: 25 },
        { label: 'Large', valueCents: 100 },
      ],
    });
    const legend = 'Qualifying sizes (leave empty for any size)';

    it('does not offer sizes for a chore without any', async () => {
      const u = user();
      await openForm(u);
      expect(screen.queryByText(legend)).toBeNull();
    });

    it('sends the one size chosen', async () => {
      const u = user();
      await openForm(u, [sized]);
      await fillValid(u);
      await u.click(within(group(legend)).getByText('Large'));
      await u.click(saveButton());
      expect(lastWrite()).toMatchObject([
        'POST',
        '/api/admin/chore-badges',
        { qualifyingTiers: ['Large'] },
      ]);
    });

    it('sends no limit when no size or every size is chosen, since both mean any size', async () => {
      const u = user();
      await openForm(u, [sized]);
      await fillValid(u);
      await u.click(saveButton());
      expect(lastWrite()).toMatchObject([
        'POST',
        '/api/admin/chore-badges',
        { qualifyingTiers: null },
      ]);
    });

    it('sends no limit when every size is chosen', async () => {
      const u = user();
      await openForm(u, [sized]);
      await fillValid(u);
      await u.click(within(group(legend)).getByText('Small'));
      await u.click(within(group(legend)).getByText('Large'));
      await u.click(saveButton());
      expect(lastWrite()).toMatchObject([
        'POST',
        '/api/admin/chore-badges',
        { qualifyingTiers: null },
      ]);
    });

    it('forgets the sizes chosen when another chore is picked', async () => {
      const u = user();
      await openForm(u, [sized, reading]);
      await u.click(within(group(legend)).getByText('Large'));
      await u.selectOptions(screen.getByLabelText('Chore'), 'Reading');
      await u.selectOptions(screen.getByLabelText('Chore'), 'Laundry');
      await fillValid(u);
      await u.click(saveButton());
      expect(lastWrite()).toMatchObject([
        'POST',
        '/api/admin/chore-badges',
        { qualifyingTiers: null },
      ]);
    });
  });
});

describe('ChallengesAndBadges saving a badge', () => {
  async function openFilledForm(u: User, reply: () => unknown) {
    serveFailingWrites({ chores: [chore()] }, reply);
    render(<ChallengesAndBadges />);
    await waitFor(() => expect(screen.queryByText('Loading')).toBeNull());
    await u.click(screen.getByRole('tab', { name: 'Chore badges' }));
    await u.click(pageButton('Add chore badge'));
    await u.type(screen.getAllByLabelText('Badge name')[0]!, 'Bookworm');
    await u.type(screen.getAllByLabelText('Badge name')[1]!, 'Library legend');
    setDate('Start date', tomorrow);
  }

  it('explains a failed save and leaves the form ready to try again', async () => {
    const u = user();
    await openFilledForm(u, () => new ApiError(400, 'bad_request'));
    await u.click(saveButton());
    expect(
      await screen.findByText('Could not save badges. Check the fields and try again.'),
    ).toBeTruthy();
    expect((screen.getAllByLabelText('Badge name')[0] as HTMLInputElement).value).toBe('Bookworm');
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it('explains a save that failed because the connection dropped', async () => {
    const u = user();
    await openFilledForm(u, () => new TypeError('offline'));
    await u.click(saveButton());
    expect(
      await screen.findByText('Could not save badges. Check the fields and try again.'),
    ).toBeTruthy();
  });

  it('tells the parent to turn on a weekly goal when the server says one is needed', async () => {
    const u = user();
    await openFilledForm(u, () => new ApiError(400, 'weekly_goal_required'));
    await u.click(saveButton());
    expect(
      await screen.findByText(
        'Turn on a weekly streak goal for this chore in Manage chores first.',
      ),
    ).toBeTruthy();
  });

  it('shows Saving and ignores a second tap while the request is out', async () => {
    const u = user();
    serve({ chores: [chore()] });
    const read = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((method: string, url: string) =>
      method === 'GET' ? read(method, url) : new Promise(() => undefined),
    );
    render(<ChallengesAndBadges />);
    await waitFor(() => expect(screen.queryByText('Loading')).toBeNull());
    await u.click(screen.getByRole('tab', { name: 'Chore badges' }));
    await u.click(pageButton('Add chore badge'));
    await u.type(screen.getAllByLabelText('Badge name')[0]!, 'Bookworm');
    await u.type(screen.getAllByLabelText('Badge name')[1]!, 'Library legend');
    setDate('Start date', tomorrow);
    await u.click(saveButton());
    const saving = screen.getByRole('button', { name: 'Saving' }) as HTMLButtonElement;
    expect(saving.disabled).toBe(true);
    await u.click(saving);
    expect(callsTo(apiMock, 'POST')).toHaveLength(1);
  });
});

describe('ChallengesAndBadges editing and archiving a badge', () => {
  const reading = chore({ id: 1, title: 'Reading' });
  const stored = badge({
    id: 20,
    templateId: 1,
    choreTitle: 'Reading',
    title: 'Bookworm',
    seasonLabel: '2027 Winter',
    metric: 'day_streak',
    threshold: 14,
    bonusCents: 350,
    icon: null,
    startsOn: lastWeek,
    endsOn: nextWeek,
  });

  async function openEdit(u: User, over: Partial<ChoreBadgeRecord> = {}) {
    await openBadges(u, { chores: [reading], badges: [{ ...stored, ...over }] });
    await u.click(screen.getByLabelText('Edit Bookworm'));
  }

  it('opens a stored badge as one tier, showing what is stored', async () => {
    const u = user();
    await openEdit(u);
    expect(screen.getAllByText('Edit badge (Reading)').length).toBeGreaterThan(0);
    expect((screen.getByLabelText('Badge name') as HTMLInputElement).value).toBe('Bookworm');
    expect((screen.getByLabelText('Days in a row') as HTMLInputElement).value).toBe('14');
    expect((screen.getByLabelText('Payout ($)') as HTMLInputElement).value).toBe('3.50');
    expect(textbox('Season label (optional)').value).toBe('2027 Winter');
    expect(textbox('Start date').value).toBe(lastWeek);
    expect(textbox('End date (optional)').value).toBe(nextWeek);
    expect(screen.getByText('Badge details')).toBeTruthy();
    expect(pageButton('Archive')).toBeTruthy();
  });

  it('has no chore, season or ladder controls, since only this one badge is edited', async () => {
    const u = user();
    await openEdit(u);
    expect(screen.queryByLabelText('Chore')).toBeNull();
    expect(screen.queryByLabelText('Season')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add another tier' })).toBeNull();
    expect(screen.queryByLabelText(/^Remove tier/)).toBeNull();
  });

  it('keeps a start date that is already in the past', async () => {
    const u = user();
    await openEdit(u);
    await u.click(saveButton());
    expect(callsTo(apiMock, 'PUT')).toHaveLength(1);
    expect(lastWrite()).toMatchObject([
      'PUT',
      '/api/admin/chore-badges/20',
      { startsOn: lastWeek },
    ]);
  });

  it('sends the change to that badge’s own address, with the payout in whole cents', async () => {
    const u = user();
    await openEdit(u);
    await u.clear(screen.getByLabelText('Payout ($)'));
    await u.type(screen.getByLabelText('Payout ($)'), '4');
    const before = reads();
    await u.click(saveButton());
    expect(callsTo(apiMock, 'PUT')).toEqual([
      [
        'PUT',
        '/api/admin/chore-badges/20',
        {
          title: 'Bookworm',
          profileTitle: '',
          seasonLabel: '2027 Winter',
          startsOn: lastWeek,
          endsOn: nextWeek,
          metric: 'day_streak',
          threshold: 14,
          bonusCents: 400,
          icon: null,
          qualifyingTiers: null,
        },
      ],
    ]);
    expect(callsTo(apiMock, 'POST')).toEqual([]);
    await waitFor(() => expect(reads()).toBe(before + 3));
  });

  it('can take the end date away', async () => {
    const u = user();
    await openEdit(u);
    setDate('End date (optional)', '');
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject(['PUT', '/api/admin/chore-badges/20', { endsOn: null }]);
  });

  it('checks the weekly goal against the badge’s own chore', async () => {
    const u = user();
    await openEdit(u, { metric: 'weekly_streak', choreWeeklyTargetDays: null });
    await u.click(saveButton());
    expect(
      screen.getByText(
        'Enable a Weekly streak goal on this chore in Manage chores before using Weekly goals in a row.',
      ),
    ).toBeTruthy();
    expect(callsTo(apiMock, 'PUT')).toEqual([]);
  });

  it('lets a weekly badge be saved when its chore has a weekly goal', async () => {
    const u = user();
    await openEdit(u, { metric: 'weekly_streak', choreWeeklyTargetDays: 3 });
    await u.click(saveButton());
    expect(callsTo(apiMock, 'PUT')).toHaveLength(1);
  });

  it('limits the badge to the sizes of its own chore, and sends them back', async () => {
    const u = user();
    await openEdit(u, {
      choreTiers: [
        { label: 'Small', valueCents: 25 },
        { label: 'Large', valueCents: 100 },
      ],
      qualifyingTiers: ['Large'],
    });
    await u.click(saveButton());
    expect(lastWrite()).toMatchObject([
      'PUT',
      '/api/admin/chore-badges/20',
      { qualifyingTiers: ['Large'] },
    ]);
  });

  it('asks before archiving, and archives only once confirmed', async () => {
    const u = user();
    await openEdit(u);
    await u.click(pageButton('Archive'));
    const dialog = openDialog()!;
    expect(within(dialog).getByText('Archive "Bookworm"?')).toBeTruthy();
    expect(
      within(dialog).getByText(/Anyone who already claimed it keeps their trophy/),
    ).toBeTruthy();
    expect(callsTo(apiMock, 'POST')).toEqual([]);

    const before = reads();
    await u.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(callsTo(apiMock, 'POST')).toEqual([['POST', '/api/admin/chore-badges/20/archive']]),
    );
    await waitFor(() => expect(reads()).toBe(before + 3));
  });

  it('changes nothing when the archive is cancelled', async () => {
    const u = user();
    await openEdit(u);
    await u.click(pageButton('Archive'));
    await u.click(within(openDialog()!).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());
    expect(callsTo(apiMock, 'POST')).toEqual([]);
  });

  it.each([
    ['a server error', new ApiError(500, 'server_error')],
    ['being offline', new TypeError('offline')],
  ])('says so when the archive fails (%s), and does not read again', async (_, err) => {
    const u = user();
    serveFailingWrites({ chores: [reading], badges: [stored] }, () => err);
    render(<ChallengesAndBadges />);
    await waitFor(() => expect(screen.queryByText('Loading')).toBeNull());
    await u.click(screen.getByRole('tab', { name: 'Chore badges' }));
    await u.click(screen.getByLabelText('Edit Bookworm'));
    await u.click(pageButton('Archive'));
    const before = reads();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('Could not archive that badge.')).toBeTruthy();
    expect(reads()).toBe(before);
  });
});
