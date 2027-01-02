// Tests for the Kid Home engagement banner (src/web/views/KidHomeHabitsBanner.tsx), rendered in
// happy-dom (ADR 0039). Only the network helpers in `api.ts` are replaced. The banner pays out
// bonuses, so these tests protect: nothing shows when offline or when there is nothing to show,
// each kind of bonus (weekly streak, monthly streak, badge, challenge) is claimed with the right
// ids for the kid or the previewed kid, the dollars on every button and message come from cents, a
// claim cannot be sent
// twice, and a failed claim says so, plays no sound and leaves the buttons usable.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KidAchievementsSummary } from '../../../src/web/api';
import { badge, challenge, monthly, summary, weekly } from '../achievementFixtures';

const mocks = vi.hoisted(() => ({
  getKidAchievements: vi.fn(),
  claimHabitWeek: vi.fn(),
  claimHabitMonth: vi.fn(),
  claimChoreBadge: vi.fn(),
  claimCountdownChallenge: vi.fn(),
  playAchievementSound: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getKidAchievements: mocks.getKidAchievements,
  claimHabitWeek: mocks.claimHabitWeek,
  claimHabitMonth: mocks.claimHabitMonth,
  claimChoreBadge: mocks.claimChoreBadge,
  claimCountdownChallenge: mocks.claimCountdownChallenge,
}));
vi.mock('../../../src/web/lib/sounds', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/lib/sounds')>()),
  playAchievementSound: mocks.playAchievementSound,
}));

import { KidHomeHabitsBanner } from '../../../src/web/views/home/KidHomeHabitsBanner';

type Props = React.ComponentProps<typeof KidHomeHabitsBanner>;

const onClaimed = vi.fn();
const onOpenAchievements = vi.fn();

/** What the next read returns, and what a claim does. A test changes these to script a story. */
const server = {
  data: summary(),
  claim: async (): Promise<{ ok: true; alreadyClaimed: boolean; bonusCents: number }> => ({
    ok: true,
    alreadyClaimed: false,
    bonusCents: 0,
  }),
};

function serve(data: KidAchievementsSummary) {
  server.data = data;
}

function render_(over: Partial<Props> = {}) {
  const props = { refresh: 0, onClaimed, ...over };
  const result = render(<KidHomeHabitsBanner {...props} />);
  return {
    ...result,
    again: (next: Partial<Props>) => result.rerender(<KidHomeHabitsBanner {...props} {...next} />),
  };
}

const user = () => userEvent.setup();
/** The kid id each read asked for (undefined for the kid's own). */
const reads = () => mocks.getKidAchievements.mock.calls.map((c) => c[0] as number | undefined);
/** Every claim sent, in order, with the helper used and the arguments it got. */
const claimLog: { helper: string; args: unknown[] }[] = [];
const claims = () => claimLog;
const rowOf = (title: string) =>
  screen.getByText(title).closest<HTMLElement>('.claim-ready-row') as HTMLElement;
const claimButton = (title: string) => within(rowOf(title)).getByRole('button');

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

