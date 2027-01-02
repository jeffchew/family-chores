// Direct tests for the shared streak and badge helpers (issue #43). They feed Kid Home's banner,
// the Trophy Case and the parent's Achievements view, so a wrong stage, a wrong day highlight or a
// wrong bonus amount shows up on every one of them.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  MonthlyStreakCard,
  MonthWeekDots,
  StreakCard,
  WeekDots,
  badgeGoalText,
  countdownLabel,
  formatMonthKey,
  monthlyStreakStage,
  resolveStreakTheme,
  streakStage,
  streakStageArtSrc,
} from '../../../src/web/views/achievements/habitHelpers';
import { challenge, monthly, weekly } from '../achievementFixtures';

const RING_CIRCUMFERENCE = 2 * Math.PI * 45;

function ringOffset(container: HTMLElement): number {
  return Number(container.querySelector('.streak-ring-fill')!.getAttribute('stroke-dashoffset'));
}

function emblemSrc(container: HTMLElement): string | null {
  return container.querySelector('img.streak-emblem-img')!.getAttribute('src');
}

function slots(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.streak-day-slot'));
}

describe('resolveStreakTheme', () => {
  it('uses the explicit theme before any title or icon', () => {
    expect(
      resolveStreakTheme({ streakTheme: 'piano', choreTitle: 'Read a book', choreIcon: 'laptop' }),
    ).toBe('piano');
  });

  it.each([
    ['Clean the toilet', 'toilet'],
    ['Wipe the COMMODE', 'toilet'],
    ['Scrub wc', 'toilet'],
    ['Wipe the sink', 'sink'],
    ['Bathroom vanity', 'sink'],
    ['Polish faucet', 'sink'],
    ['Rinse basin', 'sink'],
    ['Read a book', 'reading'],
    ['Story time', 'reading'],
    ['Finish a chapter', 'reading'],
    ['Practice piano', 'piano'],
    ['Violin lesson', 'piano'],
    ['Guitar', 'piano'],
    ['Typing practice', 'typing'],
    ['Keyboard drills', 'typing'],
    ['Coding hour', 'typing'],
  ] as const)('maps the title "%s" to %s', (choreTitle, expected) => {
    expect(resolveStreakTheme({ choreTitle })).toBe(expected);
  });

  it.each([
    ['Clean toilets', 'toilet'],
    ['Scrub commodes', 'toilet'],
    ['Wipe the sinks', 'sink'],
    ['Clean vanities', 'sink'],
    ['Polish faucets', 'sink'],
    ['Rinse basins', 'sink'],
  ] as const)('maps the plural title "%s" to %s', (choreTitle, expected) => {
    expect(resolveStreakTheme({ choreTitle })).toBe(expected);
  });

  it('matches toilet and sink words only as whole words', () => {
    // "sinking" has the word "sink" inside it but is not about a sink.
    expect(resolveStreakTheme({ choreTitle: 'Sinking feeling' })).toBe('flame');
    expect(resolveStreakTheme({ choreTitle: 'Awc' })).toBe('flame');
  });

  it('checks toilet and sink before reading, so a toilet-book chore is a toilet', () => {
    expect(resolveStreakTheme({ choreTitle: 'Clean the toilet book shelf' })).toBe('toilet');
    expect(resolveStreakTheme({ choreTitle: 'Sink and story' })).toBe('sink');
  });

  it('falls back to the chore icon when the title says nothing', () => {
    expect(resolveStreakTheme({ choreTitle: 'Tidy up', choreIcon: 'book' })).toBe('reading');
    expect(resolveStreakTheme({ choreTitle: 'Tidy up', choreIcon: 'music' })).toBe('piano');
    expect(resolveStreakTheme({ choreTitle: 'Tidy up', choreIcon: 'laptop' })).toBe('typing');
    expect(resolveStreakTheme({ choreIcon: 'BOOK' })).toBe('reading');
  });

  it('lets the title win over the icon', () => {
    expect(resolveStreakTheme({ choreTitle: 'Piano', choreIcon: 'book' })).toBe('piano');
  });

  it('falls back to flame with no hints, null hints or an unknown icon', () => {
    expect(resolveStreakTheme({})).toBe('flame');
    expect(resolveStreakTheme({ streakTheme: null, choreTitle: null, choreIcon: null })).toBe(
      'flame',
    );
    expect(resolveStreakTheme({ choreTitle: 'Tidy up', choreIcon: 'broom' })).toBe('flame');
  });
});

describe('streakStageArtSrc', () => {
  it('uses the flame file names for the flame theme and the default', () => {
    expect(streakStageArtSrc(2)).toBe('/badges/streak-stage-2.webp');
    expect(streakStageArtSrc(0, 'flame')).toBe('/badges/streak-stage-0.webp');
  });

  it('puts the theme in the file name for the other themes', () => {
    expect(streakStageArtSrc(3, 'reading')).toBe('/badges/streak-reading-3.webp');
    expect(streakStageArtSrc(1, 'sink')).toBe('/badges/streak-sink-1.webp');
  });
});

