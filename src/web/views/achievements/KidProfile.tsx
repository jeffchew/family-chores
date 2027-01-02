// Household kid profile and seasonal badge showcase (ADR 0046). Permanent.
//
// Why this exists: gives kids a clean, celebratory, money-free page to show off earned badges
// grouped by season (e.g. Winter 2027), equip a title from their unlocked badges, pin up to 3
// favorite medallions, and admire siblings' profiles without exposing balances, bonuses, or
// chore history (ADR 0003).
// Run by: App.tsx (lazy-loaded), opened from ProfileMenu, the kid avatar button, or Achievements.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Edit, StarFilled, Trophy } from '@carbon/icons-react';
import {
  Button,
  Checkbox,
  InlineLoading,
  InlineNotification,
  Modal,
  Select,
  SelectItem,
  Stack,
  Tile,
} from '@carbon/react';
import {
  getHouseholdProfiles,
  getKidProfile,
  updateKidProfile,
  type HouseholdProfileSummary,
  type KidProfilePayload,
  type Me,
  type ProfileBadgeItem,
} from '../../api';
import { Avatar } from '../../components/Avatar';
import { BadgeMedallion } from '../../components/BadgeArtwork';
import { formatDateWithYear, formatMonthYear } from '../../lib/format';
import type { PreviewKid } from '../../hooks/useActiveKids';

const MAX_PINNED_BADGES = 3;

interface KidProfileProps {
  me: Me;
  initialKidId: number | null;
  initialProfiles?: HouseholdProfileSummary[];
  preview?: PreviewKid | null;
  offline: boolean;
  onBack: () => void;
  onExitPreview?: () => void;
  onProfileChanged?: () => void;
}

/**
 * Renders one earned badge/challenge card with custom medallion art, title, optional subtext,
 * and date earned — omitting bonus amounts, progress bars, and chore names (ADR 0046).
 */
function ProfileBadgeCard({
  badge,
  pinned = false,
}: {
  badge: ProfileBadgeItem;
  pinned?: boolean;
}) {
  return (
    <Tile className={`profile-badge-card${pinned ? ' profile-badge-card-pinned' : ''}`}>
      <div className="profile-badge-media">
        <BadgeMedallion
          icon={badge.icon}
          title={badge.title}
          seasonLabel={badge.seasonLabel}
          endsOn={badge.endsOn}
          size="showcase"
          state="earned"
        />
      </div>
      <div className="profile-badge-body">
        <h3 className="profile-badge-title">{badge.title}</h3>
        {badge.description && <p className="profile-badge-desc">{badge.description}</p>}
        {badge.milestoneText && (
          <span className="profile-badge-milestone">{badge.milestoneText}</span>
        )}
        <span className="profile-badge-date">Earned {formatDateWithYear(badge.earnedAt)}</span>
      </div>
    </Tile>
  );
}

