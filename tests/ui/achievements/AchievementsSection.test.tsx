// Tests for the Trophy Case views (src/web/views/AchievementsSection.tsx), rendered in happy-dom
// (ADR 0039). Only the network helpers in `api.ts` are replaced. The kid tab pays out bonuses and
// the parent tab reports what was paid, so these tests protect: each state (loading, offline,
// error, nothing set up), dollars from cents everywhere, every kind of claim sent with the right
// ids (for the previewed kid too), a claim that cannot be sent twice, a failure that says so and
// plays no sound, progress that never shows more than the goal, and the parent's per-kid summary.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  KidAchievementsSummary,
  ParentAchievementsInsights,
  ParentKidAchievementsOverview,
} from '../../../src/web/api';
import { badge, challenge, monthly, summary, weekly } from '../achievementFixtures';

const mocks = vi.hoisted(() => ({
  getKidAchievements: vi.fn(),
  getParentAchievementsInsights: vi.fn(),
  claimHabitWeek: vi.fn(),
  claimHabitMonth: vi.fn(),
  claimChoreBadge: vi.fn(),
  claimCountdownChallenge: vi.fn(),
  playAchievementSound: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getKidAchievements: mocks.getKidAchievements,
  getParentAchievementsInsights: mocks.getParentAchievementsInsights,
  claimHabitWeek: mocks.claimHabitWeek,
  claimHabitMonth: mocks.claimHabitMonth,
  claimChoreBadge: mocks.claimChoreBadge,
  claimCountdownChallenge: mocks.claimCountdownChallenge,
}));
vi.mock('../../../src/web/lib/sounds', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/lib/sounds')>()),
  playAchievementSound: mocks.playAchievementSound,
}));

import {
  KidAchievementsTab,
  ParentAchievementsTab,
} from '../../../src/web/views/achievements/AchievementsSection';

const LOAD_ERROR = 'Could not load achievements right now. Try again.';
const CLAIM_ERROR = 'Could not claim right now. Try again.';

type Paid = { ok: true; alreadyClaimed: boolean; bonusCents: number };

/** What the next read returns, and what a claim does. A test changes these to script a story. */
const server = {
  data: summary(),
  claim: async (): Promise<Paid> => ({ ok: true, alreadyClaimed: false, bonusCents: 0 }),
};
const claimLog: { helper: string; args: unknown[] }[] = [];

const user = () => userEvent.setup();
const reads = () => mocks.getKidAchievements.mock.calls.map((c) => c[0] as number | undefined);

function serve(data: KidAchievementsSummary) {
  server.data = data;
}

async function showKid(over: Partial<React.ComponentProps<typeof KidAchievementsTab>> = {}) {
  const result = render(<KidAchievementsTab offline={false} {...over} />);
  await screen.findByText('Trophies earned');
  return result;
}

const rowOf = (title: string) =>
  screen
    .getByText(title, { selector: '.claim-ready-name' })
    .closest<HTMLElement>('.claim-ready-row') as HTMLElement;
const claimButton = (title: string) =>
  within(rowOf(title)).getByRole('button') as HTMLButtonElement;
/** The Tile that holds a KPI label such as "Ready to claim". */
const kpi = (label: string) => screen.getByText(label).parentElement as HTMLElement;

const weekClaim = {
  weekStart: '2026-02-23',
  weekEnd: '2026-03-01',
  completedDays: 5,
  targetDays: 5,
  bonusCents: 250,
};
const monthClaim = {
  monthKey: '2026-02',
  completedWeeks: 3,
  targetWeeks: 3,
  totalWeeks: 4,
  bonusCents: 500,
};

beforeEach(() => {
  vi.clearAllMocks();
  server.data = summary();
  server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 0 });
  claimLog.length = 0;
  mocks.getKidAchievements.mockImplementation(async () => server.data);
  for (const helper of [
    'claimHabitWeek',
    'claimHabitMonth',
    'claimChoreBadge',
    'claimCountdownChallenge',
  ] as const) {
    mocks[helper].mockImplementation(async (...args: unknown[]) => {
      claimLog.push({ helper, args });
      return server.claim();
    });
  }
});

