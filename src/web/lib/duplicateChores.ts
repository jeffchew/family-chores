// Duplicate & repeat detection for the parent review queue. Permanent.
//
// Why it exists: multi-completion chores (like organizing shoes or taking out trash, which allow
// several completions per day) can be submitted twice by mistake or double-dipped across a busy
// review queue. This module turns the per-occurrence counts and timestamps from
// GET /api/admin/home into clear per-card flags and a top-of-queue summary, separating rapid
// back-to-back submits from normal repeats earlier in the day.
// Run by: the browser (imported by ParentHome.tsx) and Vitest unit tests.

import { formatChorePeriod, formatDateTime, formatTime, householdToday } from './format';

/** Minimal pending-submission shape needed for duplicate detection (satisfied by PendingSubmission). */
export interface DuplicateCheckSubmission {
  id: number;
  occurrenceId?: number;
  kidId: number;
  choreTitle: string;
  submittedAt: number;
  periodKey: string;
  dueOn: string | null;
  approvedCount?: number;
  pendingCount?: number;
  approvedTimes?: number[];
}

// Submissions for the same occurrence within 15 minutes of each other are called out as closely
// spaced, helping parents distinguish an accidental double-tap from morning vs. evening chores.
export const CLOSE_SUBMIT_SECONDS = 15 * 60;

export interface DuplicateFlag {
  /**
   * 'duplicate' when more than one pending entry is waiting for the same chore & period, or when
   * an already-approved entry was submitted within 15 minutes of this one.
   * 'repeat' when an earlier entry for the same chore & period was approved further back.
   */
  severity: 'duplicate' | 'repeat';
  /** Short Carbon Tag label, e.g. "Duplicate · 2 of 2" or "Repeat · 2 of 2". */
  tagLabel: string;
  /** Human-readable explanation with exact times so the parent can verify quickly. */
  detail: string;
  /** 1-based position among active (approved + pending) entries for this occurrence. */
  position: number;
  /** Total active (approved + pending) entries for this occurrence. */
  total: number;
}

export interface DuplicateSummaryGroup {
  occurrenceKey: string;
  choreTitle: string;
  periodLabel: string;
  pendingCount: number;
  approvedCount: number;
  /** Short phrase like "Organize shoes (2 waiting, 1 approved · Sat, Dec 12)". */
  summaryText: string;
}

export interface DuplicateAnalysis {
  flags: Map<number, DuplicateFlag>;
  groups: DuplicateSummaryGroup[];
}

// Stable grouping key for one kid's one chore occurrence. Falls back to (kid, title, periodKey)
// when reading an older offline-cached payload that predates occurrenceId.
function occurrenceGroupKey(p: DuplicateCheckSubmission): string {
  return p.occurrenceId !== undefined
    ? String(p.occurrenceId)
    : `${p.kidId}:${p.choreTitle}:${p.periodKey}`;
}

function scopePhrase(periodKey: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(periodKey)) return 'for this day';
  if (/^\d{4}-W\d{2}$/.test(periodKey)) return 'for this week';
  if (/^\d{4}-\d{2}$/.test(periodKey)) return 'for this month';
  return 'for this chore';
}

// Formats another timestamp relative to the current submission's day: clock time only when on the
// same household day, otherwise short date + time.
function formatRelativeTime(targetEpoch: number, referenceEpoch: number): string {
  const targetDay = householdToday(0, new Date(targetEpoch * 1000));
  const refDay = householdToday(0, new Date(referenceEpoch * 1000));
  return targetDay === refDay ? formatTime(targetEpoch) : formatDateTime(targetEpoch);
}

function closenessLabel(gapSeconds: number): string | null {
  if (gapSeconds > CLOSE_SUBMIT_SECONDS) return null;
  if (gapSeconds < 60) return 'same minute';
  return `${Math.round(gapSeconds / 60)} min apart`;
}

/**
 * Analyzes one kid's pending chore submissions and flags any entry that shares its chore and
 * day/period with another pending or already-approved submission.
 */