/** Modal allowing a kid (or parent in View as kid) to choose an equipped title and up to 3 pinned badges. */
function CustomizeProfileModal({
  earnedBadges,
  initialFeaturedKey,
  initialPinnedKeys,
  previewKidId,
  onClose,
  onSaved,
}: {
  earnedBadges: readonly ProfileBadgeItem[];
  initialFeaturedKey: string | null;
  initialPinnedKeys: readonly string[];
  previewKidId?: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const titleBadges = useMemo(
    () => earnedBadges.filter((b) => b.profileTitle !== null),
    [earnedBadges],
  );
  const [featuredKey, setFeaturedKey] = useState<string>(
    initialFeaturedKey && titleBadges.some((b) => b.key === initialFeaturedKey)
      ? initialFeaturedKey
      : '',
  );
  const [pinnedKeys, setPinnedKeys] = useState<string[]>([...initialPinnedKeys]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  function togglePinned(key: string, checked: boolean) {
    setPinnedKeys((prev) => {
      if (checked) {
        if (prev.includes(key) || prev.length >= MAX_PINNED_BADGES) return prev;
        return [...prev, key];
      }
      return prev.filter((k) => k !== key);
    });
  }

  async function save() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      await updateKidProfile({
        featuredBadgeKey: featuredKey === '' ? null : featuredKey,
        pinnedBadgeKeys: pinnedKeys,
        previewKidId,
      });
      onSaved();
    } catch {
      setError('Could not save your profile changes right now. Try again.');
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal
      open={true}
      modalHeading="Customize profile"
      primaryButtonText={saving ? 'Saving…' : 'Save'}
      secondaryButtonText="Cancel"
      primaryButtonDisabled={saving}
      onRequestClose={onClose}
      onRequestSubmit={() => void save()}
    >
      <Stack gap={5}>
        {error && (
          <InlineNotification
            kind="error"
            lowContrast
            title={error}
            onClose={() => {
              setError(null);
              return false;
            }}
          />
        )}

        {titleBadges.length > 0 && (
          <Select
            id="profile-equipped-title"
            labelText="Equipped title"
            helperText="Displayed under your name on your profile."
            value={featuredKey}
            onChange={(e) => setFeaturedKey(e.target.value)}
          >
            <SelectItem value="" text="No title" />
            {titleBadges.map((b) => (
              <SelectItem key={b.key} value={b.key} text={b.profileTitle!} />
            ))}
          </Select>
        )}

        <fieldset className="profile-pin-fieldset">
          <legend className="cds--label">
            Featured badges ({pinnedKeys.length} of {MAX_PINNED_BADGES} selected)
          </legend>
          <p className="profile-pin-helper">
            Pin up to {MAX_PINNED_BADGES} favorite badges to show at the top of your profile.
          </p>
          <div className="profile-pin-list">
            {earnedBadges.map((b) => {
              const checked = pinnedKeys.includes(b.key);
              const disabled = !checked && pinnedKeys.length >= MAX_PINNED_BADGES;
              return (
                <div key={b.key} className="profile-pin-option">
                  <Checkbox
                    id={`pin-badge-${b.key}`}
                    labelText={b.seasonLabel ? `${b.title} (${b.seasonLabel})` : b.title}
                    checked={checked}
                    disabled={disabled}
                    onChange={(_, { checked: next }) => togglePinned(b.key, next)}
                  />
                  <BadgeMedallion
                    icon={b.icon}
                    title={b.title}
                    seasonLabel={b.seasonLabel}
                    endsOn={b.endsOn}
                    size="sm"
                    state="earned"
                  />
                </div>
              );
            })}
          </div>
        </fieldset>
      </Stack>
    </Modal>
  );
}

/**
 * Full household Kid Profile page with kid switcher, hero header, pinned badges, non-money
 * milestone stats, and earned badges grouped by season.
 */
export function KidProfile({
  me,
  initialKidId,
  initialProfiles = [],
  preview,
  offline,
  onBack,
  onExitPreview,
  onProfileChanged,
}: KidProfileProps) {
  const [profiles, setProfiles] = useState<HouseholdProfileSummary[]>(initialProfiles);
  const [selectedKidId, setSelectedKidId] = useState<number | null>(
    initialKidId ?? initialProfiles[0]?.id ?? null,
  );
  const [reloadNonce, setReloadNonce] = useState(0);
  const [customizing, setCustomizing] = useState(false);

  // Load household kid summaries when online so the switcher always has fresh counts and titles.
  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    getHouseholdProfiles()
      .then((res) => {
        if (cancelled) return;
        setProfiles(res.profiles);
        setSelectedKidId((cur) => cur ?? res.profiles[0]?.id ?? null);
      })
      .catch(() => {
        // Keep whatever initial list we had; profile fetch below handles hard errors.
      });
    return () => {
      cancelled = true;
    };
  }, [offline, reloadNonce]);

  const loadKey = `${selectedKidId ?? 'none'}:${reloadNonce}`;
  const [state, setState] = useState<{
    key: string;
    data: KidProfilePayload | null;
    error: string | null;
  }>({ key: '', data: null, error: null });

  const data = state.data;
  const loading = !offline && selectedKidId !== null && state.key !== loadKey;
  const error = state.key === loadKey ? state.error : null;

  useEffect(() => {
    if (offline || selectedKidId === null) return;
    let cancelled = false;
    getKidProfile(selectedKidId)
      .then((res) => {
        if (!cancelled) setState({ key: loadKey, data: res, error: null });
      })
      .catch(() => {
        if (!cancelled) {
          setState((prev) => ({
            key: loadKey,
            data: prev.data?.kid.id === selectedKidId ? prev.data : null,
            error: 'Could not load this profile right now. Try again.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [offline, selectedKidId, loadKey]);

  const allEarnedBadges = useMemo<ProfileBadgeItem[]>(() => {
    if (!data) return [];
    const items: ProfileBadgeItem[] = [];
    for (const s of data.seasons) {
      items.push(...s.badges);
    }
    return items;
  }, [data]);

  const isOwnProfile = me.role === 'kid' && data !== null && data.kid.id === me.id;
  const canEdit =
    data !== null &&
    !offline &&
    (isOwnProfile || (me.role === 'parent' && preview?.id === data.kid.id));

  const handleSaved = useCallback(() => {
    setCustomizing(false);
    setReloadNonce((n) => n + 1);
    onProfileChanged?.();
  }, [onProfileChanged]);

  const headingText = data
    ? isOwnProfile
      ? 'My profile'
      : `${data.kid.displayName}'s profile`
    : me.role === 'kid' && selectedKidId === me.id
      ? 'My profile'
      : 'Kid profile';

  return (
    <section className="profile-page">
      {preview && (
        <div className="preview-banner" role="status">
          <span>Viewing as {preview.displayName}</span>
          {onExitPreview && (
            <Button kind="tertiary" size="sm" onClick={onExitPreview}>
              Exit
            </Button>
          )}
        </div>
      )}

      <div className="profile-top-row">
        <div className="insights-back-row">
          <Button kind="ghost" size="sm" className="back-button" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
            <span>Back</span>
          </Button>
          <h1>{headingText}</h1>
        </div>
        {canEdit && allEarnedBadges.length > 0 && (
          <Button kind="tertiary" size="sm" renderIcon={Edit} onClick={() => setCustomizing(true)}>
            Customize profile
          </Button>
        )}
      </div>

      {profiles.length > 1 && (
        <nav className="profile-switcher" aria-label="Household profiles">
          {profiles.map((p) => {
            const active = p.id === selectedKidId;
            return (
              <button
                key={p.id}
                type="button"
                className={`profile-switcher-pill${active ? ' profile-switcher-pill-active' : ''}`}
                aria-pressed={active}
                onClick={() => {
                  setCustomizing(false);
                  setSelectedKidId(p.id);
                }}
              >
                <Avatar person={p} own={p.id === me.id} profile={p.id !== me.id} size="sm" />
                <span className="profile-switcher-name">{p.displayName}</span>
                <span className="profile-switcher-count">{p.totalEarnedBadges}</span>
              </button>
            );
          })}
        </nav>
      )}

      {offline && (
        <InlineNotification
          kind="info"
          lowContrast
          hideCloseButton
          title="Profiles need a connection."
          subtitle="Reconnect to view earned badges and household profiles."
        />
      )}

      {!offline && selectedKidId === null && (
        <Tile>
          <p className="chore-empty">No active kids in this household yet.</p>
        </Tile>
      )}

      {loading && !data && <InlineLoading description="Loading profile" />}

      {error && !data && (
        <Stack gap={4}>
          <InlineNotification kind="error" lowContrast hideCloseButton title={error} />
          <div>
            <Button kind="tertiary" size="sm" onClick={() => setReloadNonce((n) => n + 1)}>
              Try again
            </Button>
          </div>
        </Stack>
      )}

      {data && !offline && (
        <Stack gap={6} className="profile-body">
          {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

          <Tile className="profile-hero-tile">
            <div className="profile-hero-inner">
              <Avatar
                person={data.kid}
                own={data.kid.id === me.id}
                profile={data.kid.id !== me.id}
                size="xl"
              />
              <div className="profile-hero-text">
                <h2 className="profile-hero-name">{data.kid.displayName}</h2>
                {data.kid.featuredTitle && (
                  <div className="profile-title-pill">
                    <Trophy size={16} aria-hidden="true" />
                    <span>{data.kid.featuredTitle}</span>
                  </div>
                )}
                <p className="profile-member-since">
                  Member since {formatMonthYear(data.kid.memberSince)}
                </p>
              </div>
            </div>
          </Tile>

          <div className="profile-stats-grid">
            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Badges earned</span>
              <strong className="insights-kpi-value">{data.stats.totalBadgesEarned}</strong>
              <span className="insights-kpi-sub">
                {data.stats.seasonsCount > 0
                  ? `Across ${data.stats.seasonsCount} ${data.stats.seasonsCount === 1 ? 'season' : 'seasons'}`
                  : 'Earned trophies'}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Chores completed</span>
              <strong className="insights-kpi-value">{data.stats.allTimeChoresCompleted}</strong>
              <span className="insights-kpi-sub">All time</span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Best daily streak</span>
              <strong className="insights-kpi-value">
                {data.stats.bestDailyStreak} {data.stats.bestDailyStreak === 1 ? 'day' : 'days'}
              </strong>
              <span className="insights-kpi-sub">
                Current: {data.stats.currentDailyStreak}{' '}
                {data.stats.currentDailyStreak === 1 ? 'day' : 'days'}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Streak goals hit</span>
              <strong className="insights-kpi-value">{data.stats.streakMilestonesHit}</strong>
              <span className="insights-kpi-sub">Weekly &amp; monthly streaks</span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Goals &amp; vaults</span>
              <strong className="insights-kpi-value">
                {data.stats.goalsCompleted + data.stats.vaultsMatured}
              </strong>
              <span className="insights-kpi-sub">
                {data.stats.goalsCompleted} {data.stats.goalsCompleted === 1 ? 'goal' : 'goals'} ·{' '}
                {data.stats.vaultsMatured} {data.stats.vaultsMatured === 1 ? 'vault' : 'vaults'}
              </span>
            </Tile>
          </div>

          {data.kid.pinnedBadges.length > 0 && (
            <div className="profile-section-block">
              <div className="profile-section-head">
                <h2 className="profile-section-title">
                  <StarFilled size={18} aria-hidden="true" />
                  <span>Featured badges</span>
                </h2>
              </div>
              <div className="profile-badge-grid">
                {data.kid.pinnedBadges.map((badge) => (
                  <ProfileBadgeCard key={`pinned-${badge.key}`} badge={badge} pinned />
                ))}
              </div>
            </div>
          )}

          {data.seasons.length === 0 ? (
            <Tile>
              <p className="chore-empty">
                {isOwnProfile
                  ? 'No badges earned yet. Finish challenges and chore milestones to fill your badge showcase!'
                  : `${data.kid.displayName} has not earned any badges yet.`}
              </p>
            </Tile>
          ) : (
            data.seasons.map((season) => (
              <div key={season.seasonKey} className="profile-section-block">
                <div className="profile-section-head">
                  <h2 className="profile-section-title">{season.seasonLabel}</h2>
                  <span className="profile-section-count">
                    {season.badges.length} {season.badges.length === 1 ? 'badge' : 'badges'}
                  </span>
                </div>
                <div className="profile-badge-grid">
                  {season.badges.map((badge) => (
                    <ProfileBadgeCard key={badge.key} badge={badge} />
                  ))}
                </div>
              </div>
            ))
          )}
        </Stack>
      )}

      {customizing && data && canEdit && (
        <CustomizeProfileModal
          earnedBadges={allEarnedBadges}
          initialFeaturedKey={data.kid.featuredBadgeKey}
          initialPinnedKeys={data.kid.pinnedBadges.map((b) => b.key)}
          previewKidId={me.role === 'parent' ? data.kid.id : undefined}
          onClose={() => setCustomizing(false)}
          onSaved={handleSaved}
        />
      )}
    </section>
  );
}