describe('KidAchievementsTab states', () => {
  it('shows progress until the read comes back', async () => {
    let finish: (v: KidAchievementsSummary) => void = () => {};
    mocks.getKidAchievements.mockReturnValue(new Promise((r) => (finish = r)));
    render(<KidAchievementsTab offline={false} />);
    expect(screen.getByText('Loading achievements')).toBeTruthy();
    finish(summary());
    expect(await screen.findByText('Trophies earned')).toBeTruthy();
    expect(screen.queryByText('Loading achievements')).toBeNull();
  });

  it('says it needs a connection and does not read when offline', () => {
    render(<KidAchievementsTab offline />);
    expect(screen.getByText('Achievements need a connection.')).toBeTruthy();
    expect(mocks.getKidAchievements).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading achievements')).toBeNull();
  });

  it('says it could not load, with nothing else, when the first read fails', async () => {
    mocks.getKidAchievements.mockRejectedValue(new Error('boom'));
    render(<KidAchievementsTab offline={false} />);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.queryByText('Trophies earned')).toBeNull();
    expect(screen.queryByText('Loading achievements')).toBeNull();
  });

  it("reads the kid's own, or the previewed kid's for a parent, and again when the kid changes", async () => {
    const view = await showKid();
    expect(reads()).toEqual([undefined]);
    view.rerender(<KidAchievementsTab offline={false} previewId={7} />);
    await waitFor(() => expect(reads()).toEqual([undefined, 7]));
    view.rerender(<KidAchievementsTab offline={false} previewId={8} />);
    await waitFor(() => expect(reads()).toEqual([undefined, 7, 8]));
  });

  it('says nothing is set up yet when there are no streaks, badges or challenges', async () => {
    await showKid();
    expect(
      screen.getByText('No weekly streaks, chore badges, or countdown challenges are set up yet.'),
    ).toBeTruthy();
    expect(screen.queryByText('Ready to claim')).not.toBeNull(); // the KPI tile, not the claim list
    expect(screen.queryByText('Streaks')).toBeNull();
    expect(screen.queryByText('Countdown challenges')).toBeNull();
  });

  it.each([
    ['a weekly streak', () => summary({ habits: [weekly()] })],
    ['a monthly streak', () => summary({ monthlyHabits: [monthly()] })],
    ['a badge', () => summary({ badges: [badge({ status: 'in_progress' })] })],
    ['a challenge', () => summary({ challenges: [challenge()] })],
  ])('does not say nothing is set up when there is only %s', async (_name, build) => {
    serve(build());
    await showKid();
    expect(screen.queryByText(/are set up yet/)).toBeNull();
  });

  it('drops an earlier load error once a later read works', async () => {
    mocks.getKidAchievements.mockRejectedValueOnce(new Error('boom'));
    const view = render(<KidAchievementsTab offline={false} />);
    await screen.findByText(LOAD_ERROR);
    view.rerender(<KidAchievementsTab offline={false} previewId={7} />);
    await screen.findByText('Trophies earned');
    expect(screen.queryByText(LOAD_ERROR)).toBeNull();
  });
});

describe('KidAchievementsTab totals', () => {
  it('shows trophies earned, ready to claim with the dollars waiting, and bonuses earned in dollars', async () => {
    serve(
      summary({
        totalEarnedCount: 4,
        readyToClaimCount: 2,
        readyToClaimCents: 750,
        totalEarnedBonusCents: 12_345,
      }),
    );
    await showKid();
    expect(kpi('Trophies earned').textContent).toContain('4');
    expect(kpi('Ready to claim').textContent).toContain('2');
    expect(kpi('Ready to claim').textContent).toContain('$7.50 waiting');
    expect(kpi('Bonuses earned').textContent).toContain('$123.45');
  });

  it('says all caught up when nothing is waiting', async () => {
    serve(summary({ readyToClaimCount: 0, readyToClaimCents: 0 }));
    await showKid();
    expect(kpi('Ready to claim').textContent).toContain('All caught up');
    expect(kpi('Ready to claim').textContent).not.toContain('waiting');
    expect(kpi('Bonuses earned').textContent).toContain('$0.00');
  });
});