describe('KidHomeHabitsBanner when there is nothing to show', () => {
  it('renders nothing before the read comes back', () => {
    mocks.getKidAchievements.mockReturnValue(new Promise(() => {}));
    const { container } = render_();
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing, and no error, when the read fails (offline)', async () => {
    mocks.getKidAchievements.mockRejectedValue(new Error('offline'));
    const { container } = render_();
    await waitFor(() => expect(mocks.getKidAchievements).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing when the kid has no streaks, badges, challenges or bonuses', async () => {
    const { container } = render_();
    await waitFor(() => expect(reads()).toHaveLength(1));
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
  });

  it('does not show a challenge that has ended or was already claimed', async () => {
    serve(
      summary({
        challenges: [challenge({ status: 'ended' }), challenge({ id: 32, status: 'claimed' })],
      }),
    );
    const { container } = render_();
    await waitFor(() => expect(reads()).toHaveLength(1));
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
  });
});

describe('KidHomeHabitsBanner reading', () => {
  it("reads the kid's own achievements, or the previewed kid's for a parent", async () => {
    serve(summary({ habits: [weekly()] }));
    const own = render_();
    await screen.findByText('Read a book');
    expect(reads()).toEqual([undefined]);
    own.unmount();

    render_({ previewId: 7 });
    await waitFor(() => expect(reads()).toHaveLength(2));
    expect(reads()).toEqual([undefined, 7]);
  });

  it('reads again when the Home refresh counter changes, and when the previewed kid changes', async () => {
    serve(summary({ habits: [weekly()] }));
    const view = render_({ previewId: 7 });
    await screen.findByText('Read a book');
    view.again({ refresh: 1 });
    await waitFor(() => expect(reads()).toHaveLength(2));
    view.again({ refresh: 1, previewId: 8 });
    await waitFor(() => expect(reads()).toHaveLength(3));
    expect(reads()).toEqual([7, 7, 8]);
  });
});

describe('KidHomeHabitsBanner what is ready to claim', () => {
  it('lists a finished week with its dates, days and dollars from cents, and the total', async () => {
    serve(
      summary({
        habits: [
          weekly({
            claimableWeeks: [
              {
                weekStart: '2026-02-23',
                weekEnd: '2026-03-01',
                completedDays: 5,
                targetDays: 5,
                bonusCents: 250,
              },
            ],
          }),
        ],
        readyToClaimCount: 1,
        readyToClaimCents: 250,
      }),
    );
    render_();
    expect(await screen.findByText('Read a book weekly streak!')).toBeTruthy();
    expect(screen.getByText('Week of Feb 23 · 5/5 days')).toBeTruthy();
    expect(claimButton('Read a book weekly streak!').textContent).toBe('Claim $2.50');
    expect(screen.getByText('+$2.50')).toBeTruthy();
  });

  it('lists a finished month with its month, weeks and dollars from cents', async () => {
    serve(
      summary({
        monthlyHabits: [
          monthly({
            claimableMonths: [
              {
                monthKey: '2026-02',
                completedWeeks: 3,
                targetWeeks: 3,
                totalWeeks: 4,
                bonusCents: 500,
              },
            ],
          }),
        ],
        readyToClaimCount: 1,
        readyToClaimCents: 500,
      }),
    );
    render_();
    expect(await screen.findByText('Clean toilets monthly streak!')).toBeTruthy();
    expect(screen.getByText('Feb 2026 · 3/3 weeks')).toBeTruthy();
    expect(claimButton('Clean toilets monthly streak!').textContent).toBe('Claim $5.00');
  });

  it('lists only the badges that are claimable, with what the goal was', async () => {
    serve(
      summary({
        badges: [
          badge(),
          badge({ id: 22, title: 'Still going', status: 'in_progress' }),
          badge({ id: 23, title: 'Already got it', status: 'claimed' }),
        ],
        readyToClaimCount: 1,
        readyToClaimCents: 300,
      }),
    );
    render_();
    expect(await screen.findByText('Dish master')).toBeTruthy();
    expect(screen.getByText('Dishes · 7-day streak')).toBeTruthy();
    expect(claimButton('Dish master').textContent).toBe('Claim $3.00');
    expect(screen.queryByText('Still going')).toBeNull();
    expect(screen.queryByText('Already got it')).toBeNull();
  });

  it('lists a finished challenge, never showing more done than the target', async () => {
    serve(
      summary({
        challenges: [challenge({ status: 'claimable', completedCount: 9, targetCount: 5 })],
        readyToClaimCount: 1,
        readyToClaimCents: 400,
      }),
    );
    render_();
    expect(await screen.findByText('Spring sprint')).toBeTruthy();
    expect(screen.getByText('5/5 completed')).toBeTruthy();
    expect(claimButton('Spring sprint').textContent).toBe('Claim $4.00');
    // It is in the claim list, so it does not also get an active challenge card.
    expect(screen.queryByText('Do chores all week')).toBeNull();
  });

  it('offers a trophy, not a dollar amount, when there is no bonus', async () => {
    serve(summary({ badges: [badge({ bonusCents: 0 })], readyToClaimCount: 1 }));
    render_();
    await screen.findByText('Dish master');
    expect(claimButton('Dish master').textContent).toBe('Claim trophy');
    expect(screen.queryByText(/^\+\$/)).toBeNull();
  });

  it('shows the total to claim only when it is above zero', async () => {
    serve(summary({ badges: [badge()], readyToClaimCount: 1, readyToClaimCents: 0 }));
    render_();
    await screen.findByText('Dish master');
    expect(screen.queryByText(/^\+\$/)).toBeNull();
  });

  it('lists every kind at once, weekly and monthly streaks before badges and challenges', async () => {
    serve(
      summary({
        habits: [
          weekly({
            claimableWeeks: [
              {
                weekStart: '2026-02-23',
                weekEnd: '2026-03-01',
                completedDays: 5,
                targetDays: 5,
                bonusCents: 250,
              },
            ],
          }),
        ],
        monthlyHabits: [
          monthly({
            claimableMonths: [
              {
                monthKey: '2026-02',
                completedWeeks: 3,
                targetWeeks: 3,
                totalWeeks: 4,
                bonusCents: 500,
              },
            ],
          }),
        ],
        badges: [badge()],
        challenges: [challenge({ status: 'claimable' })],
        readyToClaimCount: 4,
        readyToClaimCents: 1450,
      }),
    );
    render_();
    await screen.findByText('Dish master');
    const names = Array.from(document.querySelectorAll('.claim-ready-name')).map(
      (n) => n.textContent,
    );
    expect(names).toEqual([
      'Read a book weekly streak!',
      'Clean toilets monthly streak!',
      'Dish master',
      'Spring sprint',
    ]);
    expect(screen.getByText('+$14.50')).toBeTruthy();
  });
});

describe('KidHomeHabitsBanner claiming', () => {
  const weekRow = () =>
    summary({
      habits: [
        weekly({
          templateId: 11,
          claimableWeeks: [
            {
              weekStart: '2026-02-23',
              weekEnd: '2026-03-01',
              completedDays: 5,
              targetDays: 5,
              bonusCents: 250,
            },
          ],
        }),
      ],
      readyToClaimCount: 1,
      readyToClaimCents: 250,
    });

  it('claims a weekly streak with the template and the week, and says what it paid', async () => {
    const u = user();
    serve(weekRow());
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 250 });
    render_();
    await screen.findByText('Read a book weekly streak!');
    serve(summary({ habits: [weekly()] }));
    await u.click(claimButton('Read a book weekly streak!'));
    expect(await screen.findByText('Claimed Read a book weekly bonus (+$2.50)!')).toBeTruthy();
    expect(claims()).toEqual([
      {
        helper: 'claimHabitWeek',
        args: [{ templateId: 11, weekStart: '2026-02-23', previewKidId: undefined }],
      },
    ]);
    expect(mocks.playAchievementSound).toHaveBeenCalledTimes(1);
    expect(onClaimed).toHaveBeenCalledTimes(1);
  });

  it('reads again after a claim, so the claimed row is gone', async () => {
    const u = user();
    serve(weekRow());
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 250 });
    render_();
    await screen.findByText('Read a book weekly streak!');
    serve(summary({ habits: [weekly()] }));
    await u.click(claimButton('Read a book weekly streak!'));
    await waitFor(() => expect(screen.queryByText('Read a book weekly streak!')).toBeNull());
    expect(reads()).toHaveLength(2);
  });

  it('claims a monthly streak with the template and the month key', async () => {
    const u = user();
    serve(
      summary({
        monthlyHabits: [
          monthly({
            templateId: 12,
            claimableMonths: [
              {
                monthKey: '2026-02',
                completedWeeks: 3,
                targetWeeks: 3,
                totalWeeks: 4,
                bonusCents: 500,
              },
            ],
          }),
        ],
        readyToClaimCount: 1,
      }),
    );
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 500 });
    render_();
    await screen.findByText('Clean toilets monthly streak!');
    await u.click(claimButton('Clean toilets monthly streak!'));
    expect(await screen.findByText('Claimed Clean toilets monthly bonus (+$5.00)!')).toBeTruthy();
    expect(claims()).toEqual([
      {
        helper: 'claimHabitMonth',
        args: [{ templateId: 12, monthKey: '2026-02', previewKidId: undefined }],
      },
    ]);
  });

  it('claims a badge with its id, and a trophy with no bonus says "Unlocked"', async () => {
    const u = user();
    serve(summary({ badges: [badge({ id: 21, bonusCents: 0 })], readyToClaimCount: 1 }));
    render_();
    await screen.findByText('Dish master');
    await u.click(claimButton('Dish master'));
    expect(await screen.findByText('Unlocked Dish master!')).toBeTruthy();
    expect(claims()).toEqual([{ helper: 'claimChoreBadge', args: [21, undefined] }]);
    expect(screen.queryByText(/Claimed/)).toBeNull();
  });

  it('claims a challenge with its id', async () => {
    const u = user();
    serve(
      summary({ challenges: [challenge({ id: 31, status: 'claimable' })], readyToClaimCount: 1 }),
    );
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 400 });
    render_();
    await screen.findByText('Spring sprint');
    await u.click(claimButton('Spring sprint'));
    expect(await screen.findByText('Claimed Spring sprint (+$4.00)!')).toBeTruthy();
    expect(claims()).toEqual([{ helper: 'claimCountdownChallenge', args: [31, undefined] }]);
  });

  it('claims for the previewed kid when a parent is previewing', async () => {
    const u = user();
    serve({
      ...weekRow(),
      monthlyHabits: [
        monthly({
          templateId: 12,
          claimableMonths: [
            {
              monthKey: '2026-02',
              completedWeeks: 3,
              targetWeeks: 3,
              totalWeeks: 4,
              bonusCents: 500,
            },
          ],
        }),
      ],
      badges: [badge({ id: 21 })],
      challenges: [challenge({ id: 31, status: 'claimable' })],
    });
    render_({ previewId: 7 });
    await screen.findByText('Dish master');
    await u.click(claimButton('Read a book weekly streak!'));
    await waitFor(() => expect(claims()).toHaveLength(1));
    await u.click(claimButton('Clean toilets monthly streak!'));
    await waitFor(() => expect(claims()).toHaveLength(2));
    await u.click(claimButton('Dish master'));
    await waitFor(() => expect(claims()).toHaveLength(3));
    await u.click(claimButton('Spring sprint'));
    await waitFor(() => expect(claims()).toHaveLength(4));
    expect(claims()).toEqual([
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

  it('disables every claim button and shows progress on the one pressed, and sends only once', async () => {
    const u = user();
    serve({ ...weekRow(), badges: [badge()] });
    let finish: () => void = () => {};
    server.claim = () =>
      new Promise((resolve) => {
        finish = () => resolve({ ok: true, alreadyClaimed: false, bonusCents: 250 });
      });
    render_();
    await screen.findByText('Dish master');
    const week = claimButton('Read a book weekly streak!') as HTMLButtonElement;
    const other = claimButton('Dish master') as HTMLButtonElement;
    await u.click(week);
    await waitFor(() => expect(week.textContent).toBe('Claiming…'));
    expect(week.disabled).toBe(true);
    expect(other.disabled).toBe(true);
    await u.click(week);
    await u.click(other);
    expect(claims()).toHaveLength(1);
    finish();
    await waitFor(() => expect(onClaimed).toHaveBeenCalledTimes(1));
  });

  it('says it could not claim, plays no sound, and leaves the button usable after a failure', async () => {
    const u = user();
    serve(weekRow());
    server.claim = async () => {
      throw new Error('offline');
    };
    render_();
    await screen.findByText('Read a book weekly streak!');
    await u.click(claimButton('Read a book weekly streak!'));
    expect(
      await screen.findByText('Could not claim right now. Check your connection and try again.'),
    ).toBeTruthy();
    expect(mocks.playAchievementSound).not.toHaveBeenCalled();
    expect(onClaimed).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Claimed/)).toBeNull();
    expect(reads()).toHaveLength(1);
    const button = claimButton('Read a book weekly streak!') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe('Claim $2.50');
  });

  it('clears the error when the kid tries again and it works', async () => {
    const u = user();
    serve(weekRow());
    server.claim = async () => {
      throw new Error('offline');
    };
    render_();
    await screen.findByText('Read a book weekly streak!');
    await u.click(claimButton('Read a book weekly streak!'));
    await screen.findByText('Could not claim right now. Check your connection and try again.');
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 250 });
    await u.click(claimButton('Read a book weekly streak!'));
    await screen.findByText('Claimed Read a book weekly bonus (+$2.50)!');
    expect(
      screen.queryByText('Could not claim right now. Check your connection and try again.'),
    ).toBeNull();
  });

  it('lets the kid close the "Claimed" message', async () => {
    const u = user();
    serve(weekRow());
    server.claim = async () => ({ ok: true, alreadyClaimed: false, bonusCents: 250 });
    render_();
    await screen.findByText('Read a book weekly streak!');
    await u.click(claimButton('Read a book weekly streak!'));
    const message = await screen.findByText('Claimed Read a book weekly bonus (+$2.50)!');
    const notification = message.closest<HTMLElement>('.cds--inline-notification')!;
    await u.click(within(notification).getByRole('button'));
    expect(screen.queryByText('Claimed Read a book weekly bonus (+$2.50)!')).toBeNull();
  });
});

