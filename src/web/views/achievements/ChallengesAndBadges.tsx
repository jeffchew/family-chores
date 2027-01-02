// Parent management view for Countdown Challenges and Per-Chore Achievement Badges (ADR 0036).
// Permanent.
//
// Why this exists: gives parents one clean place in the side navigation to launch dated countdown
// challenges (starting with a one-click Christmas Countdown preset) and build custom multi-tier
// achievement badge ladders per chore (e.g. "Reading Champion", "Dish Defender", "Keyboard Ninja").
import { useCallback, useEffect, useState } from 'react';
import { Edit, Trophy } from '@carbon/icons-react';
import {
  Button,
  ContentSwitcher,
  IconButton,
  InlineLoading,
  InlineNotification,
  Modal,
  Stack,
  Switch,
  Tag,
  Tile,
} from '@carbon/react';
import {
  api,
  type Chore,
  type ChoreBadgeMetric,
  type ChoreBadgeRecord,
  type CountdownChallengeRecord,
} from '../../api';
import { BadgeMedallion } from '../../components/BadgeArtwork';
import { formatDate, formatDollars, householdToday } from '../../lib/format';
import { BadgePanel, METRIC_LABELS } from './BadgePanel';
import { ChallengePanel } from './ChallengePanel';

function localTodayYmd(): string {
  return householdToday();
}
function metricRequirementLabel(metric: ChoreBadgeMetric, threshold: number): string {
  if (metric === 'day_streak') {
    return `${threshold}-${threshold === 1 ? 'day' : 'day'} streak`;
  }
  if (metric === 'weekly_streak') {
    return `${threshold} ${threshold === 1 ? 'week' : 'weeks'} in a row`;
  }
  return `${threshold} ${threshold === 1 ? 'time' : 'times'} done`;
}