describe('KidAchievementsTab ready to claim', () => {
  it('lists a weekly and a monthly streak with their dates, progress and dollars from cents', async () => {
    serve(
      summary({
        habits: [weekly({ claimableWeeks: [weekClaim] })],
        monthlyHabits: [monthly({ claimableMonths: [monthClaim] })],
      }),
    );
    await showKid();
    expect(screen.getByText('Read a book weekly streak')).toBeTruthy();
    expect(screen.getByText('Week of Feb 23 · 5/5 days')).toBeTruthy();
    expect(claimButton('Read a book weekly streak').textContent).toBe('Claim $2.50');
    expect(screen.getByText('Clean toilets monthly streak')).toBeTruthy();
    expect(screen.getByText('Feb 2026 · 3/3 weeks')).toBeTruthy();
    expect(claimButton('Clean toilets monthly streak').textContent).toBe('Claim $5.00');
  });

  it('lists only claimable badges and challenges, with a trophy button when there is no bonus', async () => {
    serve(
      summary({
        badges: [
          badge({ id: 21, title: 'Ready badge', bonusCents: 300 }),
          badge({ id: 22, title: 'No bonus badge', bonusCents: 0 }),
          badge({ id: 23, title: 'Waiting badge', status: 'in_progress' }),
        ],
        challenges: [
          challenge({ id: 31, title: 'Done challenge', status: 'claimable', bonusCents: 0 }),
          challenge({ id: 32, title: 'Running challenge', status: 'active' }),
        ],
      }),
    );
    await showKid();
    expect(claimButton('Ready badge').textContent).toBe('Claim $3.00');
    expect(claimButton('No bonus badge').textContent).toBe('Claim trophy');
    expect(claimButton('Done challenge').textContent).toBe('Claim trophy');
    expect(
      screen.getAllByText('Dishes · 7-day streak', { selector: '.claim-ready-sub' }),
    ).toHaveLength(2);
    expect(document.querySelectorAll('.claim-ready-row')).toHaveLength(3);
  });

  it('shows no claim list when nothing is claimable', async () => {
    serve(summary({ badges: [badge({ status: 'in_progress' })] }));
    await showKid();
    expect(document.querySelector('.claim-ready-tile')).toBeNull();
  });

  it('never shows more completed than the target for a finished challenge', async () => {
    serve(
      summary({
        challenges: [
          challenge({ title: 'Done', status: 'claimable', completedCount: 9, targetCount: 5 }),
        ],
      }),
    );
    await showKid();
    expect(screen.getByText('5/5 completed')).toBeTruthy();
  });

  it('claims a weekly streak with its template and week, then says what it paid and reads again', async () => {
    const u = user();
    serve(summary({ habits: [weekly({ claimableWeeks: [weekClaim] })] }));
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 250 });
    await showKid();
    serve(summary({ habits: [weekly()] }));
    await u.click(claimButton('Read a book weekly streak'));
    expect(await screen.findByText('Claimed Read a book weekly bonus (+$2.50)!')).toBeTruthy();
    expect(claimLog).toEqual([
      {
        helper: 'claimHabitWeek',
        args: [{ templateId: 11, weekStart: '2026-02-23', previewKidId: undefined }],
      },
    ]);
    expect(mocks.playAchievementSound).toHaveBeenCalledTimes(1);
    expect(reads()).toHaveLength(2);
    await waitFor(() => expect(screen.queryByText('Read a book weekly streak')).toBeNull());
  });

  it('claims a monthly streak with its template and month key', async () => {
    const u = user();
    serve(summary({ monthlyHabits: [monthly({ claimableMonths: [monthClaim] })] }));
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 500 });
    await showKid();
    await u.click(claimButton('Clean toilets monthly streak'));
    expect(await screen.findByText('Claimed Clean toilets monthly bonus (+$5.00)!')).toBeTruthy();
    expect(claimLog).toEqual([
      {
        helper: 'claimHabitMonth',
        args: [{ templateId: 12, monthKey: '2026-02', previewKidId: undefined }],
      },
    ]);
  });

  it('claims a badge, and a trophy with no bonus says "Unlocked"', async () => {
    const u = user();
    serve(summary({ badges: [badge({ id: 21, bonusCents: 0 })] }));
    await showKid();
    await u.click(claimButton('Dish master'));
    expect(await screen.findByText('Unlocked Dish master!')).toBeTruthy();
    expect(claimLog).toEqual([{ helper: 'claimChoreBadge', args: [21, undefined] }]);
  });

  it('claims a challenge', async () => {
    const u = user();
    serve(summary({ challenges: [challenge({ id: 31, status: 'claimable' })] }));
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 400 });
    await showKid();
    await u.click(claimButton('Spring sprint'));
    expect(await screen.findByText('Claimed Spring sprint (+$4.00)!')).toBeTruthy();
    expect(claimLog).toEqual([{ helper: 'claimCountdownChallenge', args: [31, undefined] }]);
  });

  it('claims for the previewed kid when a parent is previewing', async () => {
    const u = user();
    serve(
      summary({
        habits: [weekly({ claimableWeeks: [weekClaim] })],
        monthlyHabits: [monthly({ claimableMonths: [monthClaim] })],
        badges: [badge({ id: 21 })],
        challenges: [challenge({ id: 31, status: 'claimable' })],
      }),
    );
    await showKid({ previewId: 7 });
    await u.click(claimButton('Read a book weekly streak'));
    await waitFor(() => expect(claimLog).toHaveLength(1));
    await u.click(claimButton('Clean toilets monthly streak'));
    await waitFor(() => expect(claimLog).toHaveLength(2));
    await u.click(claimButton('Dish master'));
    await waitFor(() => expect(claimLog).toHaveLength(3));
    await u.click(claimButton('Spring sprint'));
    await waitFor(() => expect(claimLog).toHaveLength(4));
    expect(claimLog).toEqual([
      {
        helper: 'claimHabitWeek',
        args: [{ templateId: 11, weekStart: '2026-02-23', previewKidId: 7 }],
      },
      {
        helper: 'claimHabitMonth',
        args: [{ templateId: 12, monthKey: '2026-02', previewKidId: 7 }],
      },
      { helper: 'claimChoreBadge', args: [21, 7] },
      { helper: 'claimCountdownChallenge', args: [31, 7] },
    ]);
  });

  it('disables every claim button whichever kind is pressed', async () => {
    const u = user();
    serve(
      summary({
        habits: [weekly({ claimableWeeks: [weekClaim] })],
        monthlyHabits: [monthly({ claimableMonths: [monthClaim] })],
        badges: [badge()],
        challenges: [challenge({ status: 'claimable' })],
      }),
    );
    server.claim = () => new Promise(() => {});
    await showKid();
    await u.click(claimButton('Spring sprint'));
    await waitFor(() => expect(claimButton('Spring sprint').textContent).toBe('Claiming…'));
    for (const title of [
      'Read a book weekly streak',
      'Clean toilets monthly streak',
      'Dish master',
      'Spring sprint',
    ]) {
      expect(claimButton(title).disabled).toBe(true);
    }
  });

  it('shows progress on the one pressed, and sends only once', async () => {
    const u = user();
    serve(
      summary({
        habits: [weekly({ claimableWeeks: [weekClaim] })],
        badges: [badge()],
      }),
    );
    let finish: () => void = () => {};
    server.claim = () =>
      new Promise((resolve) => {
        finish = () => resolve({ ok: true, alreadyClaimed: false, bonusCents: 250 });
      });
    await showKid();
    const week = claimButton('Read a book weekly streak');
    const other = claimButton('Dish master');
    await u.click(week);
    await waitFor(() => expect(week.textContent).toBe('Claiming…'));
    expect(week.disabled).toBe(true);
    expect(other.disabled).toBe(true);
    expect(other.textContent).toBe('Claim $3.00');
    await u.click(week);
    await u.click(other);
    expect(claimLog).toHaveLength(1);
    finish();
    await screen.findByText('Claimed Read a book weekly bonus (+$2.50)!');
  });

  it('says it could not claim, plays no sound, and leaves the buttons usable after a failure', async () => {
    const u = user();
    serve(summary({ badges: [badge()] }));
    server.claim = async () => {
      throw new Error('offline');
    };
    await showKid();
    await u.click(claimButton('Dish master'));
    expect(await screen.findByText(CLAIM_ERROR)).toBeTruthy();
    expect(mocks.playAchievementSound).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Claimed|^Unlocked/)).toBeNull();
    expect(reads()).toHaveLength(1);
    const button = claimButton('Dish master');
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe('Claim $3.00');
    // The trophy case itself is still on screen.
    expect(screen.getByText('Trophies earned')).toBeTruthy();
  });

  it('clears the claim error when the next try works', async () => {
    const u = user();
    serve(summary({ badges: [badge()] }));
    server.claim = async () => {
      throw new Error('offline');
    };
    await showKid();
    await u.click(claimButton('Dish master'));
    await screen.findByText(CLAIM_ERROR);
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 300 });
    await u.click(claimButton('Dish master'));
    await screen.findByText('Claimed Dish master (+$3.00)!');
    expect(screen.queryByText(CLAIM_ERROR)).toBeNull();
  });

  it('keeps the numbers and says it could not load when the read after a claim fails', async () => {
    const u = user();
    serve(summary({ badges: [badge()] }));
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 300 });
    await showKid();
    mocks.getKidAchievements.mockRejectedValue(new Error('boom'));
    await u.click(claimButton('Dish master'));
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.getByText('Trophies earned')).toBeTruthy();
  });

  it('lets the kid close the "Claimed" message', async () => {
    const u = user();
    serve(summary({ badges: [badge()] }));
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 300 });
    await showKid();
    await u.click(claimButton('Dish master'));
    const message = await screen.findByText('Claimed Dish master (+$3.00)!');
    const notification = message.closest<HTMLElement>('.cds--inline-notification')!;
    await u.click(within(notification).getByRole('button'));
    expect(screen.queryByText('Claimed Dish master (+$3.00)!')).toBeNull();
  });
});

