// Kid & Parent Trophy Case and Insights views for Weekly Habit Streaks, Per-Chore Achievement
// Badges, and Countdown Challenges (ADR 0036). Permanent.
//
// Exports:
// - KidAchievementsTab: Trophy Case tab inside KidInsights (also opened from Profile Menu -> My achievements).
// - ParentAchievementsTab: Habits & badges tab inside ParentInsights.
import { useCallback, useEffect, useState } from 'react';
import { CheckmarkFilled, Gift, Trophy, UserAvatar } from '@carbon/icons-react';
import {
  Button,
  InlineLoading,
  InlineNotification,
  ProgressBar,
  Stack,
  Tag,
  Tile,
} from '@carbon/react';
import {
  claimChoreBadge,
  claimCountdownChallenge,
  claimHabitMonth,
  claimHabitWeek,
  getKidAchievements,
  getParentAchievementsInsights,
  type KidAchievementsSummary,
  type KidChoreBadgeView,
  type KidMonthlyHabitView,
  type KidWeeklyHabitView,
  type ParentAchievementsInsights,
} from '../../api';
import { Avatar } from '../../components/Avatar';
import { BadgeMedallion } from '../../components/BadgeArtwork';
import { formatDate, formatDollars } from '../../lib/format';
import { playAchievementSound } from '../../lib/sounds';
import {
  badgeGoalText,
  countdownLabel,
  formatMonthKey,
  MonthlyStreakCard,
  resolveStreakTheme,
  StreakCard,
  streakStageArtSrc,
} from '../../components/habitHelpers';

/**
 * Full kid Trophy Case tab rendered inside KidInsights ("My progress" -> Achievements) and
 * opened directly from Profile Menu -> "My achievements".
 */