describe('KidHomeHabitsBanner challenges in progress', () => {
  it('shows the title, description, time left, bonus and progress, never past the target', async () => {
    serve(
      summary({
        challenges: [
          challenge({
            completedCount: 7,
            targetCount: 5,
            daysLeft: 5,
            choreTitles: ['Dishes', 'Trash'],
          }),
        ],
      }),
    );
    render_();
    expect(await screen.findByText('Spring sprint')).toBeTruthy();
    expect(screen.getByText('Do chores all week')).toBeTruthy();
    expect(screen.getByText('5 days left')).toBeTruthy();
    expect(screen.getByText('+$4.00')).toBeTruthy();
    expect(screen.getByText('5 of 5 done')).toBeTruthy();
    expect(screen.getByText('Counts: Dishes, Trash · Ends Mar 9')).toBeTruthy();
  });

  it('names the one chore a challenge counts when only one is named', async () => {
    serve(summary({ challenges: [challenge({ choreTitles: ['Dishes'] })] }));
    render_();
    expect(await screen.findByText('Counts: Dishes · Ends Mar 9')).toBeTruthy();
  });

  it('says any approved chore counts when no chores are named, and hides a zero bonus', async () => {
    serve(
      summary({ challenges: [challenge({ bonusCents: 0, choreTitles: [], completedCount: 1 })] }),
    );
    render_();
    expect(await screen.findByText('1 of 5 done')).toBeTruthy();
    expect(screen.getByText('Any approved chore · Ends Mar 9')).toBeTruthy();
    expect(screen.queryByText(/^\+\$/)).toBeNull();
  });

  it('words the time left for the last day, one day, and an upcoming start', async () => {
    serve(
      summary({
        challenges: [
          challenge({ id: 1, title: 'A', daysLeft: 0 }),
          challenge({ id: 2, title: 'B', daysLeft: 1 }),
          challenge({ id: 3, title: 'C', status: 'upcoming', startsOn: '2026-03-10' }),
        ],
      }),
    );
    render_();
    expect(await screen.findByText('Last day!')).toBeTruthy();
    expect(screen.getByText('1 day left')).toBeTruthy();
    expect(screen.getByText('Starts Mar 10')).toBeTruthy();
  });

  it('marks a challenge with two days or fewer left in red, and one with more in purple', async () => {
    serve(
      summary({
        challenges: [
          challenge({ id: 1, title: 'Soon', daysLeft: 2 }),
          challenge({ id: 2, title: 'Later', daysLeft: 3 }),
        ],
      }),
    );
    render_();
    await screen.findByText('Soon');
    expect(screen.getByText('2 days left').closest('.cds--tag')!.className).toContain('red');
    expect(screen.getByText('3 days left').closest('.cds--tag')!.className).toContain('purple');
  });
});