describe('KidAchievementsTab streaks', () => {
  it('shows the weekly and monthly streak cards with their best streaks', async () => {
    serve(
      summary({
        habits: [weekly({ bestWeekStreak: 4 })],
        monthlyHabits: [monthly({ bestMonthStreak: 2 })],
      }),
    );
    await showKid();
    expect(screen.getByRole('heading', { name: 'Streaks' })).toBeTruthy();
    expect(screen.getByText('Best: 4 wk')).toBeTruthy();
    expect(screen.getByText('Best: 2 mo')).toBeTruthy();
  });

  it('shows a monthly streak on its own, and copes with a server that sends no monthly list', async () => {
    serve(summary({ monthlyHabits: [monthly()] }));
    const view = await showKid();
    expect(screen.getByRole('heading', { name: 'Streaks' })).toBeTruthy();
    view.unmount();

    const old = summary({ habits: [weekly()] });
    delete old.monthlyHabits;
    serve(old);
    await showKid();
    expect(screen.getByText('Read a book')).toBeTruthy();
  });
});

describe('KidAchievementsTab countdown challenges', () => {
  it('shows the title, description, bonus, progress capped at the target, and the dates and chores', async () => {
    serve(
      summary({
        challenges: [
          challenge({
            completedCount: 8,
            targetCount: 5,
            choreTitles: ['Dishes', 'Trash'],
          }),
        ],
      }),
    );
    await showKid();
    expect(screen.getByRole('heading', { name: 'Countdown challenges' })).toBeTruthy();
    expect(screen.getByText('Do chores all week')).toBeTruthy();
    expect(screen.getByText('+$4.00')).toBeTruthy();
    expect(screen.getByText('5 of 5 done')).toBeTruthy();
    expect(screen.getByText('Mar 1 – Mar 9 · Dishes, Trash')).toBeTruthy();
    expect(screen.getByText('5 days left')).toBeTruthy();
  });

  it('shows just the dates when no chores are named, and hides a zero bonus and an empty description', async () => {
    serve(
      summary({
        challenges: [challenge({ bonusCents: 0, description: '', choreTitles: [] })],
      }),
    );
    await showKid();
    expect(screen.getByText('Mar 1 – Mar 9')).toBeTruthy();
    expect(screen.queryByText(/^\+\$/)).toBeNull();
    expect(document.querySelector('.countdown-desc')).toBeNull();
  });

  it('labels each state: running, last day, upcoming, goal reached and earned', async () => {
    serve(
      summary({
        challenges: [
          challenge({ id: 1, title: 'One', daysLeft: 1 }),
          challenge({ id: 2, title: 'Two', daysLeft: 0 }),
          challenge({ id: 3, title: 'Three', status: 'upcoming', startsOn: '2026-03-12' }),
          challenge({ id: 4, title: 'Four', status: 'claimable' }),
          challenge({ id: 5, title: 'Five', status: 'claimed', claimedBonusCents: 400 }),
        ],
      }),
    );
    await showKid();
    expect(screen.getByText('1 day left')).toBeTruthy();
    expect(screen.getByText('Last day!')).toBeTruthy();
    expect(screen.getByText('Starts Mar 12')).toBeTruthy();
    expect(screen.getByText('Goal reached!')).toBeTruthy();
    expect(screen.getByText('Badge earned')).toBeTruthy();
    const tag = (text: string) => screen.getByText(text).closest('.cds--tag') as HTMLElement;
    expect(tag('Goal reached!').className).toContain('teal');
    expect(tag('1 day left').className).toContain('purple');
    expect(tag('Badge earned').className).toContain('green');
    // Only the earned challenge is styled as earned.
    const card = (title: string) =>
      screen
        .getByText(title, { selector: 'h3' })
        .closest('.countdown-challenge-tile') as HTMLElement;
    expect(card('Five').className).toContain('badge-trophy-card-earned');
    expect(card('Four').className).not.toContain('badge-trophy-card-earned');
    expect(card('One').className).not.toContain('badge-trophy-card-earned');
    // An earned challenge does not also show the countdown wording.
    expect(screen.queryByText('Completed!')).toBeNull();
  });
});