describe('streakStage', () => {
  it('is stage 0 with nothing done this week', () => {
    expect(streakStage(weekly({ thisWeekCompletedDays: 0, currentWeekStreak: 0 }))).toBe(0);
  });

  it('is stage 1 with some days done but short of the goal', () => {
    expect(
      streakStage(weekly({ thisWeekCompletedDays: 1, weeklyTargetDays: 5, currentWeekStreak: 0 })),
    ).toBe(1);
    expect(
      streakStage(weekly({ thisWeekCompletedDays: 4, weeklyTargetDays: 5, currentWeekStreak: 0 })),
    ).toBe(1);
  });

  it('is stage 2 once the goal is hit with no running streak', () => {
    expect(
      streakStage(weekly({ thisWeekCompletedDays: 5, weeklyTargetDays: 5, currentWeekStreak: 0 })),
    ).toBe(2);
    expect(
      streakStage(weekly({ thisWeekCompletedDays: 6, weeklyTargetDays: 5, currentWeekStreak: 1 })),
    ).toBe(2);
  });

  it('is stage 3 from a two-week streak, even before this week has any days', () => {
    expect(streakStage(weekly({ thisWeekCompletedDays: 0, currentWeekStreak: 2 }))).toBe(3);
    expect(streakStage(weekly({ thisWeekCompletedDays: 5, currentWeekStreak: 7 }))).toBe(3);
  });
});

describe('monthlyStreakStage', () => {
  it('is stage 0 with no finished weeks', () => {
    expect(monthlyStreakStage(monthly({ thisMonthCompletedWeeks: 0 }))).toBe(0);
  });

  it('is stage 1 with some weeks done but short of the goal', () => {
    expect(
      monthlyStreakStage(monthly({ thisMonthCompletedWeeks: 2, thisMonthTargetWeeks: 3 })),
    ).toBe(1);
  });

  it('is stage 2 once the goal is hit with no running streak', () => {
    expect(
      monthlyStreakStage(
        monthly({ thisMonthCompletedWeeks: 3, thisMonthTargetWeeks: 3, currentMonthStreak: 1 }),
      ),
    ).toBe(2);
  });

  it('is stage 3 from a two-month streak', () => {
    expect(monthlyStreakStage(monthly({ thisMonthCompletedWeeks: 0, currentMonthStreak: 2 }))).toBe(
      3,
    );
  });
});

describe('formatMonthKey', () => {
  it('gives the long month name', () => {
    expect(formatMonthKey('2026-12')).toBe('December');
    expect(formatMonthKey('2026-01', 'long')).toBe('January');
  });

  it('gives the short month and the year in the shortYear style', () => {
    expect(formatMonthKey('2026-12', 'shortYear')).toBe('Dec 2026');
    expect(formatMonthKey('2027-02', 'shortYear')).toBe('Feb 2027');
  });

  it('returns the key as it was for a month outside 1 to 12', () => {
    expect(formatMonthKey('2026-13')).toBe('2026-13');
    expect(formatMonthKey('2026-00', 'shortYear')).toBe('2026-00');
    expect(formatMonthKey('garbage')).toBe('garbage');
  });
});

describe('badgeGoalText', () => {
  it('names the metric the goal counts', () => {
    expect(badgeGoalText('day_streak', 7)).toBe('7-day streak');
    expect(badgeGoalText('weekly_streak', 4)).toBe('4-week streak');
    expect(badgeGoalText('total_completions', 25)).toBe('25 completions');
  });
});

describe('countdownLabel', () => {
  it('says the challenge is done once it is claimed, whatever the days left', () => {
    expect(countdownLabel(challenge({ status: 'claimed', daysLeft: 3 }))).toBe('Completed!');
  });

  it('says the goal is reached once it is claimable', () => {
    expect(countdownLabel(challenge({ status: 'claimable', daysLeft: 3 }))).toBe('Goal reached!');
  });

  it('gives the start date for an upcoming challenge', () => {
    expect(countdownLabel(challenge({ status: 'upcoming', startsOn: '2026-03-09' }))).toBe(
      'Starts Mar 9',
    );
  });

  it('counts the days left for an active challenge', () => {
    expect(countdownLabel(challenge({ status: 'active', daysLeft: 0 }))).toBe('Last day!');
    expect(countdownLabel(challenge({ status: 'active', daysLeft: 1 }))).toBe('1 day left');
    expect(countdownLabel(challenge({ status: 'active', daysLeft: 2 }))).toBe('2 days left');
    expect(countdownLabel(challenge({ status: 'active', daysLeft: 12 }))).toBe('12 days left');
  });
});