export function buildDuplicateFlags(pending: DuplicateCheckSubmission[]): DuplicateAnalysis {
  const byKey = new Map<string, DuplicateCheckSubmission[]>();
  for (const item of pending) {
    const key = occurrenceGroupKey(item);
    const list = byKey.get(key);
    if (list) list.push(item);
    else byKey.set(key, [item]);
  }

  const flags = new Map<number, DuplicateFlag>();
  const groups: DuplicateSummaryGroup[] = [];

  for (const [occurrenceKey, rawSiblings] of byKey) {
    const siblings = [...rawSiblings].sort((a, b) => a.submittedAt - b.submittedAt || a.id - b.id);
    const first = siblings[0];
    if (!first) continue;

    const approvedTimes = [...(first.approvedTimes ?? [])].sort((a, b) => a - b);
    const approvedCount = Math.max(first.approvedCount ?? 0, approvedTimes.length);
    const pendingCount = Math.max(first.pendingCount ?? 0, siblings.length);
    const total = approvedCount + pendingCount;
    if (total <= 1) continue;

    const periodLabel = formatChorePeriod(first.periodKey, first.dueOn);
    const countParts: string[] = [];
    if (pendingCount > 1 || approvedCount > 0) countParts.push(`${pendingCount} waiting`);
    if (approvedCount > 0) countParts.push(`${approvedCount} approved`);
    groups.push({
      occurrenceKey,
      choreTitle: first.choreTitle,
      periodLabel,
      pendingCount,
      approvedCount,
      summaryText: `${first.choreTitle} (${countParts.join(', ')} · ${periodLabel})`,
    });

    const timeline: Array<{ status: 'approved' | 'pending'; at: number; id: number }> = [
      ...approvedTimes.map((at, idx) => ({ status: 'approved' as const, at, id: -1 - idx })),
      ...siblings.map((s) => ({ status: 'pending' as const, at: s.submittedAt, id: s.id })),
    ].sort((a, b) => {
      if (a.at !== b.at) return a.at - b.at;
      if (a.status !== b.status) return a.status === 'approved' ? -1 : 1;
      return a.id - b.id;
    });

    const scope = scopePhrase(first.periodKey);

    for (let i = 0; i < siblings.length; i++) {
      const item = siblings[i];
      if (!item) continue;
      const timelineIdx = timeline.findIndex((t) => t.status === 'pending' && t.id === item.id);
      const position = timelineIdx >= 0 ? timelineIdx + 1 : approvedCount + i + 1;

      const otherPending = siblings.filter((s) => s.id !== item.id);
      const otherTimes = [...approvedTimes, ...otherPending.map((s) => s.submittedAt)];
      const minGap =
        otherTimes.length > 0
          ? Math.min(...otherTimes.map((t) => Math.abs(item.submittedAt - t)))
          : Number.POSITIVE_INFINITY;
      const closeText = closenessLabel(minGap);
      const isCloseInTime = closeText !== null;

      const severity: 'duplicate' | 'repeat' =
        pendingCount > 1 || isCloseInTime ? 'duplicate' : 'repeat';

      const tagLabel =
        pendingCount > 1
          ? `Duplicate · ${position} of ${total}`
          : isCloseInTime
            ? `Possible duplicate · ${position} of ${total}`
            : `Repeat · ${position} of ${total}`;

      const detailParts: string[] = [];
      if (approvedCount > 0) {
        const timesText =
          approvedTimes.length > 0
            ? ` (${approvedTimes.map((t) => formatRelativeTime(t, item.submittedAt)).join(', ')})`
            : '';
        detailParts.push(
          pendingCount > 1
            ? `Already approved ${approvedCount}×${timesText}`
            : `Already approved ${approvedCount}× ${scope}${timesText}`,
        );
      }
      if (pendingCount > 1) {
        const alsoText =
          otherPending.length > 0
            ? ` · also sent at ${otherPending
                .map((s) => formatRelativeTime(s.submittedAt, item.submittedAt))
                .join(', ')}`
            : '';
        detailParts.push(`${pendingCount} waiting ${scope}${alsoText}`);
      }
      if (closeText) {
        detailParts.push(closeText);
      }

      flags.set(item.id, {
        severity,
        tagLabel,
        detail: detailParts.join(' · '),
        position,
        total,
      });
    }
  }

  return { flags, groups };
}