describe('KidAchievementsTab badges', () => {
  it('groups badges under their chore, in the order the chores first appear', async () => {
    serve(
      summary({
        badges: [
          badge({ id: 1, choreTitle: 'Dishes', title: 'D1', status: 'in_progress' }),
          badge({ id: 2, choreTitle: 'Reading', title: 'R1', status: 'in_progress' }),
          badge({ id: 3, choreTitle: 'Dishes', title: 'D2', status: 'in_progress' }),
        ],
      }),
    );
    await showKid();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings.filter((h) => h?.endsWith(' badges'))).toEqual([
      'Dishes badges',
      'Reading badges',
    ]);
    const dishes = screen.getByText('Dishes badges').closest('.badge-group-block') as HTMLElement;
    expect(within(dishes).getByText('D1')).toBeTruthy();
    expect(within(dishes).getByText('D2')).toBeTruthy();
    expect(within(dishes).queryByText('R1')).toBeNull();
  });

  it('labels each state: earned, ready, the bonus still to win, and a plain trophy', async () => {
    serve(
      summary({
        badges: [
          badge({ id: 1, title: 'Won', status: 'claimed', claimedBonusCents: 200 }),
          badge({ id: 2, title: 'Ready one', status: 'claimable' }),
          badge({ id: 3, title: 'Later', status: 'in_progress', bonusCents: 150 }),
          badge({ id: 4, title: 'Only a trophy', status: 'in_progress', bonusCents: 0 }),
        ],
      }),
    );
    await showKid();
    const tile = (title: string) =>
      screen.getByText(title, { selector: 'strong' }).closest('.badge-trophy-card') as HTMLElement;
    expect(within(tile('Won')).getByText('Earned')).toBeTruthy();
    expect(within(tile('Ready one')).getByText('Ready!')).toBeTruthy();
    expect(within(tile('Later')).getByText('+$1.50')).toBeTruthy();
    expect(within(tile('Only a trophy')).getByText('Trophy')).toBeTruthy();
    // Only an earned badge is styled as earned.
    expect(tile('Won').className).toContain('badge-trophy-card-earned');
    expect(tile('Ready one').className).not.toContain('badge-trophy-card-earned');
    expect(tile('Later').className).not.toContain('badge-trophy-card-earned');
  });

  it('shows the season only when there is one, with no empty tag otherwise', async () => {
    serve(
      summary({
        badges: [
          badge({ id: 1, title: 'Seasonal', status: 'in_progress', seasonLabel: 'Spring' }),
          badge({ id: 2, title: 'Year round', status: 'in_progress', seasonLabel: '' }),
        ],
      }),
    );
    await showKid();
    const tile = (title: string) =>
      screen.getByText(title, { selector: 'strong' }).closest('.badge-trophy-card') as HTMLElement;
    // Seasonal has the season and the bonus tag. Year round has only the bonus tag.
    expect(tile('Seasonal').querySelectorAll('.cds--tag')).toHaveLength(2);
    expect(tile('Year round').querySelectorAll('.cds--tag')).toHaveLength(1);
  });

  it('says what an earned badge paid, or that the trophy is unlocked when it paid nothing', async () => {
    serve(
      summary({
        badges: [
          badge({ id: 1, title: 'Paid', status: 'claimed', claimedBonusCents: 275 }),
          badge({ id: 2, title: 'Free', status: 'claimed', claimedBonusCents: 0 }),
          badge({ id: 3, title: 'Unknown', status: 'claimed', claimedBonusCents: null }),
        ],
      }),
    );
    await showKid();
    expect(screen.getByText('Earned $2.75')).toBeTruthy();
    expect(screen.getAllByText('Trophy unlocked!')).toHaveLength(2);
  });

  it('shows progress toward the goal, never past it, with the tiers and the end date or start date', async () => {
    serve(
      summary({
        badges: [
          badge({
            id: 1,
            title: 'Capped',
            status: 'in_progress',
            progress: 12,
            threshold: 7,
            endsOn: null,
            startsOn: '2026-01-01',
          }),
          badge({
            id: 2,
            title: 'Seasonal',
            status: 'in_progress',
            progress: 3,
            threshold: 10,
            metric: 'total_completions',
            endsOn: '2026-03-09',
            qualifyingTiers: ['Large', 'Medium'],
            seasonLabel: 'Spring',
          }),
        ],
      }),
    );
    await showKid();
    expect(screen.getByText('7 / 7 (since Jan 1)')).toBeTruthy();
    expect(screen.getByText('3 / 10 · Large, Medium only · Ends Mar 9')).toBeTruthy();
    expect(screen.getByText('10 completions')).toBeTruthy();
    expect(screen.getByText('7-day streak')).toBeTruthy();
    expect(screen.getByText('Spring')).toBeTruthy();
  });

  it('leaves out the tiers when there are none', async () => {
    serve(
      summary({
        badges: [badge({ status: 'in_progress', progress: 2, qualifyingTiers: [] })],
      }),
    );
    await showKid();
    expect(screen.getByText('2 / 7 (since Jan 1)')).toBeTruthy();
  });
});