export function KidAchievementsTab({
  previewId,
  offline,
  onOpenProfile,
}: {
  previewId?: number;
  offline: boolean;
  onOpenProfile?: () => void;
}) {
  const [data, setData] = useState<KidAchievementsSummary | null>(null);
  const [loading, setLoading] = useState(!offline);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [claimedMsg, setClaimedMsg] = useState<string | null>(null);
  const [claimedSub, setClaimedSub] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (offline) return;
    setLoading(true);
    try {
      setData(await getKidAchievements(previewId));
      setError(null);
    } catch {
      setError('Could not load achievements right now. Try again.');
    } finally {
      setLoading(false);
    }
  }, [offline, previewId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (offline) {
    return (
      <InlineNotification
        kind="info"
        lowContrast
        hideCloseButton
        title="Achievements need a connection."
        subtitle="Reconnect to view your badges, streaks, and countdown challenges."
      />
    );
  }
  if (loading && !data) return <InlineLoading description="Loading achievements" />;
  if (error && !data) {
    return <InlineNotification kind="error" lowContrast hideCloseButton title={error} />;
  }
  if (!data) return null;

  async function runClaim(
    key: string,
    label: string,
    fn: () => Promise<{ bonusCents: number }>,
    unlockedTitle?: string | null,
  ) {
    setError(null);
    setBusyKey(key);
    try {
      const res = await fn();
      playAchievementSound();
      setClaimedMsg(
        res.bonusCents > 0
          ? `Claimed ${label} (+${formatDollars(res.bonusCents)})!`
          : `Unlocked ${label}!`,
      );
      setClaimedSub(
        unlockedTitle ? `Unlocked title: ${unlockedTitle} — equip it on your profile!` : null,
      );
      await load();
    } catch {
      setError('Could not claim right now. Try again.');
    } finally {
      setBusyKey(null);
    }
  }

  // Group per-chore badges by chore title.
  const badgesByChore = new Map<string, KidChoreBadgeView[]>();
  for (const b of data.badges) {
    const list = badgesByChore.get(b.choreTitle) ?? [];
    list.push(b);
    badgesByChore.set(b.choreTitle, list);
  }

  const monthlyHabits = data.monthlyHabits ?? [];
  const claimableHabitRows = data.habits.flatMap((h) =>
    h.claimableWeeks.map((w) => ({ habit: h, week: w })),
  );
  const claimableMonthlyRows = monthlyHabits.flatMap((mh) =>
    mh.claimableMonths.map((m) => ({ habit: mh, month: m })),
  );
  const claimableBadges = data.badges.filter((b) => b.status === 'claimable');
  const claimableChallenges = data.challenges.filter((c) => c.status === 'claimable');
  const nothingYet =
    data.habits.length === 0 &&
    monthlyHabits.length === 0 &&
    data.badges.length === 0 &&
    data.challenges.length === 0;

  return (
    <Stack gap={6} className="achievements-tab">
      {claimedMsg && (
        <InlineNotification
          kind="success"
          lowContrast
          title={claimedMsg}
          subtitle={claimedSub ?? undefined}
          onClose={() => {
            setClaimedMsg(null);
            setClaimedSub(null);
            return false;
          }}
        />
      )}
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

      {onOpenProfile && (
        <div className="achievements-profile-bar">
          <Button kind="tertiary" size="sm" renderIcon={UserAvatar} onClick={onOpenProfile}>
            View badge showcase profile
          </Button>
        </div>
      )}

      <div className="insights-kpi-grid">
        <Tile className="insights-kpi-tile">
          <span className="insights-kpi-label">Trophies earned</span>
          <strong className="insights-kpi-value">{data.totalEarnedCount}</strong>
          <span className="insights-kpi-sub">Badges &amp; challenges</span>
        </Tile>
        <Tile className="insights-kpi-tile">
          <span className="insights-kpi-label">Ready to claim</span>
          <strong className="insights-kpi-value">{data.readyToClaimCount}</strong>
          <span className="insights-kpi-sub">
            {data.readyToClaimCents > 0
              ? `${formatDollars(data.readyToClaimCents)} waiting`
              : 'All caught up'}
          </span>
        </Tile>
        <Tile className="insights-kpi-tile">
          <span className="insights-kpi-label">Bonuses earned</span>
          <strong className="insights-kpi-value">
            {formatDollars(data.totalEarnedBonusCents)}
          </strong>
          <span className="insights-kpi-sub">Streaks, badges &amp; challenges</span>
        </Tile>
      </div>

      {nothingYet && (
        <Tile>
          <p className="chore-empty">
            No weekly streaks, chore badges, or countdown challenges are set up yet.
          </p>
        </Tile>
      )}

      {(claimableHabitRows.length > 0 ||
        claimableMonthlyRows.length > 0 ||
        claimableBadges.length > 0 ||
        claimableChallenges.length > 0) && (
        <Tile className="claim-ready-tile">
          <div className="claim-ready-header">
            <div className="claim-ready-title-row">
              <Gift size={20} aria-hidden="true" />
              <h2>Ready to claim</h2>
            </div>
          </div>
          <Stack gap={3} className="claim-ready-list">
            {claimableHabitRows.map(({ habit, week }) => {
              const key = `h-${habit.templateId}-${week.weekStart}`;
              const theme = resolveStreakTheme({
                streakTheme: habit.streakTheme,
                choreTitle: habit.choreTitle,
                choreIcon: habit.choreIcon,
              });
              return (
                <div key={key} className="claim-ready-row">
                  <div className="claim-ready-info">
                    <span
                      className="badge-art-frame badge-art-sm badge-art-claimable"
                      aria-hidden="true"
                    >
                      <img
                        src={streakStageArtSrc(2, theme)}
                        alt=""
                        className="badge-art-img"
                        loading="lazy"
                        decoding="async"
                      />
                    </span>
                    <div>
                      <div className="claim-ready-name">{habit.choreTitle} weekly streak</div>
                      <div className="claim-ready-sub">
                        Week of {formatDate(week.weekStart)} · {week.completedDays}/
                        {week.targetDays} days
                      </div>
                    </div>
                  </div>
                  <Button
                    kind="primary"
                    size="sm"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runClaim(key, `${habit.choreTitle} weekly bonus`, () =>
                        claimHabitWeek({
                          templateId: habit.templateId,
                          weekStart: week.weekStart,
                          previewKidId: previewId,
                        }),
                      )
                    }
                  >
                    {busyKey === key ? 'Claiming…' : `Claim ${formatDollars(week.bonusCents)}`}
                  </Button>
                </div>
              );
            })}
            {claimableMonthlyRows.map(({ habit, month }) => {
              const key = `mh-${habit.templateId}-${month.monthKey}`;
              const theme = resolveStreakTheme({
                streakTheme: habit.streakTheme,
                choreTitle: habit.choreTitle,
                choreIcon: habit.choreIcon,
              });
              return (
                <div key={key} className="claim-ready-row">
                  <div className="claim-ready-info">
                    <span
                      className="badge-art-frame badge-art-sm badge-art-claimable"
                      aria-hidden="true"
                    >
                      <img
                        src={streakStageArtSrc(2, theme)}
                        alt=""
                        className="badge-art-img"
                        loading="lazy"
                        decoding="async"
                      />
                    </span>
                    <div>
                      <div className="claim-ready-name">{habit.choreTitle} monthly streak</div>
                      <div className="claim-ready-sub">
                        {formatMonthKey(month.monthKey, 'shortYear')} · {month.completedWeeks}/
                        {month.targetWeeks} weeks
                      </div>
                    </div>
                  </div>
                  <Button
                    kind="primary"
                    size="sm"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runClaim(key, `${habit.choreTitle} monthly bonus`, () =>
                        claimHabitMonth({
                          templateId: habit.templateId,
                          monthKey: month.monthKey,
                          previewKidId: previewId,
                        }),
                      )
                    }
                  >
                    {busyKey === key ? 'Claiming…' : `Claim ${formatDollars(month.bonusCents)}`}
                  </Button>
                </div>
              );
            })}
            {claimableBadges.map((b) => {
              const key = `b-${b.id}`;
              return (
                <div key={key} className="claim-ready-row">
                  <div className="claim-ready-info">
                    <BadgeMedallion
                      icon={b.icon}
                      title={b.title}
                      seasonLabel={b.seasonLabel}
                      endsOn={b.endsOn}
                      size="sm"
                      state="claimable"
                    />
                    <div>
                      <div className="claim-ready-name">{b.title}</div>
                      <div className="claim-ready-sub">
                        {b.choreTitle} · {badgeGoalText(b.metric, b.threshold)}
                      </div>
                    </div>
                  </div>
                  <Button
                    kind="primary"
                    size="sm"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runClaim(
                        key,
                        b.title,
                        () => claimChoreBadge(b.id, previewId),
                        b.profileTitle ?? b.title,
                      )
                    }
                  >
                    {busyKey === key
                      ? 'Claiming…'
                      : b.bonusCents > 0
                        ? `Claim ${formatDollars(b.bonusCents)}`
                        : 'Claim trophy'}
                  </Button>
                </div>
              );
            })}
            {claimableChallenges.map((ch) => {
              const key = `c-${ch.id}`;
              return (
                <div key={key} className="claim-ready-row">
                  <div className="claim-ready-info">
                    <BadgeMedallion
                      icon={ch.icon}
                      title={ch.title}
                      endsOn={ch.endsOn}
                      size="sm"
                      state="claimable"
                    />
                    <div>
                      <div className="claim-ready-name">{ch.title}</div>
                      <div className="claim-ready-sub">
                        {Math.min(ch.completedCount, ch.targetCount)}/{ch.targetCount} completed
                      </div>
                    </div>
                  </div>
                  <Button
                    kind="primary"
                    size="sm"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runClaim(
                        key,
                        ch.title,
                        () => claimCountdownChallenge(ch.id, previewId),
                        ch.profileTitle ?? null,
                      )
                    }
                  >
                    {busyKey === key
                      ? 'Claiming…'
                      : ch.bonusCents > 0
                        ? `Claim ${formatDollars(ch.bonusCents)}`
                        : 'Claim trophy'}
                  </Button>
                </div>
              );
            })}
          </Stack>
        </Tile>
      )}

      {(data.habits.length > 0 || monthlyHabits.length > 0) && (
        <div className="badge-group-block">
          <h2 className="badge-group-title">Streaks</h2>
          <div className="habits-grid">
            {data.habits.map((h: KidWeeklyHabitView) => (
              <StreakCard key={`w-${h.templateId}`} habit={h} today={data.today} showBestStreak />
            ))}
            {monthlyHabits.map((mh: KidMonthlyHabitView) => (
              <MonthlyStreakCard key={`m-${mh.templateId}`} habit={mh} showBestStreak />
            ))}
          </div>
        </div>
      )}

      {data.challenges.length > 0 && (
        <div className="badge-group-block">
          <h2 className="badge-group-title">Countdown challenges</h2>
          <Stack gap={4}>
            {data.challenges.map((ch) => (
              <Tile
                key={ch.id}
                className={`countdown-challenge-tile countdown-challenge-split ${
                  ch.status === 'claimed' ? 'badge-trophy-card-earned' : ''
                }`}
              >
                <div className="badge-showcase-media">
                  <BadgeMedallion
                    icon={ch.icon}
                    title={ch.title}
                    endsOn={ch.endsOn}
                    size="showcase"
                    state={
                      ch.status === 'claimed'
                        ? 'earned'
                        : ch.status === 'claimable'
                          ? 'claimable'
                          : 'locked'
                    }
                  />
                </div>
                <div className="badge-showcase-body">
                  <div className="countdown-header">
                    <div>
                      <h3 className="countdown-title">{ch.title}</h3>
                      {ch.description && <p className="countdown-desc">{ch.description}</p>}
                      {ch.profileTitle && (
                        <p className="badge-unlock-title">
                          <Trophy size={14} aria-hidden="true" />
                          <span>
                            {ch.status === 'claimed'
                              ? `Unlocked title: ${ch.profileTitle}`
                              : `Unlocks title: ${ch.profileTitle}`}
                          </span>
                        </p>
                      )}
                    </div>
                    <div className="countdown-tags">
                      {ch.status === 'claimed' ? (
                        <Tag type="green" size="sm" renderIcon={CheckmarkFilled}>
                          Badge earned
                        </Tag>
                      ) : (
                        <Tag type={ch.status === 'claimable' ? 'teal' : 'purple'} size="sm">
                          {countdownLabel(ch)}
                        </Tag>
                      )}
                      {ch.bonusCents > 0 && (
                        <Tag type="green" size="sm">
                          +{formatDollars(ch.bonusCents)}
                        </Tag>
                      )}
                    </div>
                  </div>
                  <ProgressBar
                    label={`${Math.min(ch.completedCount, ch.targetCount)} of ${ch.targetCount} done`}
                    helperText={`${formatDate(ch.startsOn)} – ${formatDate(ch.endsOn)}${
                      ch.choreTitles.length > 0 ? ` · ${ch.choreTitles.join(', ')}` : ''
                    }`}
                    value={Math.min(ch.completedCount, ch.targetCount)}
                    max={ch.targetCount}
                    status={ch.status === 'claimed' ? 'finished' : 'active'}
                  />
                </div>
              </Tile>
            ))}
          </Stack>
        </div>
      )}

      {[...badgesByChore.entries()].map(([choreTitle, list]) => (
        <div key={choreTitle} className="badge-group-block">
          <h2 className="badge-group-title">{choreTitle} badges</h2>
          <div className="badge-trophy-grid">
            {list.map((b) => (
              <Tile
                key={b.id}
                className={`badge-trophy-card ${
                  b.status === 'claimed' ? 'badge-trophy-card-earned' : ''
                }`}
              >
                <div className="badge-showcase-media">
                  <BadgeMedallion
                    icon={b.icon}
                    title={b.title}
                    seasonLabel={b.seasonLabel}
                    endsOn={b.endsOn}
                    size="showcase"
                    state={
                      b.status === 'claimed'
                        ? 'earned'
                        : b.status === 'claimable'
                          ? 'claimable'
                          : 'locked'
                    }
                  />
                </div>
                <div className="badge-showcase-body">
                  <div className="badge-trophy-heading">
                    <strong className="badge-trophy-name">{b.title}</strong>
                    <div className="countdown-tags">
                      {b.seasonLabel && (
                        <Tag type="purple" size="sm">
                          {b.seasonLabel}
                        </Tag>
                      )}
                      {b.status === 'claimed' ? (
                        <Tag type="green" size="sm" renderIcon={CheckmarkFilled}>
                          Earned
                        </Tag>
                      ) : b.status === 'claimable' ? (
                        <Tag type="teal" size="sm">
                          Ready!
                        </Tag>
                      ) : (
                        <Tag type="gray" size="sm">
                          {b.bonusCents > 0 ? `+${formatDollars(b.bonusCents)}` : 'Trophy'}
                        </Tag>
                      )}
                    </div>
                    <p className="badge-unlock-title">
                      <Trophy size={14} aria-hidden="true" />
                      <span>
                        {b.status === 'claimed'
                          ? `Unlocked title: ${b.profileTitle ?? b.title}`
                          : `Unlocks title: ${b.profileTitle ?? b.title}`}
                      </span>
                    </p>
                  </div>
                  <ProgressBar
                    label={badgeGoalText(b.metric, b.threshold)}
                    helperText={
                      b.status === 'claimed'
                        ? b.claimedBonusCents
                          ? `Earned ${formatDollars(b.claimedBonusCents)}`
                          : 'Trophy unlocked!'
                        : `${Math.min(b.progress, b.threshold)} / ${b.threshold}${
                            b.qualifyingTiers && b.qualifyingTiers.length > 0
                              ? ` · ${b.qualifyingTiers.join(', ')} only`
                              : ''
                          }${
                            b.endsOn
                              ? ` · Ends ${formatDate(b.endsOn)}`
                              : ` (since ${formatDate(b.startsOn)})`
                          }`
                    }
                    value={Math.min(b.progress, b.threshold)}
                    max={b.threshold}
                    status={b.status === 'claimed' ? 'finished' : 'active'}
                  />
                </div>
              </Tile>
            ))}
          </div>
        </div>
      ))}
    </Stack>
  );
}