describe('WeekDots', () => {
  it('lists the seven weekdays Monday first and counts the days done for a screen reader', () => {
    const { container } = render(
      <WeekDots days={[true, true, false, true, false, false, false]} />,
    );
    expect(screen.getByRole('img', { name: '3 of 7 days completed this week' })).toBeTruthy();
    const letters = Array.from(container.querySelectorAll('.streak-day-letter')).map(
      (el) => el.textContent,
    );
    expect(letters).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S']);
  });

  it('marks exactly the finished days', () => {
    const { container } = render(
      <WeekDots days={[true, false, true, false, false, false, true]} />,
    );
    const done = slots(container).map((s) => !!s.querySelector('.streak-day-circle-done'));
    expect(done).toEqual([true, false, true, false, false, false, true]);
  });

  it('counts zero days when the list is empty or short', () => {
    render(<WeekDots days={[]} />);
    expect(screen.getByRole('img', { name: '0 of 7 days completed this week' })).toBeTruthy();
  });

  it('treats a day missing from a short list as not done', () => {
    const { container } = render(<WeekDots days={[true]} />);
    const done = slots(container).map((s) => !!s.querySelector('.streak-day-circle-done'));
    expect(done).toEqual([true, false, false, false, false, false, false]);
  });

  it('highlights today when it is not done yet, with a pip and an active letter', () => {
    const { container } = render(
      <WeekDots days={[true, false, false, false, false, false, false]} todayIndex={2} />,
    );
    const all = slots(container);
    expect(all.map((s) => s.classList.contains('streak-day-slot-today'))).toEqual([
      false,
      false,
      true,
      false,
      false,
      false,
      false,
    ]);
    const today = all[2]!;
    expect(today.querySelector('.streak-day-circle-today')).toBeTruthy();
    expect(today.querySelector('.streak-today-pip')).toBeTruthy();
    expect(today.querySelector('.streak-day-letter-active')).toBeTruthy();
    // A day that is neither done nor today has a plain circle and a quiet letter.
    expect(all[3]!.querySelector('.streak-day-circle-today')).toBeNull();
    expect(all[3]!.querySelector('.streak-today-pip')).toBeNull();
    expect(all[3]!.querySelector('.streak-day-letter-active')).toBeNull();
  });

  it('shows today as done, not as a pip, when today is already finished', () => {
    const { container } = render(
      <WeekDots days={[false, false, true, false, false, false, false]} todayIndex={2} />,
    );
    const today = slots(container)[2]!;
    expect(today.classList.contains('streak-day-slot-today')).toBe(true);
    expect(today.querySelector('.streak-day-circle-done')).toBeTruthy();
    expect(today.querySelector('.streak-day-circle-today')).toBeNull();
    expect(today.querySelector('.streak-today-pip')).toBeNull();
    expect(today.querySelector('.streak-day-letter-active')).toBeTruthy();
  });

  it('keeps a finished day other than today lit but not highlighted as today', () => {
    const { container } = render(
      <WeekDots days={[true, false, false, false, false, false, false]} todayIndex={4} />,
    );
    const first = slots(container)[0]!;
    expect(first.classList.contains('streak-day-slot-today')).toBe(false);
    expect(first.querySelector('.streak-day-circle-done')).toBeTruthy();
    expect(first.querySelector('.streak-day-letter-active')).toBeTruthy();
  });

  it('highlights nothing when today is not in this week', () => {
    const { container } = render(
      <WeekDots days={[false, false, false, false, false, false, false]} />,
    );
    expect(container.querySelector('.streak-day-slot-today')).toBeNull();
    expect(container.querySelector('.streak-today-pip')).toBeNull();
  });
});

describe('MonthWeekDots', () => {
  it('labels the weeks W1 onward and counts the weeks done out of the weeks in the month', () => {
    const { container } = render(<MonthWeekDots weeks={[true, false, true, false, false]} />);
    expect(screen.getByRole('img', { name: '2 of 5 weeks completed this month' })).toBeTruthy();
    const letters = Array.from(container.querySelectorAll('.streak-day-letter')).map(
      (el) => el.textContent,
    );
    expect(letters).toEqual(['W1', 'W2', 'W3', 'W4', 'W5']);
  });

  it('marks exactly the finished weeks', () => {
    const { container } = render(<MonthWeekDots weeks={[false, true, true, false]} />);
    expect(screen.getByRole('img', { name: '2 of 4 weeks completed this month' })).toBeTruthy();
    const done = slots(container).map((s) => !!s.querySelector('.streak-day-circle-done'));
    expect(done).toEqual([false, true, true, false]);
  });

  it('highlights the current week with a pip when it is not done', () => {
    const { container } = render(
      <MonthWeekDots weeks={[true, false, false, false]} currentWeekIndex={1} />,
    );
    const all = slots(container);
    expect(all.map((s) => s.classList.contains('streak-day-slot-today'))).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect(all[1]!.querySelector('.streak-day-circle-today')).toBeTruthy();
    expect(all[1]!.querySelector('.streak-today-pip')).toBeTruthy();
    expect(all[1]!.querySelector('.streak-day-letter-active')).toBeTruthy();
    expect(all[2]!.querySelector('.streak-today-pip')).toBeNull();
    expect(all[2]!.querySelector('.streak-day-letter-active')).toBeNull();
  });

  it('shows the current week as done, not as a pip, once it is finished', () => {
    const { container } = render(
      <MonthWeekDots weeks={[false, true, false, false]} currentWeekIndex={1} />,
    );
    const current = slots(container)[1]!;
    expect(current.querySelector('.streak-day-circle-done')).toBeTruthy();
    expect(current.querySelector('.streak-day-circle-today')).toBeNull();
    expect(current.querySelector('.streak-today-pip')).toBeNull();
  });

  it('keeps a finished earlier week lit and not highlighted', () => {
    const { container } = render(
      <MonthWeekDots weeks={[true, false, false, false]} currentWeekIndex={2} />,
    );
    const first = slots(container)[0]!;
    expect(first.classList.contains('streak-day-slot-today')).toBe(false);
    expect(first.querySelector('.streak-day-letter-active')).toBeTruthy();
  });

  it('highlights nothing when no current week is given', () => {
    const { container } = render(<MonthWeekDots weeks={[false, false, false, false]} />);
    expect(container.querySelector('.streak-day-slot-today')).toBeNull();
  });
});