function parentKid(
  over: Partial<ParentKidAchievementsOverview> = {},
): ParentKidAchievementsOverview {
  return {
    kidId: 4,
    displayName: 'Maya',
    avatarVersion: null,
    habits: [],
    monthlyHabits: [],
    badges: [],
    challenges: [],
    readyToClaimCount: 0,
    readyToClaimCents: 0,
    earnedBadgesCount: 0,
    earnedChallengesCount: 0,
    claimedHabitWeeksCount: 0,
    totalPaidBonusCents: 0,
    ...over,
  };
}

function parentData(over: Partial<ParentAchievementsInsights> = {}): ParentAchievementsInsights {
  return {
    today: '2026-03-04',
    currentWeekStart: '2026-03-02',
    currentWeekEnd: '2026-03-08',
    kids: [parentKid()],
    totals: {
      activeHabitsCount: 3,
      activeChallengesCount: 2,
      activeBadgesCount: 9,
      totalEarnedBadges: 5,
      totalPaidBonusCents: 4250,
    },
    ...over,
  };
}

async function showParent(data = parentData()) {
  mocks.getParentAchievementsInsights.mockResolvedValue(data);
  const result = render(<ParentAchievementsTab offline={false} />);
  await screen.findByText('Weekly streaks');
  return result;
}

