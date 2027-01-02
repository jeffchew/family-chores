// Pure unit tests for parent review duplicate/repeat chore detection. Permanent.
//
// Why this exists: proves that duplicate submissions within the same day/period are flagged
// accurately across all combinations (multiple pending, already approved hours ago vs minutes ago,
// weekly/ad-hoc periods, and legacy cached payloads without occurrenceId).
import { describe, expect, it } from 'vitest';
import {
  buildDuplicateFlags,
  type DuplicateCheckSubmission,
} from '../../src/web/lib/duplicateChores';

// 2026-12-12 10:54 AM EST -> 15:54 UTC
const MORNING = Math.floor(Date.parse('2026-12-12T15:54:00Z') / 1000);
// 2026-12-12 4:47 PM EST -> 21:47 UTC
const AFTERNOON = Math.floor(Date.parse('2026-12-12T21:47:00Z') / 1000);

function makePending(
  overrides: Partial<DuplicateCheckSubmission> & { id: number },
): DuplicateCheckSubmission {
  return {
    occurrenceId: 100,
    kidId: 2,
    choreTitle: 'Organize shoes',
    submittedAt: AFTERNOON,
    periodKey: '2026-12-12',
    dueOn: '2026-12-12',
    approvedCount: 0,
    pendingCount: 1,
    approvedTimes: [],
    ...overrides,
  };
}

describe('buildDuplicateFlags', () => {
  it('leaves single unique submissions unflagged', () => {
    const { flags, groups } = buildDuplicateFlags([
      makePending({ id: 1, occurrenceId: 10, choreTitle: 'Organize shoes' }),
      makePending({ id: 2, occurrenceId: 11, choreTitle: 'Make rice' }),
    ]);
    expect(flags.size).toBe(0);
    expect(groups).toEqual([]);
  });

  it('flags back-to-back pending duplicates for the same day as strong duplicates', () => {
    const { flags, groups } = buildDuplicateFlags([
      makePending({ id: 1, submittedAt: AFTERNOON, pendingCount: 2 }),
      makePending({ id: 2, submittedAt: AFTERNOON + 15, pendingCount: 2 }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      choreTitle: 'Organize shoes',
      pendingCount: 2,
      approvedCount: 0,
    });
    expect(groups[0]?.summaryText).toContain('Organize shoes (2 waiting');

    const first = flags.get(1);
    const second = flags.get(2);
    expect(first).toMatchObject({
      severity: 'duplicate',
      tagLabel: 'Duplicate · 1 of 2',
      position: 1,
      total: 2,
    });
    expect(first?.detail).toContain('2 waiting for this day');
    expect(first?.detail).toContain('same minute');

    expect(second).toMatchObject({
      severity: 'duplicate',
      tagLabel: 'Duplicate · 2 of 2',
      position: 2,
      total: 2,
    });
  });

  it('flags a later-in-the-day repeat after an earlier approval with milder repeat severity', () => {
    const { flags, groups } = buildDuplicateFlags([
      makePending({
        id: 2,
        submittedAt: AFTERNOON,
        approvedCount: 1,
        pendingCount: 1,
        approvedTimes: [MORNING],
      }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.summaryText).toContain('1 waiting, 1 approved');

    const flag = flags.get(2);
    expect(flag).toMatchObject({
      severity: 'repeat',
      tagLabel: 'Repeat · 2 of 2',
      position: 2,
      total: 2,
    });
    expect(flag?.detail).toContain('Already approved 1× for this day');
    expect(flag?.detail).toContain('10:54 AM');
    expect(flag?.detail).not.toContain('min apart');
  });

  it('upgrades to duplicate severity when an already-approved entry was within 15 minutes', () => {
    const { flags } = buildDuplicateFlags([
      makePending({
        id: 2,
        submittedAt: AFTERNOON + 120,
        approvedCount: 1,
        pendingCount: 1,
        approvedTimes: [AFTERNOON],
      }),
    ]);
    const flag = flags.get(2);
    expect(flag).toMatchObject({
      severity: 'duplicate',
      tagLabel: 'Possible duplicate · 2 of 2',
    });
    expect(flag?.detail).toContain('Already approved 1× for this day');
    expect(flag?.detail).toContain('2 min apart');
  });

  it('combines already-approved and multiple pending counts accurately', () => {
    const { flags, groups } = buildDuplicateFlags([
      makePending({
        id: 2,
        submittedAt: AFTERNOON,
        approvedCount: 1,
        pendingCount: 2,
        approvedTimes: [MORNING],
      }),
      makePending({
        id: 3,
        submittedAt: AFTERNOON + 30,
        approvedCount: 1,
        pendingCount: 2,
        approvedTimes: [MORNING],
      }),
    ]);
    expect(groups[0]?.summaryText).toContain('2 waiting, 1 approved');
    expect(flags.get(2)).toMatchObject({
      severity: 'duplicate',
      tagLabel: 'Duplicate · 2 of 3',
      position: 2,
      total: 3,
    });
    expect(flags.get(3)).toMatchObject({
      severity: 'duplicate',
      tagLabel: 'Duplicate · 3 of 3',
      position: 3,
      total: 3,
    });
    expect(flags.get(2)?.detail).toContain('Already approved 1×');
    expect(flags.get(2)?.detail).toContain('2 waiting for this day');
  });

  it('uses period-appropriate wording for weekly chores and falls back cleanly without occurrenceId', () => {
    const { flags } = buildDuplicateFlags([
      makePending({
        id: 10,
        occurrenceId: undefined,
        choreTitle: 'Clean bathroom sink',
        periodKey: '2026-W50',
        dueOn: '2026-12-13',
        submittedAt: MORNING,
        pendingCount: undefined,
      }),
      makePending({
        id: 11,
        occurrenceId: undefined,
        choreTitle: 'Clean bathroom sink',
        periodKey: '2026-W50',
        dueOn: '2026-12-13',
        submittedAt: AFTERNOON,
        pendingCount: undefined,
      }),
    ]);
    expect(flags.get(10)?.tagLabel).toBe('Duplicate · 1 of 2');
    expect(flags.get(10)?.detail).toContain('2 waiting for this week');
    expect(flags.get(11)?.tagLabel).toBe('Duplicate · 2 of 2');
  });
});