describe('StreakCard', () => {
  it('shows the chore, the days done against the goal, and the weekday tracker', () => {
    const { container } = render(
      <StreakCard
        habit={weekly({
          choreTitle: 'Read a book',
          thisWeekCompletedDays: 2,
          weeklyTargetDays: 5,
          thisWeekDays: [true, true, false, false, false, false, false],
        })}
      />,
    );
    expect(screen.getByText('Read a book')).toBeTruthy();
    expect(screen.getByText('2/5 days')).toBeTruthy();
    expect(screen.getByRole('img', { name: '2 of 7 days completed this week' })).toBeTruthy();
    expect(container.querySelector('.streak-card-hit')).toBeNull();
  });

  describe('status text', () => {
    it('invites a first day when nothing is done', () => {
      render(<StreakCard habit={weekly({ thisWeekCompletedDays: 0, weeklyTargetDays: 4 })} />);
      expect(screen.getByText('Finish 4 days Mon–Sun to spark')).toBeTruthy();
    });

    it('counts the days still to go', () => {
      render(<StreakCard habit={weekly({ thisWeekCompletedDays: 2, weeklyTargetDays: 5 })} />);
      expect(screen.getByText('3 more days to hit your goal')).toBeTruthy();
    });

    it('says one more day when only one is left', () => {
      render(<StreakCard habit={weekly({ thisWeekCompletedDays: 4, weeklyTargetDays: 5 })} />);
      expect(screen.getByText('Just 1 more day to hit your goal!')).toBeTruthy();
    });

    it('says one more day for a goal of one day with nothing done yet', () => {
      render(<StreakCard habit={weekly({ thisWeekCompletedDays: 0, weeklyTargetDays: 1 })} />);
      expect(screen.getByText('Just 1 more day to hit your goal!')).toBeTruthy();
    });

    it('celebrates a hit goal with no streak behind it', () => {
      render(
        <StreakCard
          habit={weekly({ thisWeekCompletedDays: 5, weeklyTargetDays: 5, currentWeekStreak: 1 })}
        />,
      );
      expect(screen.getByText('Goal hit! Keep the streak rolling')).toBeTruthy();
    });

    it('names the streak length once the goal is hit two weeks running', () => {
      render(
        <StreakCard
          habit={weekly({ thisWeekCompletedDays: 5, weeklyTargetDays: 5, currentWeekStreak: 3 })}
        />,
      );
      expect(screen.getByText('On fire! 3 weeks in a row')).toBeTruthy();
    });

    it('does not claim a streak while this week is still short, even with a long streak', () => {
      render(
        <StreakCard
          habit={weekly({ thisWeekCompletedDays: 3, weeklyTargetDays: 5, currentWeekStreak: 3 })}
        />,
      );
      expect(screen.getByText('2 more days to hit your goal')).toBeTruthy();
      expect(screen.queryByText(/On fire/)).toBeNull();
    });
  });

  describe('goal tag and card state', () => {
    it('is green and marks the card as hit once the goal is reached', () => {
      const { container } = render(
        <StreakCard habit={weekly({ thisWeekCompletedDays: 5, weeklyTargetDays: 5 })} />,
      );
      expect(screen.getByText('5/5 days').closest('.cds--tag')!.className).toContain('green');
      expect(container.querySelector('.streak-card-hit')).toBeTruthy();
    });

    it('is teal while short of the goal', () => {
      render(<StreakCard habit={weekly({ thisWeekCompletedDays: 2, weeklyTargetDays: 5 })} />);
      expect(screen.getByText('2/5 days').closest('.cds--tag')!.className).toContain('teal');
    });

    it('is purple on a running streak that has not hit this week yet', () => {
      render(
        <StreakCard
          habit={weekly({ thisWeekCompletedDays: 1, weeklyTargetDays: 5, currentWeekStreak: 2 })}
        />,
      );
      expect(screen.getByText('1/5 days').closest('.cds--tag')!.className).toContain('purple');
    });

    it('is green, not purple, when a running streak has hit the goal', () => {
      render(
        <StreakCard
          habit={weekly({ thisWeekCompletedDays: 5, weeklyTargetDays: 5, currentWeekStreak: 2 })}
        />,
      );
      expect(screen.getByText('5/5 days').closest('.cds--tag')!.className).toContain('green');
    });

    it('adds the stage class and the compact class only when asked', () => {
      const { container, rerender } = render(
        <StreakCard habit={weekly({ thisWeekCompletedDays: 1 })} />,
      );
      expect(container.querySelector('.streak-card-stage-1')).toBeTruthy();
      expect(container.querySelector('.streak-card-compact')).toBeNull();
      rerender(<StreakCard habit={weekly({ thisWeekCompletedDays: 1 })} compact />);
      expect(container.querySelector('.streak-card-compact')).toBeTruthy();
    });
  });

  describe('artwork and ring', () => {
    it('picks the themed emblem for the stage', () => {
      const { container } = render(
        <StreakCard
          habit={weekly({
            choreTitle: 'Piano practice',
            thisWeekCompletedDays: 5,
            weeklyTargetDays: 5,
            currentWeekStreak: 0,
          })}
        />,
      );
      expect(emblemSrc(container)).toBe('/badges/streak-piano-2.webp');
    });

    it('uses the explicit theme over the chore title', () => {
      const { container } = render(
        <StreakCard
          habit={weekly({ choreTitle: 'Read a book', streakTheme: 'typing', currentWeekStreak: 2 })}
        />,
      );
      expect(emblemSrc(container)).toBe('/badges/streak-typing-3.webp');
    });

    it('uses the flame emblem for a chore with no theme hints', () => {
      const { container } = render(
        <StreakCard habit={weekly({ choreTitle: 'Tidy up', thisWeekCompletedDays: 0 })} />,
      );
      expect(emblemSrc(container)).toBe('/badges/streak-stage-0.webp');
    });

    it('fills the ring in proportion to the days done', () => {
      const { container, rerender } = render(
        <StreakCard habit={weekly({ thisWeekCompletedDays: 0, weeklyTargetDays: 4 })} />,
      );
      expect(ringOffset(container)).toBeCloseTo(RING_CIRCUMFERENCE, 5);
      rerender(<StreakCard habit={weekly({ thisWeekCompletedDays: 1, weeklyTargetDays: 4 })} />);
      expect(ringOffset(container)).toBeCloseTo(RING_CIRCUMFERENCE * 0.75, 5);
      rerender(<StreakCard habit={weekly({ thisWeekCompletedDays: 4, weeklyTargetDays: 4 })} />);
      expect(ringOffset(container)).toBeCloseTo(0, 5);
    });

    it('never overfills the ring past the goal', () => {
      const { container } = render(
        <StreakCard habit={weekly({ thisWeekCompletedDays: 7, weeklyTargetDays: 5 })} />,
      );
      expect(ringOffset(container)).toBeCloseTo(0, 5);
    });

    it('does not divide by zero for a goal of zero days', () => {
      const { container } = render(
        <StreakCard habit={weekly({ thisWeekCompletedDays: 0, weeklyTargetDays: 0 })} />,
      );
      expect(Number.isFinite(ringOffset(container))).toBe(true);
      expect(ringOffset(container)).toBeCloseTo(RING_CIRCUMFERENCE, 5);
    });
  });

  describe('week pill', () => {
    it('shows the running week streak', () => {
      render(<StreakCard habit={weekly({ currentWeekStreak: 4 })} />);
      expect(screen.getByText('4 wk')).toBeTruthy();
    });

    it('is absent with no streak', () => {
      render(<StreakCard habit={weekly({ currentWeekStreak: 0 })} />);
      expect(screen.queryByText(/ wk$/)).toBeNull();
    });
  });

  describe('today highlight', () => {
    // The week starts Monday 2026-03-02.
    it('lights the slot for today inside the week', () => {
      const { container } = render(
        <StreakCard habit={weekly({ thisWeekStart: '2026-03-02' })} today="2026-03-04" />,
      );
      expect(slots(container).map((s) => s.classList.contains('streak-day-slot-today'))).toEqual([
        false,
        false,
        true,
        false,
        false,
        false,
        false,
      ]);
    });

    it('lights Monday on the first day and Sunday on the last', () => {
      const first = render(
        <StreakCard habit={weekly({ thisWeekStart: '2026-03-02' })} today="2026-03-02" />,
      );
      expect(slots(first.container)[0]!.classList.contains('streak-day-slot-today')).toBe(true);
      first.unmount();
      const last = render(
        <StreakCard habit={weekly({ thisWeekStart: '2026-03-02' })} today="2026-03-08" />,
      );
      expect(slots(last.container)[6]!.classList.contains('streak-day-slot-today')).toBe(true);
    });

    it('lights nothing for a day before or after the week', () => {
      const before = render(
        <StreakCard habit={weekly({ thisWeekStart: '2026-03-02' })} today="2026-03-01" />,
      );
      expect(before.container.querySelector('.streak-day-slot-today')).toBeNull();
      before.unmount();
      const after = render(
        <StreakCard habit={weekly({ thisWeekStart: '2026-03-02' })} today="2026-03-09" />,
      );
      expect(after.container.querySelector('.streak-day-slot-today')).toBeNull();
    });

    it('lights nothing when today is not given or is not a date', () => {
      const none = render(<StreakCard habit={weekly()} />);
      expect(none.container.querySelector('.streak-day-slot-today')).toBeNull();
      none.unmount();
      const bad = render(<StreakCard habit={weekly()} today="soon" />);
      expect(bad.container.querySelector('.streak-day-slot-today')).toBeNull();
      bad.unmount();
      const badStart = render(
        <StreakCard habit={weekly({ thisWeekStart: 'x-y-z' })} today="2026-03-04" />,
      );
      expect(badStart.container.querySelector('.streak-day-slot-today')).toBeNull();
    });

    it('counts days across a month boundary', () => {
      const { container } = render(
        <StreakCard habit={weekly({ thisWeekStart: '2026-02-23' })} today="2026-03-01" />,
      );
      expect(slots(container)[6]!.classList.contains('streak-day-slot-today')).toBe(true);
    });
  });

  describe('bonus pill', () => {
    it('shows the weekly bonus in dollars while the goal is still open', () => {
      const { container } = render(
        <StreakCard
          habit={weekly({ weeklyBonusCents: 250, thisWeekCompletedDays: 2, weeklyTargetDays: 5 })}
        />,
      );
      expect(screen.getByText('$2.50 weekly bonus')).toBeTruthy();
      expect(container.querySelector('.streak-prize-pill-unlocked')).toBeNull();
    });

    it('says when it is ready once the goal is hit', () => {
      const { container } = render(
        <StreakCard
          habit={weekly({ weeklyBonusCents: 250, thisWeekCompletedDays: 5, weeklyTargetDays: 5 })}
        />,
      );
      expect(screen.getByText('$2.50 ready Monday')).toBeTruthy();
      expect(screen.queryByText(/weekly bonus/)).toBeNull();
      expect(container.querySelector('.streak-prize-pill-unlocked')).toBeTruthy();
    });

    it('writes whole and odd cent amounts to two places', () => {
      const { rerender } = render(<StreakCard habit={weekly({ weeklyBonusCents: 100 })} />);
      expect(screen.getByText('$1.00 weekly bonus')).toBeTruthy();
      rerender(<StreakCard habit={weekly({ weeklyBonusCents: 5 })} />);
      expect(screen.getByText('$0.05 weekly bonus')).toBeTruthy();
    });

    it('is absent, with no footer, when the habit has no bonus', () => {
      const { container } = render(<StreakCard habit={weekly({ weeklyBonusCents: 0 })} />);
      expect(screen.queryByText(/bonus|ready Monday/)).toBeNull();
      expect(container.querySelector('.streak-card-footer')).toBeNull();
    });
  });

  describe('best streak', () => {
    it('is hidden unless asked for', () => {
      render(<StreakCard habit={weekly({ bestWeekStreak: 6 })} />);
      expect(screen.queryByText(/Best:/)).toBeNull();
    });

    it('shows the best week streak when asked', () => {
      render(<StreakCard habit={weekly({ bestWeekStreak: 6 })} showBestStreak />);
      expect(screen.getByText('Best: 6 wk')).toBeTruthy();
    });

    it('is hidden when asked for but there is no best streak yet', () => {
      render(<StreakCard habit={weekly({ bestWeekStreak: 0 })} showBestStreak />);
      expect(screen.queryByText(/Best:/)).toBeNull();
    });

    it('shows with no bonus pill when the habit has no bonus', () => {
      const { container } = render(
        <StreakCard habit={weekly({ weeklyBonusCents: 0, bestWeekStreak: 3 })} showBestStreak />,
      );
      expect(screen.getByText('Best: 3 wk')).toBeTruthy();
      expect(container.querySelector('.streak-prize-pill')).toBeNull();
    });

    it('shows beside the bonus pill when both apply', () => {
      render(
        <StreakCard habit={weekly({ weeklyBonusCents: 250, bestWeekStreak: 3 })} showBestStreak />,
      );
      expect(screen.getByText('$2.50 weekly bonus')).toBeTruthy();
      expect(screen.getByText('Best: 3 wk')).toBeTruthy();
    });
  });

  describe('chore icon', () => {
    it('draws the chore icon beside the name when it is a known icon', () => {
      const { container } = render(<StreakCard habit={weekly({ choreIcon: 'book' })} />);
      expect(container.querySelector('.streak-card-name svg')).toBeTruthy();
    });

    it('draws nothing for a missing or unknown icon', () => {
      const none = render(<StreakCard habit={weekly({ choreIcon: null })} />);
      expect(none.container.querySelector('.streak-card-name svg')).toBeNull();
      none.unmount();
      const unknown = render(<StreakCard habit={weekly({ choreIcon: 'not-an-icon' })} />);
      expect(unknown.container.querySelector('.streak-card-name svg')).toBeNull();
    });
  });
});