const kidCard = (name: string) =>
  screen.getByRole('heading', { name }).closest('.parent-kid-achievements-card') as HTMLElement;

describe('ParentAchievementsTab states', () => {
  it('shows progress until the read comes back', async () => {
    let finish: (v: ParentAchievementsInsights) => void = () => {};
    mocks.getParentAchievementsInsights.mockReturnValue(new Promise((r) => (finish = r)));
    render(<ParentAchievementsTab offline={false} />);
    expect(screen.getByText('Loading streaks and badges')).toBeTruthy();
    finish(parentData());
    expect(await screen.findByText('Weekly streaks')).toBeTruthy();
    expect(screen.queryByText('Loading streaks and badges')).toBeNull();
  });

  it('says it needs a connection and does not read when offline', () => {
    render(<ParentAchievementsTab offline />);
    expect(screen.getByText('Streaks & badges insights need a connection.')).toBeTruthy();
    expect(mocks.getParentAchievementsInsights).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading streaks and badges')).toBeNull();
  });

  it('says it could not load, with nothing else, when the read fails', async () => {
    mocks.getParentAchievementsInsights.mockRejectedValue(new Error('boom'));
    render(<ParentAchievementsTab offline={false} />);
    expect(await screen.findByText('Could not load streaks and badges insights.')).toBeTruthy();
    expect(screen.queryByText('Weekly streaks')).toBeNull();
    expect(screen.queryByText('Loading streaks and badges')).toBeNull();
  });

  it('reads once', async () => {
    await showParent();
    expect(mocks.getParentAchievementsInsights).toHaveBeenCalledTimes(1);
  });

  it('reads when the connection comes back, and not before', async () => {
    mocks.getParentAchievementsInsights.mockResolvedValue(parentData());
    const view = render(<ParentAchievementsTab offline />);
    expect(mocks.getParentAchievementsInsights).not.toHaveBeenCalled();
    view.rerender(<ParentAchievementsTab offline={false} />);
    expect(await screen.findByText('Weekly streaks')).toBeTruthy();
    expect(mocks.getParentAchievementsInsights).toHaveBeenCalledTimes(1);
  });

  it('says there are no active kids when the list is empty', async () => {
    await showParent(parentData({ kids: [] }));
    expect(screen.getByText('No active kids yet.')).toBeTruthy();
  });
});