describe('KidHomeHabitsBanner streaks and the achievements link', () => {
  it("shows this week's streaks, with the weekly and monthly cards", async () => {
    serve(summary({ habits: [weekly()], monthlyHabits: [monthly()] }));
    render_();
    expect(await screen.findByText(/This week.s streaks/)).toBeTruthy();
    expect(screen.getByText('Read a book')).toBeTruthy();
    expect(screen.getByText('Clean toilets')).toBeTruthy();
    expect(screen.queryByText('Ready to claim!')).toBeNull();
  });

  it('shows a monthly streak on its own, when the server sends no weekly ones', async () => {
    const data = summary({ habits: [], monthlyHabits: [monthly()] });
    serve(data);
    render_();
    expect(await screen.findByText('Clean toilets')).toBeTruthy();
  });

  it('copes with a server that sends no monthly list at all', async () => {
    const data = summary({ habits: [weekly()] });
    delete data.monthlyHabits;
    serve(data);
    render_();
    expect(await screen.findByText('Read a book')).toBeTruthy();
  });

  it('has a "My achievements" button with the earned count, and it opens the achievements', async () => {
    const u = user();
    serve(summary({ habits: [weekly()], totalEarnedCount: 3 }));
    render_({ onOpenAchievements });
    await u.click(await screen.findByRole('button', { name: 'My achievements (3)' }));
    expect(onOpenAchievements).toHaveBeenCalledTimes(1);
  });

  it('leaves the count off the button when nothing is earned yet', async () => {
    serve(summary({ habits: [weekly()], totalEarnedCount: 0 }));
    render_({ onOpenAchievements });
    expect(await screen.findByRole('button', { name: 'My achievements' })).toBeTruthy();
  });

  it('has no achievements button when the parent view gives no way to open it', async () => {
    serve(
      summary({ habits: [weekly()], badges: [badge({ status: 'claimed' })], totalEarnedCount: 1 }),
    );
    render_();
    await screen.findByText('Read a book');
    expect(screen.queryByRole('button', { name: /achievements/i })).toBeNull();
  });

  it('with badges but no streaks, offers "View my achievements" with the earned count', async () => {
    const u = user();
    serve(summary({ badges: [badge({ status: 'in_progress' })], totalEarnedCount: 2 }));
    render_({ onOpenAchievements });
    await u.click(await screen.findByRole('button', { name: 'View my achievements (2 earned)' }));
    expect(onOpenAchievements).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/This week.s streaks/)).toBeNull();
  });

  it('leaves the earned count off "View my achievements" when nothing is earned yet', async () => {
    serve(summary({ badges: [badge({ status: 'in_progress' })], totalEarnedCount: 0 }));
    render_({ onOpenAchievements });
    expect(await screen.findByRole('button', { name: 'View my achievements' })).toBeTruthy();
  });

  it('shows only one achievements button when there are streaks and badges', async () => {
    serve(
      summary({
        habits: [weekly()],
        badges: [badge({ status: 'in_progress' })],
        totalEarnedCount: 1,
      }),
    );
    render_({ onOpenAchievements });
    await screen.findByRole('button', { name: 'My achievements (1)' });
    expect(screen.queryByRole('button', { name: /View my achievements/ })).toBeNull();
  });

  it('shows nothing about achievements for badges alone when no way to open them is given', async () => {
    serve(summary({ badges: [badge({ status: 'in_progress' })] }));
    render_();
    await waitFor(() => expect(reads()).toHaveLength(1));
    await Promise.resolve();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