describe('MonthlyStreakCard', () => {
  it('shows the chore, the weeks done against the goal, and the week tracker', () => {
    const { container } = render(
      <MonthlyStreakCard
        habit={monthly({
          choreTitle: 'Clean toilets',
          thisMonthCompletedWeeks: 1,
          thisMonthTargetWeeks: 3,
          thisMonthWeeks: [true, false, false, false],
        })}
      />,
    );
    expect(screen.getByText('Clean toilets')).toBeTruthy();
    expect(screen.getByText('1/3 wks')).toBeTruthy();
    expect(screen.getByRole('img', { name: '1 of 4 weeks completed this month' })).toBeTruthy();
    expect(container.querySelector('.streak-card-hit')).toBeNull();
  });

  it('passes the current week to the tracker', () => {
    const { container } = render(
      <MonthlyStreakCard habit={monthly({ thisMonthCurrentWeekIndex: 2 })} />,
    );
    expect(slots(container).map((s) => s.classList.contains('streak-day-slot-today'))).toEqual([
      false,
      false,
      true,
      false,
    ]);
  });

  describe('status text', () => {
    it('names the month and the weeks to finish when nothing is done', () => {
      render(
        <MonthlyStreakCard
          habit={monthly({
            thisMonthKey: '2026-03',
            thisMonthCompletedWeeks: 0,
            thisMonthTargetWeeks: 3,
            thisMonthTotalWeeks: 5,
          })}
        />,
      );
      expect(screen.getByText('March · Finish 3 of 5 weeks')).toBeTruthy();
    });

    it('counts the weeks still to go', () => {
      render(
        <MonthlyStreakCard
          habit={monthly({
            thisMonthCompletedWeeks: 1,
            thisMonthTargetWeeks: 4,
            thisMonthTotalWeeks: 5,
          })}
        />,
      );
      expect(screen.getByText('March · 3 more weeks to hit your goal')).toBeTruthy();
    });

    it('says one more week when only one is left', () => {
      render(
        <MonthlyStreakCard
          habit={monthly({ thisMonthCompletedWeeks: 2, thisMonthTargetWeeks: 3 })}
        />,
      );
      expect(screen.getByText('March · Just 1 more week to hit your goal!')).toBeTruthy();
    });

    it('says when the goal is hit and when the bonus is ready', () => {
      render(
        <MonthlyStreakCard
          habit={monthly({
            thisMonthKey: '2026-11',
            thisMonthCompletedWeeks: 3,
            thisMonthTargetWeeks: 3,
            currentMonthStreak: 1,
          })}
        />,
      );
      expect(screen.getByText('November goal hit! Ready after Nov')).toBeTruthy();
    });

    it('names the streak length once the goal is hit two months running', () => {
      render(
        <MonthlyStreakCard
          habit={monthly({
            thisMonthCompletedWeeks: 3,
            thisMonthTargetWeeks: 3,
            currentMonthStreak: 4,
          })}
        />,
      );
      expect(screen.getByText('On fire! 4 months in a row')).toBeTruthy();
    });

    it('does not claim a streak while this month is still short', () => {
      render(
        <MonthlyStreakCard
          habit={monthly({
            thisMonthCompletedWeeks: 1,
            thisMonthTargetWeeks: 3,
            currentMonthStreak: 5,
          })}
        />,
      );
      expect(screen.getByText('March · 2 more weeks to hit your goal')).toBeTruthy();
      expect(screen.queryByText(/On fire/)).toBeNull();
    });
  });

  describe('goal tag and card state', () => {
    it('is green and marks the card as hit once the goal is reached', () => {
      const { container } = render(
        <MonthlyStreakCard
          habit={monthly({ thisMonthCompletedWeeks: 3, thisMonthTargetWeeks: 3 })}
        />,
      );
      expect(screen.getByText('3/3 wks').closest('.cds--tag')!.className).toContain('green');
      expect(container.querySelector('.streak-card-hit')).toBeTruthy();
    });

    it('is teal while short of the goal', () => {
      render(
        <MonthlyStreakCard
          habit={monthly({ thisMonthCompletedWeeks: 1, thisMonthTargetWeeks: 3 })}
        />,
      );
      expect(screen.getByText('1/3 wks').closest('.cds--tag')!.className).toContain('teal');
    });

    it('is purple on a running streak that has not hit this month yet', () => {
      render(
        <MonthlyStreakCard
          habit={monthly({
            thisMonthCompletedWeeks: 1,
            thisMonthTargetWeeks: 3,
            currentMonthStreak: 2,
          })}
        />,
      );
      expect(screen.getByText('1/3 wks').closest('.cds--tag')!.className).toContain('purple');
    });

    it('adds the compact class only when asked', () => {
      const { container, rerender } = render(<MonthlyStreakCard habit={monthly()} />);
      expect(container.querySelector('.streak-card-compact')).toBeNull();
      rerender(<MonthlyStreakCard habit={monthly()} compact />);
      expect(container.querySelector('.streak-card-compact')).toBeTruthy();
    });
  });

  describe('artwork and ring', () => {
    it('picks the themed emblem for the stage', () => {
      const { container } = render(
        <MonthlyStreakCard
          habit={monthly({
            choreTitle: 'Clean the toilet',
            thisMonthCompletedWeeks: 1,
            thisMonthTargetWeeks: 3,
          })}
        />,
      );
      expect(emblemSrc(container)).toBe('/badges/streak-toilet-1.webp');
    });

    it('goes to the top stage on a two-month streak', () => {
      const { container } = render(
        <MonthlyStreakCard habit={monthly({ streakTheme: 'sink', currentMonthStreak: 2 })} />,
      );
      expect(emblemSrc(container)).toBe('/badges/streak-sink-3.webp');
    });

    it('fills the ring in proportion to the weeks done, and never past full', () => {
      const { container, rerender } = render(
        <MonthlyStreakCard
          habit={monthly({ thisMonthCompletedWeeks: 0, thisMonthTargetWeeks: 4 })}
        />,
      );
      expect(ringOffset(container)).toBeCloseTo(RING_CIRCUMFERENCE, 5);
      rerender(
        <MonthlyStreakCard
          habit={monthly({ thisMonthCompletedWeeks: 1, thisMonthTargetWeeks: 4 })}
        />,
      );
      expect(ringOffset(container)).toBeCloseTo(RING_CIRCUMFERENCE * 0.75, 5);
      rerender(
        <MonthlyStreakCard
          habit={monthly({ thisMonthCompletedWeeks: 5, thisMonthTargetWeeks: 4 })}
        />,
      );
      expect(ringOffset(container)).toBeCloseTo(0, 5);
    });

    it('does not divide by zero for a goal of zero weeks', () => {
      const { container } = render(
        <MonthlyStreakCard
          habit={monthly({ thisMonthCompletedWeeks: 0, thisMonthTargetWeeks: 0 })}
        />,
      );
      expect(Number.isFinite(ringOffset(container))).toBe(true);
    });
  });

  describe('month pill', () => {
    it('shows the running month streak', () => {
      render(<MonthlyStreakCard habit={monthly({ currentMonthStreak: 3 })} />);
      expect(screen.getByText('3 mo')).toBeTruthy();
    });

    it('is absent with no streak', () => {
      render(<MonthlyStreakCard habit={monthly({ currentMonthStreak: 0 })} />);
      expect(screen.queryByText(/ mo$/)).toBeNull();
    });
  });

  describe('bonus pill', () => {
    it('shows the monthly bonus in dollars while the goal is still open', () => {
      const { container } = render(
        <MonthlyStreakCard
          habit={monthly({
            monthlyBonusCents: 500,
            thisMonthCompletedWeeks: 1,
            thisMonthTargetWeeks: 3,
          })}
        />,
      );
      expect(screen.getByText('$5.00 monthly bonus')).toBeTruthy();
      expect(container.querySelector('.streak-prize-pill-unlocked')).toBeNull();
    });

    it('says when it is ready once the goal is hit', () => {
      const { container } = render(
        <MonthlyStreakCard
          habit={monthly({
            thisMonthKey: '2026-03',
            monthlyBonusCents: 575,
            thisMonthCompletedWeeks: 3,
            thisMonthTargetWeeks: 3,
          })}
        />,
      );
      expect(screen.getByText('$5.75 ready after Mar')).toBeTruthy();
      expect(screen.queryByText(/monthly bonus/)).toBeNull();
      expect(container.querySelector('.streak-prize-pill-unlocked')).toBeTruthy();
    });

    it('is absent, with no footer, when the habit has no bonus', () => {
      const { container } = render(<MonthlyStreakCard habit={monthly({ monthlyBonusCents: 0 })} />);
      expect(screen.queryByText(/bonus|ready after/)).toBeNull();
      expect(container.querySelector('.streak-card-footer')).toBeNull();
    });
  });

  describe('best streak', () => {
    it('is hidden unless asked for', () => {
      render(<MonthlyStreakCard habit={monthly({ bestMonthStreak: 5 })} />);
      expect(screen.queryByText(/Best:/)).toBeNull();
    });

    it('shows the best month streak when asked', () => {
      render(<MonthlyStreakCard habit={monthly({ bestMonthStreak: 5 })} showBestStreak />);
      expect(screen.getByText('Best: 5 mo')).toBeTruthy();
    });

    it('is hidden when asked for but there is no best streak yet', () => {
      render(<MonthlyStreakCard habit={monthly({ bestMonthStreak: 0 })} showBestStreak />);
      expect(screen.queryByText(/Best:/)).toBeNull();
    });

    it('shows with no bonus pill when the habit has no bonus', () => {
      const { container } = render(
        <MonthlyStreakCard
          habit={monthly({ monthlyBonusCents: 0, bestMonthStreak: 2 })}
          showBestStreak
        />,
      );
      expect(screen.getByText('Best: 2 mo')).toBeTruthy();
      expect(container.querySelector('.streak-prize-pill')).toBeNull();
    });
  });

  describe('chore icon', () => {
    it('draws a known chore icon and nothing for a missing or unknown one', () => {
      const known = render(<MonthlyStreakCard habit={monthly({ choreIcon: 'book' })} />);
      expect(known.container.querySelector('.streak-card-name svg')).toBeTruthy();
      known.unmount();
      const none = render(<MonthlyStreakCard habit={monthly({ choreIcon: null })} />);
      expect(none.container.querySelector('.streak-card-name svg')).toBeNull();
      none.unmount();
      const unknown = render(<MonthlyStreakCard habit={monthly({ choreIcon: 'not-an-icon' })} />);
      expect(unknown.container.querySelector('.streak-card-name svg')).toBeNull();
    });
  });
});