/** Parent Insights -> Habits & badges tab showing all kids' habits, challenges, and badges. */
export function ParentAchievementsTab({ offline }: { offline: boolean }) {
  const [data, setData] = useState<ParentAchievementsInsights | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loading = !offline && data === null && error === null;

  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    getParentAchievementsInsights()
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setError(null);
        }
      })
      .catch(() => {
        if (!cancelled) setError('Could not load streaks and badges insights.');
      });
    return () => {
      cancelled = true;
    };
  }, [offline]);

  if (offline) {
    return (
      <InlineNotification
        kind="info"
        lowContrast
        hideCloseButton
        title="Streaks & badges insights need a connection."
      />
    );
  }
  if (loading && !data) return <InlineLoading description="Loading streaks and badges" />;
  if (error && !data) {
    return <InlineNotification kind="error" lowContrast hideCloseButton title={error} />;
  }
  if (!data) return null;

  return (
    <Stack gap={6} className="achievements-tab">
      <div className="insights-kpi-grid">
        <Tile className="insights-kpi-tile">
          <span className="insights-kpi-label">Weekly streaks</span>
          <strong className="insights-kpi-value">{data.totals.activeHabitsCount}</strong>
          <span className="insights-kpi-sub">Active chore goals</span>
        </Tile>
        <Tile className="insights-kpi-tile">
          <span className="insights-kpi-label">Active challenges</span>
          <strong className="insights-kpi-value">{data.totals.activeChallengesCount}</strong>
          <span className="insights-kpi-sub">Running countdowns</span>
        </Tile>
        <Tile className="insights-kpi-tile">
          <span className="insights-kpi-label">Trophies earned</span>
          <strong className="insights-kpi-value">{data.totals.totalEarnedBadges}</strong>
          <span className="insights-kpi-sub">Across {data.totals.activeBadgesCount} badges</span>
        </Tile>
        <Tile className="insights-kpi-tile">
          <span className="insights-kpi-label">Bonuses paid</span>
          <strong className="insights-kpi-value">
            {formatDollars(data.totals.totalPaidBonusCents)}
          </strong>
          <span className="insights-kpi-sub">Streaks, badges &amp; challenges</span>
        </Tile>
      </div>

      {data.kids.length === 0 ? (
        <Tile>
          <p className="chore-empty">No active kids yet.</p>
        </Tile>
      ) : (
        <Stack gap={5}>
          {data.kids.map((kid) => (
            <Tile key={kid.kidId} className="parent-kid-achievements-card">
              <div className="parent-kid-ach-header">
                <div className="parent-kid-ach-who">
                  <Avatar
                    person={{
                      id: kid.kidId,
                      displayName: kid.displayName,
                      avatarVersion: kid.avatarVersion,
                    }}
                    size="md"
                  />
                  <div>
                    <h2 className="parent-kid-ach-name">{kid.displayName}</h2>
                    <span className="insights-kpi-sub">
                      {kid.earnedBadgesCount + kid.earnedChallengesCount} trophies ·{' '}
                      {kid.claimedHabitWeeksCount} streak weeks claimed ·{' '}
                      {formatDollars(kid.totalPaidBonusCents)} paid
                    </span>
                  </div>
                </div>
                {kid.readyToClaimCount > 0 && (
                  <Tag type="green" size="sm">
                    {kid.readyToClaimCount} ready to claim ({formatDollars(kid.readyToClaimCents)})
                  </Tag>
                )}
              </div>

              {(kid.habits.length > 0 || (kid.monthlyHabits?.length ?? 0) > 0) && (
                <div className="parent-ach-subsection">
                  <h3 className="parent-ach-subhead">
                    This week ({formatDate(data.currentWeekStart)} –{' '}
                    {formatDate(data.currentWeekEnd)})
                  </h3>
                  <div className="habits-grid">
                    {kid.habits.map((h) => (
                      <StreakCard
                        key={`w-${h.templateId}`}
                        habit={h}
                        today={data.today}
                        showBestStreak
                        compact
                      />
                    ))}
                    {(kid.monthlyHabits ?? []).map((mh) => (
                      <MonthlyStreakCard
                        key={`m-${mh.templateId}`}
                        habit={mh}
                        showBestStreak
                        compact
                      />
                    ))}
                  </div>
                </div>
              )}

              {kid.challenges.length > 0 && (
                <div className="parent-ach-subsection">
                  <h3 className="parent-ach-subhead">Countdown challenges</h3>
                  <Stack gap={3}>
                    {kid.challenges.map((ch) => (
                      <ProgressBar
                        key={ch.id}
                        label={`${ch.title} (${Math.min(ch.completedCount, ch.targetCount)}/${ch.targetCount})`}
                        helperText={countdownLabel(ch)}
                        value={Math.min(ch.completedCount, ch.targetCount)}
                        max={ch.targetCount}
                        status={ch.status === 'claimed' ? 'finished' : 'active'}
                      />
                    ))}
                  </Stack>
                </div>
              )}

              {kid.badges.length > 0 && (
                <div className="parent-ach-subsection">
                  <h3 className="parent-ach-subhead">Chore badges</h3>
                  <div className="chip-row">
                    {kid.badges.map((b) => (
                      <Tag
                        key={b.id}
                        type={
                          b.status === 'claimed'
                            ? 'green'
                            : b.status === 'claimable'
                              ? 'teal'
                              : 'gray'
                        }
                        size="sm"
                      >
                        {b.title} ({Math.min(b.progress, b.threshold)}/{b.threshold})
                      </Tag>
                    ))}
                  </div>
                </div>
              )}

              {kid.habits.length === 0 &&
                (kid.monthlyHabits?.length ?? 0) === 0 &&
                kid.challenges.length === 0 &&
                kid.badges.length === 0 && (
                  <p className="chore-empty">
                    No streaks, challenges, or badges assigned yet. Set them up in Manage chores or
                    Challenges &amp; badges.
                  </p>
                )}
            </Tile>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