describe('ParentAchievementsTab totals and kids', () => {
  it('shows the household totals, with the bonuses as dollars from cents', async () => {
    await showParent();
    expect(kpi('Weekly streaks').textContent).toContain('3');
    expect(kpi('Active challenges').textContent).toContain('2');
    expect(kpi('Trophies earned').textContent).toContain('5');
    expect(kpi('Trophies earned').textContent).toContain('Across 9 badges');
    expect(kpi('Bonuses paid').textContent).toContain('$42.50');
  });

  it('shows each kid with trophies, claimed streak weeks and dollars paid', async () => {
    await showParent(
      parentData({
        kids: [
          parentKid({
            earnedBadgesCount: 2,
            earnedChallengesCount: 1,
            claimedHabitWeeksCount: 6,
            totalPaidBonusCents: 1875,
          }),
          parentKid({ kidId: 5, displayName: 'Leo' }),
        ],
      }),
    );
    expect(
      within(kidCard('Maya')).getByText(/3 trophies · 6 streak weeks claimed · \$18\.75 paid/),
    ).toBeTruthy();
    expect(
      within(kidCard('Leo')).getByText(/0 trophies · 0 streak weeks claimed · \$0\.00 paid/),
    ).toBeTruthy();
  });

  it('shows what a kid has ready to claim, in dollars, only when something is', async () => {
    await showParent(
      parentData({
        kids: [
          parentKid({ readyToClaimCount: 2, readyToClaimCents: 575 }),
          parentKid({ kidId: 5, displayName: 'Leo', readyToClaimCount: 0, readyToClaimCents: 0 }),
        ],
      }),
    );
    expect(within(kidCard('Maya')).getByText('2 ready to claim ($5.75)')).toBeTruthy();
    expect(within(kidCard('Leo')).queryByText(/ready to claim/)).toBeNull();
  });

  it('says nothing is assigned for a kid with no streaks, challenges or badges', async () => {
    await showParent();
    expect(
      within(kidCard('Maya')).getByText(/No streaks, challenges, or badges assigned yet/),
    ).toBeTruthy();
  });

  it('shows this week with its dates, and the compact streak cards with best streaks', async () => {
    await showParent(
      parentData({
        kids: [
          parentKid({
            habits: [weekly({ bestWeekStreak: 4 })],
            monthlyHabits: [monthly({ bestMonthStreak: 2 })],
          }),
        ],
      }),
    );
    const card = within(kidCard('Maya'));
    expect(card.getByText('This week (Mar 2 – Mar 8)')).toBeTruthy();
    expect(card.getByText('Best: 4 wk')).toBeTruthy();
    expect(card.getByText('Best: 2 mo')).toBeTruthy();
    expect(card.queryByText(/No streaks, challenges, or badges assigned yet/)).toBeNull();
  });

  it('shows a monthly streak alone, and copes with a kid that has no monthly list', async () => {
    const withoutMonthly = parentKid({ kidId: 5, displayName: 'Leo', habits: [weekly()] });
    delete withoutMonthly.monthlyHabits;
    await showParent(
      parentData({
        kids: [parentKid({ monthlyHabits: [monthly()] }), withoutMonthly],
      }),
    );
    expect(within(kidCard('Maya')).getByText('This week (Mar 2 – Mar 8)')).toBeTruthy();
    expect(within(kidCard('Leo')).getByText('Read a book')).toBeTruthy();
  });

  it('shows each challenge with its progress capped at the target and its time left', async () => {
    await showParent(
      parentData({
        kids: [
          parentKid({
            challenges: [
              challenge({ id: 1, title: 'Sprint', completedCount: 9, targetCount: 5, daysLeft: 3 }),
              challenge({ id: 2, title: 'Done', status: 'claimed', completedCount: 5 }),
            ],
          }),
        ],
      }),
    );
    const card = within(kidCard('Maya'));
    expect(card.getByText('Countdown challenges')).toBeTruthy();
    expect(card.getByText('Sprint (5/5)')).toBeTruthy();
    expect(card.getByText('3 days left')).toBeTruthy();
    expect(card.getByText('Done (5/5)')).toBeTruthy();
    expect(card.getByText('Completed!')).toBeTruthy();
  });

  it('shows each badge with its progress capped at the threshold, colored by state', async () => {
    await showParent(
      parentData({
        kids: [
          parentKid({
            badges: [
              badge({ id: 1, title: 'Won', status: 'claimed', progress: 7, threshold: 7 }),
              badge({ id: 2, title: 'Ready', status: 'claimable', progress: 9, threshold: 7 }),
              badge({ id: 3, title: 'Going', status: 'in_progress', progress: 2, threshold: 7 }),
            ],
          }),
        ],
      }),
    );
    const card = within(kidCard('Maya'));
    expect(card.getByText('Chore badges')).toBeTruthy();
    const tag = (text: string) => card.getByText(text).closest('.cds--tag') as HTMLElement;
    expect(tag('Won (7/7)').className).toContain('green');
    expect(tag('Ready (7/7)').className).toContain('teal');
    expect(tag('Going (2/7)').className).toContain('gray');
  });
});