/** Parent page for creating and managing Countdown Challenges and Per-Chore Achievement Badges. */
export function ChallengesAndBadges() {
  const [pane, setPane] = useState<'challenges' | 'badges'>('challenges');
  const [chores, setChores] = useState<Chore[]>([]);
  const [challenges, setChallenges] = useState<CountdownChallengeRecord[] | null>(null);
  const [badges, setBadges] = useState<ChoreBadgeRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [challengePanel, setChallengePanel] = useState<null | 'new' | CountdownChallengeRecord>(
    null,
  );
  const [badgePanel, setBadgePanel] = useState<null | 'new' | ChoreBadgeRecord>(null);
  const [archivingChallenge, setArchivingChallenge] = useState<CountdownChallengeRecord | null>(
    null,
  );
  const [archivingBadge, setArchivingBadge] = useState<ChoreBadgeRecord | null>(null);

  const load = useCallback(async () => {
    try {
      const [cRes, chRes, bRes] = await Promise.all([
        api<{ chores: Chore[] }>('GET', '/api/admin/chores'),
        api<{ challenges: CountdownChallengeRecord[] }>('GET', '/api/admin/challenges'),
        api<{ badges: ChoreBadgeRecord[] }>('GET', '/api/admin/chore-badges'),
      ]);
      setChores(
        cRes.chores.sort((a, b) =>
          a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }),
        ),
      );
      setChallenges(chRes.challenges);
      setBadges(bRes.badges);
      setError(null);
    } catch {
      setError('Could not load challenges and badges. Try again.');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function confirmArchiveChallenge() {
    if (!archivingChallenge) return;
    try {
      await api('POST', `/api/admin/challenges/${archivingChallenge.id}/archive`);
      setArchivingChallenge(null);
      await load();
    } catch {
      setArchivingChallenge(null);
      setError('Could not archive that challenge.');
    }
  }

  async function confirmArchiveBadge() {
    if (!archivingBadge) return;
    try {
      await api('POST', `/api/admin/chore-badges/${archivingBadge.id}/archive`);
      setArchivingBadge(null);
      await load();
    } catch {
      setArchivingBadge(null);
      setError('Could not archive that badge.');
    }
  }

  // Group badges by chore title so each chore's increment ladder reads cleanly.
  const badgesByChore = new Map<string, ChoreBadgeRecord[]>();
  for (const b of badges ?? []) {
    const list = badgesByChore.get(b.choreTitle) ?? [];
    list.push(b);
    badgesByChore.set(b.choreTitle, list);
  }

  return (
    <section>
      <div className="section-header">
        <h1>Challenges &amp; badges</h1>
        {pane === 'challenges' ? (
          <Button kind="primary" size="md" onClick={() => setChallengePanel('new')}>
            Add challenge
          </Button>
        ) : (
          <Button
            kind="primary"
            size="md"
            disabled={chores.length === 0}
            onClick={() => setBadgePanel('new')}
          >
            Add chore badge
          </Button>
        )}
      </div>

      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

      <div className="sub-switcher-row">
        <ContentSwitcher
          size="md"
          selectedIndex={pane === 'challenges' ? 0 : 1}
          onChange={({ name }) => setPane(name === 'badges' ? 'badges' : 'challenges')}
        >
          <Switch name="challenges" text="Challenges" />
          <Switch name="badges" text="Chore badges" />
        </ContentSwitcher>
      </div>

      {challenges === null || badges === null ? (
        <InlineLoading description="Loading" />
      ) : pane === 'challenges' ? (
        challenges.length === 0 ? (
          <div className="empty-callout">
            <Trophy size={24} aria-hidden="true" />
            <p className="chore-empty">
              No countdown challenges yet. Create one (like a Christmas Practice Challenge) to give
              the kids a live countdown and goal on Home.
            </p>
          </div>
        ) : (
          <div className="badge-trophy-grid">
            {challenges.map((ch) => (
              <Tile key={ch.id} className="badge-admin-card badge-admin-card-stacked">
                <div className="badge-showcase-media">
                  <BadgeMedallion
                    icon={ch.icon}
                    title={ch.title}
                    endsOn={ch.endsOn}
                    size="showcase"
                    state="earned"
                    fallback="trophy"
                  />
                </div>
                <div className="badge-showcase-body">
                  <div className="badge-admin-header">
                    <div className="badge-trophy-heading">
                      <h3 className="badge-trophy-name">{ch.title}</h3>
                      <span className="chore-meta">
                        {formatDate(ch.startsOn)} – {formatDate(ch.endsOn)}
                      </span>
                    </div>
                    <IconButton
                      kind="ghost"
                      size="sm"
                      label={`Edit ${ch.title}`}
                      align="left"
                      onClick={() => setChallengePanel(ch)}
                    >
                      <Edit />
                    </IconButton>
                  </div>
                  {ch.description && <p className="card-desc">{ch.description}</p>}
                  <div className="card-meta">
                    <Tag type="teal" size="sm">
                      Goal: {ch.targetCount}
                    </Tag>
                    <Tag type="green" size="sm">
                      +{formatDollars(ch.bonusCents)}
                    </Tag>
                    <span className="chore-meta">
                      {ch.choreTitles.length > 0 ? ch.choreTitles.join(', ') : 'Any approved chore'}
                    </span>
                  </div>
                </div>
              </Tile>
            ))}
          </div>
        )
      ) : badges.length === 0 ? (
        <div className="empty-callout">
          <Trophy size={24} aria-hidden="true" />
          <p className="chore-empty">
            No chore badges yet. Add custom milestones like &ldquo;Reading Champion&rdquo; or
            &ldquo;Dish Defender&rdquo; with cash payouts.
          </p>
        </div>
      ) : (
        <Stack gap={6}>
          {[...badgesByChore.entries()].map(([choreTitle, list]) => (
            <div key={choreTitle} className="badge-group-block">
              <h2 className="badge-group-title">{choreTitle}</h2>
              <div className="badge-trophy-grid">
                {list.map((b) => (
                  <Tile key={b.id} className="badge-admin-card">
                    <div className="badge-showcase-media">
                      <BadgeMedallion
                        icon={b.icon}
                        title={b.title}
                        seasonLabel={b.seasonLabel}
                        endsOn={b.endsOn}
                        size="showcase"
                        state="earned"
                        fallback="trophy"
                      />
                    </div>
                    <div className="badge-showcase-body">
                      <div className="badge-admin-header">
                        <div className="badge-trophy-heading">
                          <h3 className="badge-trophy-name">{b.title}</h3>
                          <span className="chore-meta">
                            {metricRequirementLabel(b.metric, b.threshold)}
                          </span>
                        </div>
                        <IconButton
                          kind="ghost"
                          size="sm"
                          label={`Edit ${b.title}`}
                          align="left"
                          onClick={() => setBadgePanel(b)}
                        >
                          <Edit />
                        </IconButton>
                      </div>
                      <div className="card-meta">
                        <Tag type="green" size="sm">
                          {b.bonusCents > 0 ? `+${formatDollars(b.bonusCents)}` : 'Trophy'}
                        </Tag>
                        {b.seasonLabel && (
                          <Tag type="purple" size="sm">
                            {b.seasonLabel}
                          </Tag>
                        )}
                        {b.startsOn > localTodayYmd() && (
                          <Tag type="blue" size="sm">
                            Queued · starts {formatDate(b.startsOn)}
                          </Tag>
                        )}
                        {b.endsOn && b.endsOn < localTodayYmd() && (
                          <Tag type="gray" size="sm">
                            Ended {formatDate(b.endsOn)}
                          </Tag>
                        )}
                        <Tag type="gray" size="sm">
                          {METRIC_LABELS[b.metric]}
                        </Tag>
                        {b.qualifyingTiers && b.qualifyingTiers.length > 0 && (
                          <Tag type="cyan" size="sm">
                            {b.qualifyingTiers.join(', ')} only
                          </Tag>
                        )}
                        <span className="chore-meta">
                          {b.endsOn
                            ? `${formatDate(b.startsOn)} – ${formatDate(b.endsOn)}`
                            : `Counts from ${formatDate(b.startsOn)}`}
                        </span>
                      </div>
                    </div>
                  </Tile>
                ))}
              </div>
            </div>
          ))}
        </Stack>
      )}

      {challengePanel !== null && (
        <ChallengePanel
          key={challengePanel === 'new' ? 'new-ch' : challengePanel.id}
          challenge={challengePanel === 'new' ? null : challengePanel}
          chores={chores}
          onClose={() => setChallengePanel(null)}
          onArchive={() => {
            if (challengePanel !== 'new') setArchivingChallenge(challengePanel);
            setChallengePanel(null);
          }}
          onSaved={() => {
            setChallengePanel(null);
            void load();
          }}
        />
      )}

      {badgePanel !== null && (
        <BadgePanel
          key={badgePanel === 'new' ? 'new-b' : badgePanel.id}
          badge={badgePanel === 'new' ? null : badgePanel}
          chores={chores}
          onClose={() => setBadgePanel(null)}
          onArchive={() => {
            if (badgePanel !== 'new') setArchivingBadge(badgePanel);
            setBadgePanel(null);
          }}
          onSaved={() => {
            setBadgePanel(null);
            void load();
          }}
        />
      )}

      <Modal
        open={archivingChallenge !== null}
        danger
        size="sm"
        modalHeading={archivingChallenge ? `Archive "${archivingChallenge.title}"?` : ''}
        primaryButtonText="Archive"
        secondaryButtonText="Cancel"
        onRequestClose={() => setArchivingChallenge(null)}
        onRequestSubmit={() => void confirmArchiveChallenge()}
      >
        <p>
          Kids will stop seeing this countdown challenge. Anyone who already earned it keeps their
          trophy.
        </p>
      </Modal>

      <Modal
        open={archivingBadge !== null}
        danger
        size="sm"
        modalHeading={archivingBadge ? `Archive "${archivingBadge.title}"?` : ''}
        primaryButtonText="Archive"
        secondaryButtonText="Cancel"
        onRequestClose={() => setArchivingBadge(null)}
        onRequestSubmit={() => void confirmArchiveBadge()}
      >
        <p>
          Kids will stop seeing this badge as in progress. Anyone who already claimed it keeps their
          trophy.
        </p>
      </Modal>
    </section>
  );
}
