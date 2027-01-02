// Kid Home engagement banner (ADR 0036). Permanent.
//
// Extracted from AchievementsSection.tsx so Kid Home stays lightweight in the entry boot bundle
// while the full Trophy Case and Parent Achievements views remain lazy-loaded inside Insights.
import { useCallback, useEffect, useState } from 'react';
import { Fire, Gift, Trophy } from '@carbon/icons-react';
import { Button, InlineNotification, ProgressBar, Stack, Tag, Tile } from '@carbon/react';
import {
  claimChoreBadge,
  claimCountdownChallenge,
  claimHabitMonth,
  claimHabitWeek,
  getKidAchievements,
  type KidAchievementsSummary,
  type StreakTheme,
} from '../../api';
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

interface ClaimItem {
  key: string;
  kind: 'habit' | 'badge' | 'challenge';
  title: string;
  subtitle: string;
  bonusCents: number;
  icon: string | null;
  streakTheme?: StreakTheme;
  seasonLabel?: string | null;
  endsOn?: string | null;
  onClaim: () => Promise<void>;
}

/**
 * Kid Home engagement banner: Ready-to-Claim payouts, active Countdown Challenges, and This
 * Week's Habit Streak cards. Renders nothing when offline or when none are configured yet.
 */
export function KidHomeHabitsBanner({
  previewId,
  refresh,
  onClaimed,
  onOpenAchievements,
}: {
  previewId?: number;
  refresh: number;
  onClaimed: () => void;
  onOpenAchievements?: () => void;
}) {
  const [data, setData] = useState<KidAchievementsSummary | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [claimedMsg, setClaimedMsg] = useState<string | null>(null);
  const [claimedSub, setClaimedSub] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await getKidAchievements(previewId));
    } catch {
      // Offline or transient error: Home stays usable without this banner.
    }
  }, [previewId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, refresh]);

  if (!data) return null;

  const activeChallenges = data.challenges.filter(
    (c) => c.status === 'active' || c.status === 'upcoming' || c.status === 'claimable',
  );
  const monthlyHabits = data.monthlyHabits ?? [];
  const hasStreaks = data.habits.length > 0 || monthlyHabits.length > 0;
  const hasContent =
    data.readyToClaimCount > 0 ||
    activeChallenges.length > 0 ||
    hasStreaks ||
    data.badges.length > 0;

  if (!hasContent) return null;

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
      onClaimed();
    } catch {
      setError('Could not claim right now. Check your connection and try again.');
    } finally {
      setBusyKey(null);
    }
  }

  const claimItems: ClaimItem[] = [];
  for (const h of data.habits) {
    const theme = resolveStreakTheme({
      streakTheme: h.streakTheme,
      choreTitle: h.choreTitle,
      choreIcon: h.choreIcon,
    });
    for (const w of h.claimableWeeks) {
      const key = `habit-${h.templateId}-${w.weekStart}`;
      claimItems.push({
        key,
        kind: 'habit',
        title: `${h.choreTitle} weekly streak!`,
        subtitle: `Week of ${formatDate(w.weekStart)} · ${w.completedDays}/${w.targetDays} days`,
        bonusCents: w.bonusCents,
        icon: h.choreIcon,
        streakTheme: theme,
        onClaim: () =>
          runClaim(key, `${h.choreTitle} weekly bonus`, () =>
            claimHabitWeek({
              templateId: h.templateId,
              weekStart: w.weekStart,
              previewKidId: previewId,
            }),
          ),
      });
    }
  }
  for (const mh of monthlyHabits) {
    const theme = resolveStreakTheme({
      streakTheme: mh.streakTheme,
      choreTitle: mh.choreTitle,
      choreIcon: mh.choreIcon,
    });
    for (const m of mh.claimableMonths) {
      const key = `habit-month-${mh.templateId}-${m.monthKey}`;
      claimItems.push({
        key,
        kind: 'habit',
        title: `${mh.choreTitle} monthly streak!`,
        subtitle: `${formatMonthKey(m.monthKey, 'shortYear')} · ${m.completedWeeks}/${m.targetWeeks} weeks`,
        bonusCents: m.bonusCents,
        icon: mh.choreIcon,
        streakTheme: theme,
        onClaim: () =>
          runClaim(key, `${mh.choreTitle} monthly bonus`, () =>
            claimHabitMonth({
              templateId: mh.templateId,
              monthKey: m.monthKey,
              previewKidId: previewId,
            }),
          ),
      });
    }
  }
  for (const b of data.badges) {
    if (b.status === 'claimable') {
      const key = `badge-${b.id}`;
      claimItems.push({
        key,
        kind: 'badge',
        title: b.title,
        subtitle: `${b.choreTitle} · ${badgeGoalText(b.metric, b.threshold)}`,
        bonusCents: b.bonusCents,
        icon: b.icon,
        seasonLabel: b.seasonLabel,
        endsOn: b.endsOn,
        onClaim: () =>
          runClaim(key, b.title, () => claimChoreBadge(b.id, previewId), b.profileTitle ?? b.title),
      });
    }
  }
  for (const ch of data.challenges) {
    if (ch.status === 'claimable') {
      const key = `challenge-${ch.id}`;
      claimItems.push({
        key,
        kind: 'challenge',
        title: ch.title,
        subtitle: `${Math.min(ch.completedCount, ch.targetCount)}/${ch.targetCount} completed`,
        bonusCents: ch.bonusCents,
        icon: ch.icon,
        endsOn: ch.endsOn,
        onClaim: () =>
          runClaim(
            key,
            ch.title,
            () => claimCountdownChallenge(ch.id, previewId),
            ch.profileTitle ?? null,
          ),
      });
    }
  }

  return (
    <div className="home-engagement-stack">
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

      {claimItems.length > 0 && (
        <Tile className="claim-ready-tile">
          <div className="claim-ready-header">
            <div className="claim-ready-title-row">
              <Gift size={20} aria-hidden="true" />
              <h2>Ready to claim!</h2>
            </div>
            {data.readyToClaimCents > 0 && (
              <Tag type="green" size="sm">
                +{formatDollars(data.readyToClaimCents)}
              </Tag>
            )}
          </div>
          <Stack gap={3} className="claim-ready-list">
            {claimItems.map((item) => (
              <div key={item.key} className="claim-ready-row">
                <div className="claim-ready-info">
                  {item.kind === 'habit' ? (
                    <span
                      className="badge-art-frame badge-art-sm badge-art-claimable"
                      aria-hidden="true"
                    >
                      <img
                        src={streakStageArtSrc(2, item.streakTheme ?? 'flame')}
                        alt=""
                        className="badge-art-img"
                        loading="lazy"
                        decoding="async"
                      />
                    </span>
                  ) : (
                    <BadgeMedallion
                      icon={item.icon}
                      title={item.title}
                      seasonLabel={item.seasonLabel}
                      endsOn={item.endsOn}
                      size="sm"
                      state="claimable"
                    />
                  )}
                  <div>
                    <div className="claim-ready-name">{item.title}</div>
                    <div className="claim-ready-sub">{item.subtitle}</div>
                  </div>
                </div>
                <Button
                  kind="primary"
                  size="sm"
                  disabled={busyKey !== null}
                  onClick={() => void item.onClaim()}
                >
                  {busyKey === item.key
                    ? 'Claiming…'
                    : item.bonusCents > 0
                      ? `Claim ${formatDollars(item.bonusCents)}`
                      : 'Claim trophy'}
                </Button>
              </div>
            ))}
          </Stack>
        </Tile>
      )}

      {activeChallenges
        .filter((ch) => ch.status !== 'claimable')
        .map((ch) => (
          <Tile key={ch.id} className="countdown-challenge-tile countdown-challenge-split">
            <div className="badge-showcase-media">
              <BadgeMedallion
                icon={ch.icon}
                title={ch.title}
                endsOn={ch.endsOn}
                size="showcase"
                state="locked"
                fallback="calendar"
              />
            </div>
            <div className="badge-showcase-body">
              <div className="countdown-header">
                <div>
                  <h2 className="countdown-title">{ch.title}</h2>
                  {ch.description && <p className="countdown-desc">{ch.description}</p>}
                  {ch.profileTitle && (
                    <p className="badge-unlock-title">
                      <Trophy size={14} aria-hidden="true" />
                      <span>Unlocks title: {ch.profileTitle}</span>
                    </p>
                  )}
                </div>
                <div className="countdown-tags">
                  <Tag type={ch.daysLeft <= 2 ? 'red' : 'purple'} size="sm">
                    {countdownLabel(ch)}
                  </Tag>
                  {ch.bonusCents > 0 && (
                    <Tag type="green" size="sm">
                      +{formatDollars(ch.bonusCents)}
                    </Tag>
                  )}
                </div>
              </div>
              <ProgressBar
                label={`${Math.min(ch.completedCount, ch.targetCount)} of ${ch.targetCount} done`}
                helperText={
                  ch.choreTitles.length > 0
                    ? `Counts: ${ch.choreTitles.join(', ')} · Ends ${formatDate(ch.endsOn)}`
                    : `Any approved chore · Ends ${formatDate(ch.endsOn)}`
                }
                value={Math.min(ch.completedCount, ch.targetCount)}
                max={ch.targetCount}
              />
            </div>
          </Tile>
        ))}

      {hasStreaks && (
        <div className="habits-strip-block">
          <div className="habits-strip-head">
            <h2 className="habits-strip-title">
              <Fire size={18} aria-hidden="true" />
              <span>This week&rsquo;s streaks</span>
            </h2>
            {onOpenAchievements && (
              <Button kind="ghost" size="sm" onClick={onOpenAchievements}>
                My achievements
                {data.totalEarnedCount > 0 ? ` (${data.totalEarnedCount})` : ''}
              </Button>
            )}
          </div>
          <div className="habits-grid">
            {data.habits.map((h) => (
              <StreakCard key={`w-${h.templateId}`} habit={h} today={data.today} />
            ))}
            {monthlyHabits.map((mh) => (
              <MonthlyStreakCard key={`m-${mh.templateId}`} habit={mh} />
            ))}
          </div>
        </div>
      )}

      {!hasStreaks && data.badges.length > 0 && onOpenAchievements && (
        <div className="habits-strip-head">
          <Button kind="tertiary" size="sm" renderIcon={Trophy} onClick={onOpenAchievements}>
            View my achievements
            {data.totalEarnedCount > 0 ? ` (${data.totalEarnedCount} earned)` : ''}
          </Button>
        </div>
      )}
    </div>
  );
}
