// Parent management view for Countdown Challenges and Per-Chore Achievement Badges (ADR 0036).
// Permanent.
//
// Why this exists: gives parents one clean place in the side navigation to launch dated countdown
// challenges (starting with a one-click Christmas Countdown preset) and build custom multi-tier
// achievement badge ladders per chore (e.g. "Reading Champion", "Dish Defender", "Keyboard Ninja").
import { useCallback, useEffect, useRef, useState } from 'react';
import { Add, Edit, TrashCan, Trophy } from '@carbon/icons-react';
import {
  Button,
  Column,
  ContentSwitcher,
  Grid,
  IconButton,
  InlineLoading,
  InlineNotification,
  Modal,
  NumberInput,
  Select,
  SelectItem,
  SelectableTag,
  SidePanel,
  Stack,
  Switch,
  Tag,
  TextInput,
  Tile,
} from '@carbon/react';
import {
  api,
  ApiError,
  type Chore,
  type ChoreBadgeMetric,
  type ChoreBadgeRecord,
  type CountdownChallengeRecord,
} from '../../api';
import { BadgeArtPicker, BadgeMedallion } from '../../components/BadgeArtwork';
import { CHRISTMAS_CHALLENGE_BADGE_KEY, seasonalPresetBadgeKey } from '../../lib/badgeArt';
import { formatDate, formatDollars, householdToday, parseDollars } from '../../lib/format';
import { IconPicker } from '../../components/IconPicker';

interface BadgeTierDraft {
  key: string;
  title: string;
  profileTitle: string;
  threshold: number;
  bonusDollars: string;
  icon: string | null;
}

type SeasonName = 'Winter' | 'Spring' | 'Summer' | 'Fall';
type ChorePresetKey = '' | 'reading' | 'piano' | 'typing' | 'dishes' | 'trash';

const SEASONS: readonly SeasonName[] = ['Winter', 'Spring', 'Summer', 'Fall'];

const CHORE_PRESET_OPTIONS: { value: ChorePresetKey; label: string }[] = [
  { value: '', label: 'Custom (enter your own)' },
  { value: 'reading', label: 'Reading' },
  { value: 'piano', label: 'Piano' },
  { value: 'typing', label: 'Typing' },
  { value: 'dishes', label: 'Dishes' },
  { value: 'trash', label: 'Trash & recycling' },
];

const SEASONAL_TIERS: Record<
  Exclude<ChorePresetKey, ''>,
  {
    thresholds: [number, number, number, number];
    bonuses: [string, string, string, string];
    names: Record<SeasonName, [string, string, string, string]>;
  }
> = {
  reading: {
    thresholds: [7, 21, 45, 75],
    bonuses: ['1.00', '2.00', '4.00', '8.00'],
    names: {
      Winter: [
        'Snowy Page Turner',
        'Fireside Bookworm',
        'Winter Chapter Champ',
        'Frosty Library Legend',
      ],
      Spring: [
        'Budding Reader',
        'Springtime Bookworm',
        'Blossom Chapter Champ',
        'Meadow Library Legend',
      ],
      Summer: [
        'Sunny Page Turner',
        'Beachside Bookworm',
        'Campfire Chapter Champ',
        'Summer Library Legend',
      ],
      Fall: [
        'Crisp Page Turner',
        'Pumpkin Bookworm',
        'Harvest Chapter Champ',
        'Autumn Library Legend',
      ],
    },
  },
  piano: {
    thresholds: [5, 15, 30, 48],
    bonuses: ['1.00', '2.00', '4.00', '8.00'],
    names: {
      Winter: ['First Snow Notes', 'Jingle Melody Maker', 'Frosty Pianist', 'Winter Mozart'],
      Spring: ['Springtime Notes', 'Songbird Melody Maker', 'Blooming Pianist', 'Spring Virtuoso'],
      Summer: ['Sunny Notes', 'Campfire Jammer', 'Festival Pianist', 'Summer Maestro'],
      Fall: ['Crisp Autumn Notes', 'Cozy Melody Maker', 'Golden Pianist', 'Harvest Maestro'],
    },
  },
  typing: {
    thresholds: [5, 15, 30, 48],
    bonuses: ['1.00', '2.00', '4.00', '8.00'],
    names: {
      Winter: [
        'Frosty Key Rookie',
        'Blizzard Typist',
        'Ice Keyboard Ninja',
        'Winter Typing Wizard',
      ],
      Spring: [
        'Sprout Key Rookie',
        'Breezy Speed Typist',
        'Petal Keyboard Ninja',
        'Spring Typing Wizard',
      ],
      Summer: [
        'Sunny Key Rookie',
        'Lightning Typist',
        'Solar Keyboard Ninja',
        'Summer Typing Wizard',
      ],
      Fall: [
        'Acorn Key Rookie',
        'Crisp Speed Typist',
        'Maple Keyboard Ninja',
        'Autumn Typing Wizard',
      ],
    },
  },
  dishes: {
    thresholds: [7, 20, 40, 65],
    bonuses: ['1.00', '2.00', '4.00', '8.00'],
    names: {
      Winter: ['Bubble Rookie', 'Dish Defender', 'Hot Water Hero', 'Winter Suds Legend'],
      Spring: [
        'Sparkle Rookie',
        'Spring Dish Defender',
        'Fresh Rinse Hero',
        'Spring Kitchen Legend',
      ],
      Summer: ['Splash Rookie', 'Poolside Dish Defender', 'Wave Rinse Hero', 'Summer Suds Legend'],
      Fall: [
        'Cozy Bubble Rookie',
        'Feast Dish Defender',
        'Harvest Rinse Hero',
        'Autumn Kitchen Legend',
      ],
    },
  },
  trash: {
    thresholds: [10, 25, 50, 80],
    bonuses: ['1.00', '2.00', '4.00', '8.00'],
    names: {
      Winter: [
        'Snowy Bag Bandit',
        'Frostbite Hauler',
        'Blizzard Bin Captain',
        'Winter Lord of the Bins',
      ],
      Spring: [
        'Spring Bag Bandit',
        'Green Bin Ranger',
        'Eco Curb Captain',
        'Spring Lord of the Bins',
      ],
      Summer: [
        'Sunny Bag Bandit',
        'Heatwave Hauler',
        'Curbside Trash Titan',
        'Summer Lord of the Bins',
      ],
      Fall: [
        'Leaf & Bag Bandit',
        'Harvest Hauler',
        'Crisp Curb Captain',
        'Autumn Lord of the Bins',
      ],
    },
  },
};

/** Computes inclusive [startsOn, endsOn] dates for a named season and year, clamping start >= today. */
function seasonDateRange(
  season: SeasonName,
  year: number,
  today: string,
): { startsOn: string; endsOn: string } {
  let rawStart: string;
  let endsOn: string;
  if (season === 'Winter') {
    // Winter of `year` runs from late December of `year - 1` (or today if mid-December) to Mar 19.
    rawStart = `${year - 1}-12-21`;
    endsOn = `${year}-03-19`;
    if (today < rawStart && today >= `${year - 1}-12-01`) {
      rawStart = today;
    }
  } else if (season === 'Spring') {
    rawStart = `${year}-03-20`;
    endsOn = `${year}-06-20`;
  } else if (season === 'Summer') {
    rawStart = `${year}-06-21`;
    endsOn = `${year}-09-22`;
  } else {
    rawStart = `${year}-09-23`;
    endsOn = `${year}-12-20`;
  }
  const startsOn = rawStart < today ? today : rawStart;
  return { startsOn, endsOn: endsOn < startsOn ? startsOn : endsOn };
}

const METRIC_LABELS: Record<ChoreBadgeMetric, string> = {
  day_streak: 'Consecutive days',
  total_completions: 'Total times completed',
  weekly_streak: 'Weekly goals in a row',
};

function metricRequirementLabel(metric: ChoreBadgeMetric, threshold: number): string {
  if (metric === 'day_streak') {
    return `${threshold}-${threshold === 1 ? 'day' : 'day'} streak`;
  }
  if (metric === 'weekly_streak') {
    return `${threshold} ${threshold === 1 ? 'week' : 'weeks'} in a row`;
  }
  return `${threshold} ${threshold === 1 ? 'time' : 'times'} done`;
}

function localTodayYmd(): string {
  return householdToday();
}

function nextChristmasYmd(today: string): string {
  const year = Number(today.slice(0, 4));
  const thisYear = `${year}-12-25`;
  return today <= thisYear ? thisYear : `${year + 1}-12-25`;
}

function makeTierKey(): string {
  return Math.random().toString(36).slice(2, 10);
}

/** Side panel for creating or editing a reusable Countdown Challenge. */
function ChallengePanel({
  challenge,
  chores,
  onClose,
  onArchive,
  onSaved,
}: {
  challenge: CountdownChallengeRecord | null;
  chores: Chore[];
  onClose: () => void;
  onArchive: () => void;
  onSaved: () => void;
}) {
  const today = localTodayYmd();
  const nextChristmas = nextChristmasYmd(today);
  const [title, setTitle] = useState(challenge?.title ?? '');
  const [profileTitle, setProfileTitle] = useState(challenge?.profileTitle ?? '');
  const [description, setDescription] = useState(challenge?.description ?? '');
  const [seasonLabel, setSeasonLabel] = useState(challenge?.seasonLabel ?? '');
  const [startsOn, setStartsOn] = useState(challenge?.startsOn ?? today);
  const [endsOn, setEndsOn] = useState(challenge?.endsOn ?? nextChristmas);
  const [targetCount, setTargetCount] = useState(challenge?.targetCount ?? 10);
  const [bonusDollars, setBonusDollars] = useState(
    challenge ? (challenge.bonusCents / 100).toFixed(2) : '5.00',
  );
  const [icon, setIcon] = useState<string | null>(challenge?.icon ?? 'trophy');
  const [choreIds, setChoreIds] = useState<number[]>(challenge?.choreIds ?? []);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const bonusCents = parseDollars(bonusDollars);

  function applyChristmasPreset() {
    setTitle('Christmas Practice Challenge');
    setProfileTitle('Holiday Practice Champ');
    setDescription(
      'Complete your practice chores before Christmas to earn the holiday badge and bonus!',
    );
    setSeasonLabel(`Winter ${Number(nextChristmas.slice(0, 4)) + 1}`);
    setStartsOn(today);
    setEndsOn(nextChristmas);
    setTargetCount(12);
    setBonusDollars('5.00');
    setIcon(nextChristmas.startsWith('2026-') ? CHRISTMAS_CHALLENGE_BADGE_KEY : 'trophy');
    const learningIds = chores.filter((c) => c.category === 'learning').map((c) => c.id);
    if (learningIds.length > 0) setChoreIds(learningIds);
  }

  async function save() {
    if (inFlight.current) return;
    setError(null);
    if (title.trim() === '') return setError('Enter a name for the challenge.');
    if (!startsOn || !endsOn) return setError('Pick both a start date and an end date.');
    if (endsOn < startsOn) return setError('End date must be on or after the start date.');
    if (!Number.isInteger(targetCount) || targetCount < 1 || targetCount > 500) {
      return setError('Target must be a whole number from 1 to 500.');
    }
    if (bonusCents === null || bonusCents > 100000) {
      return setError('Enter the bonus as dollars, for example 5.00.');
    }
    const body = {
      title: title.trim(),
      profileTitle: profileTitle.trim(),
      description: description.trim(),
      seasonLabel: seasonLabel.trim(),
      startsOn,
      endsOn,
      targetCount,
      bonusCents,
      icon,
      choreIds,
    };
    inFlight.current = true;
    setSaving(true);
    try {
      if (challenge) await api('PUT', `/api/admin/challenges/${challenge.id}`, body);
      else await api('POST', '/api/admin/challenges', body);
      onSaved();
    } catch {
      setError('Could not save that challenge. Check the fields and try again.');
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <SidePanel
      open
      size="md"
      title={challenge ? 'Edit countdown challenge' : 'Add countdown challenge'}
      onRequestClose={onClose}
      preventCloseOnClickOutside
      includeOverlay
      actions={[
        {
          kind: 'primary',
          label: saving ? 'Saving' : 'Save',
          disabled: saving,
          onClick: () => void save(),
        },
        { kind: 'secondary', label: 'Cancel', onClick: onClose },
      ]}
    >
      <Stack gap={5}>
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

        {!challenge && (
          <div>
            <Button kind="tertiary" size="sm" onClick={applyChristmasPreset}>
              Fill Christmas Countdown preset
            </Button>
          </div>
        )}

        <TextInput
          id="challenge-title"
          labelText="Challenge name"
          placeholder="Christmas Practice Challenge"
          value={title}
          maxLength={80}
          onChange={(e) => setTitle(e.target.value)}
        />

        <TextInput
          id="challenge-profile-title"
          labelText="Profile title unlocked (optional)"
          helperText="Optional title kids can equip on their profile when earned. Leave blank for badge only."
          placeholder="e.g. Holiday Practice Champ"
          value={profileTitle}
          maxLength={60}
          onChange={(e) => setProfileTitle(e.target.value)}
        />

        <TextInput
          id="challenge-description"
          labelText="Short note (optional)"
          placeholder="Finish reading, typing, or piano before Dec 25!"
          value={description}
          maxLength={500}
          onChange={(e) => setDescription(e.target.value)}
        />

        <TextInput
          id="challenge-season-label"
          labelText="Season label (optional)"
          helperText="Leave blank to match the season from the end date automatically."
          placeholder="e.g. Winter 2027"
          value={seasonLabel}
          maxLength={40}
          onChange={(e) => setSeasonLabel(e.target.value)}
        />

        <Grid narrow>
          <Column sm={4} md={4} lg={8}>
            <TextInput
              id="challenge-start"
              labelText="Start date"
              type="date"
              value={startsOn}
              onChange={(e) => setStartsOn(e.target.value)}
            />
          </Column>
          <Column sm={4} md={4} lg={8}>
            <TextInput
              id="challenge-end"
              labelText="Countdown end date"
              type="date"
              value={endsOn}
              onChange={(e) => setEndsOn(e.target.value)}
            />
          </Column>
        </Grid>

        <NumberInput
          id="challenge-target"
          label="Approved completions needed"
          helperText="Total approved completions within the dates above."
          min={1}
          max={500}
          step={1}
          value={targetCount}
          onChange={(_, state) => setTargetCount(Number(state.value))}
        />

        <TextInput
          id="challenge-bonus"
          labelText="Completion bonus in dollars"
          helperText="Paid instantly when the kid claims the finished challenge."
          inputMode="decimal"
          value={bonusDollars}
          onChange={(e) => setBonusDollars(e.target.value)}
        />

        <BadgeArtPicker value={icon} onChange={setIcon} />

        <IconPicker value={icon} onChange={setIcon} />

        <fieldset className="chip-group">
          <legend className="cds--label">Qualifying chores (leave empty for any chore)</legend>
          <div className="chip-row">
            {chores.map((chore) => (
              <SelectableTag
                key={chore.id}
                text={chore.title}
                selected={choreIds.includes(chore.id)}
                onChange={(on: boolean) =>
                  setChoreIds((prev) =>
                    on ? [...prev, chore.id] : prev.filter((id) => id !== chore.id),
                  )
                }
              />
            ))}
          </div>
        </fieldset>

        {challenge && (
          <div>
            <Button kind="danger--tertiary" size="md" onClick={onArchive}>
              Archive
            </Button>
          </div>
        )}
      </Stack>
    </SidePanel>
  );
}

/** Side panel for creating a multi-tier badge ladder on a chore, or editing a single badge. */
function BadgePanel({
  badge,
  chores,
  onClose,
  onArchive,
  onSaved,
}: {
  badge: ChoreBadgeRecord | null;
  chores: Chore[];
  onClose: () => void;
  onArchive: () => void;
  onSaved: () => void;
}) {
  const today = localTodayYmd();
  const baseYear = Math.max(2027, Number(today.slice(0, 4)));
  const yearChoices = [baseYear, baseYear + 1, baseYear + 2, baseYear + 3];

  const [templateId, setTemplateId] = useState<number>(badge?.templateId ?? chores[0]?.id ?? 0);
  const [selectedSeason, setSelectedSeason] = useState<SeasonName>('Winter');
  const [selectedYear, setSelectedYear] = useState<number>(baseYear);
  const [chorePreset, setChorePreset] = useState<ChorePresetKey>('');
  const [seasonLabel, setSeasonLabel] = useState(badge ? badge.seasonLabel : `${baseYear} Winter`);
  const defaultWinterRange = seasonDateRange('Winter', baseYear, today);
  const [startsOn, setStartsOn] = useState(badge?.startsOn ?? defaultWinterRange.startsOn);
  const [endsOn, setEndsOn] = useState(badge ? (badge.endsOn ?? '') : defaultWinterRange.endsOn);
  const [metric, setMetric] = useState<ChoreBadgeMetric>(badge?.metric ?? 'total_completions');
  const [icon, setIcon] = useState<string | null>(badge?.icon ?? null);
  const [qualifyingTiers, setQualifyingTiers] = useState<string[]>(badge?.qualifyingTiers ?? []);
  const [tiers, setTiers] = useState<BadgeTierDraft[]>(
    badge
      ? [
          {
            key: 'edit',
            title: badge.title,
            profileTitle: badge.profileTitle ?? '',
            threshold: badge.threshold,
            bonusDollars: (badge.bonusCents / 100).toFixed(2),
            icon: badge.icon,
          },
        ]
      : [
          {
            key: makeTierKey(),
            title: '',
            profileTitle: '',
            threshold: 7,
            bonusDollars: '1.00',
            icon: null,
          },
          {
            key: makeTierKey(),
            title: '',
            profileTitle: '',
            threshold: 30,
            bonusDollars: '3.00',
            icon: null,
          },
        ],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const selectedChore = chores.find((c) => c.id === templateId);
  const availableChoreTiers = badge
    ? (badge.choreTiers ?? selectedChore?.tiers ?? null)
    : (selectedChore?.tiers ?? null);

  /** Updates season label, dates, and (when a chore set is picked) the quirky seasonal tier names. */
  function applySeasonalSelection(
    nextSeason: SeasonName,
    nextYear: number,
    nextChorePreset: ChorePresetKey,
  ) {
    setSelectedSeason(nextSeason);
    setSelectedYear(nextYear);
    setChorePreset(nextChorePreset);
    setSeasonLabel(`${nextYear} ${nextSeason}`);
    const range = seasonDateRange(nextSeason, nextYear, today);
    setStartsOn(range.startsOn);
    setEndsOn(range.endsOn);
    if (nextChorePreset) {
      const spec = SEASONAL_TIERS[nextChorePreset];
      const names = spec.names[nextSeason];
      setMetric('total_completions');
      setTiers(
        names.map((title, idx) => ({
          key: makeTierKey(),
          title,
          profileTitle: '',
          threshold: spec.thresholds[idx]!,
          bonusDollars: spec.bonuses[idx]!,
          icon: seasonalPresetBadgeKey(nextYear, nextSeason, nextChorePreset, idx),
        })),
      );
    }
  }

  function updateTier(key: string, patch: Partial<BadgeTierDraft>) {
    setTiers((prev) => prev.map((t) => (t.key === key ? { ...t, ...patch } : t)));
  }

  function addTier() {
    const last = tiers[tiers.length - 1];
    setTiers((prev) => [
      ...prev,
      {
        key: makeTierKey(),
        title: '',
        profileTitle: '',
        threshold: last ? last.threshold * 2 : 10,
        bonusDollars: '1.00',
        icon: null,
      },
    ]);
  }

  function removeTier(key: string) {
    setTiers((prev) => (prev.length > 1 ? prev.filter((t) => t.key !== key) : prev));
  }

  async function save() {
    if (inFlight.current) return;
    setError(null);
    if (!badge && (!templateId || !selectedChore)) {
      return setError('Pick a chore first.');
    }
    if (!startsOn) return setError('Pick a start date.');
    if (endsOn && endsOn < startsOn) {
      return setError('End date must be on or after the start date.');
    }
    if (
      metric === 'weekly_streak' &&
      (badge ? badge.choreWeeklyTargetDays == null : selectedChore?.weeklyTargetDays == null)
    ) {
      return setError(
        'Enable a Weekly streak goal on this chore in Manage chores before using Weekly goals in a row.',
      );
    }

    const parsedTiers: {
      title: string;
      profileTitle: string;
      threshold: number;
      bonusCents: number;
      icon: string | null;
    }[] = [];
    for (const t of tiers) {
      const cleanTitle = t.title.trim();
      if (!cleanTitle) return setError('Enter a fun badge name for every tier.');
      if (!Number.isInteger(t.threshold) || t.threshold < 1 || t.threshold > 3650) {
        return setError('Every tier threshold must be a whole number from 1 to 3,650.');
      }
      const cents = parseDollars(t.bonusDollars);
      if (cents === null || cents > 100000) {
        return setError('Enter each tier bonus as dollars, for example 1.00.');
      }
      parsedTiers.push({
        title: cleanTitle,
        profileTitle: t.profileTitle.trim(),
        threshold: t.threshold,
        bonusCents: cents,
        icon: t.icon ?? icon,
      });
    }

    const activeQualifyingTiers = availableChoreTiers
      ? availableChoreTiers.map((t) => t.label).filter((label) => qualifyingTiers.includes(label))
      : [];
    const normalizedQualifyingTiers =
      availableChoreTiers &&
      activeQualifyingTiers.length > 0 &&
      activeQualifyingTiers.length < availableChoreTiers.length
        ? activeQualifyingTiers
        : null;

    inFlight.current = true;
    setSaving(true);
    try {
      if (badge) {
        const only = parsedTiers[0]!;
        await api('PUT', `/api/admin/chore-badges/${badge.id}`, {
          title: only.title,
          profileTitle: only.profileTitle,
          seasonLabel: seasonLabel.trim(),
          startsOn,
          endsOn: endsOn || null,
          metric,
          threshold: only.threshold,
          bonusCents: only.bonusCents,
          icon,
          qualifyingTiers: normalizedQualifyingTiers,
        });
      } else {
        await api('POST', '/api/admin/chore-badges', {
          templateId,
          seasonLabel: seasonLabel.trim(),
          startsOn,
          endsOn: endsOn || null,
          metric,
          icon,
          qualifyingTiers: normalizedQualifyingTiers,
          tiers: parsedTiers,
        });
      }
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'weekly_goal_required') {
        setError('Turn on a weekly streak goal for this chore in Manage chores first.');
      } else {
        setError('Could not save badges. Check the fields and try again.');
      }
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <SidePanel
      open
      size="md"
      title={badge ? `Edit badge (${badge.choreTitle})` : 'Add chore badge ladder'}
      onRequestClose={onClose}
      preventCloseOnClickOutside
      includeOverlay
      actions={[
        {
          kind: 'primary',
          label: saving ? 'Saving' : 'Save',
          disabled: saving,
          onClick: () => void save(),
        },
        { kind: 'secondary', label: 'Cancel', onClick: onClose },
      ]}
    >
      <Stack gap={5}>
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

        {!badge && (
          <Select
            id="badge-chore-select"
            labelText="Chore"
            value={String(templateId)}
            onChange={(e) => {
              setTemplateId(Number(e.target.value));
              setQualifyingTiers([]);
            }}
          >
            {chores.map((c) => (
              <SelectItem key={c.id} value={String(c.id)} text={c.title} />
            ))}
          </Select>
        )}

        {availableChoreTiers && availableChoreTiers.length > 0 && (
          <fieldset className="chip-group">
            <legend className="cds--label">Qualifying sizes (leave empty for any size)</legend>
            <div className="chip-row">
              {availableChoreTiers.map((tier) => (
                <SelectableTag
                  key={tier.label}
                  text={tier.label}
                  selected={qualifyingTiers.includes(tier.label)}
                  onChange={(on: boolean) =>
                    setQualifyingTiers((prev) =>
                      on ? [...prev, tier.label] : prev.filter((label) => label !== tier.label),
                    )
                  }
                />
              ))}
            </div>
          </fieldset>
        )}

        {!badge && (
          <div className="habit-goal-box">
            <Stack gap={4}>
              <Grid narrow>
                <Column sm={4} md={4} lg={8}>
                  <Select
                    id="badge-season-select"
                    labelText="Season"
                    value={selectedSeason}
                    onChange={(e) =>
                      applySeasonalSelection(
                        e.target.value as SeasonName,
                        selectedYear,
                        chorePreset,
                      )
                    }
                  >
                    {SEASONS.map((s) => (
                      <SelectItem key={s} value={s} text={s} />
                    ))}
                  </Select>
                </Column>
                <Column sm={4} md={4} lg={8}>
                  <Select
                    id="badge-year-select"
                    labelText="Year"
                    value={String(selectedYear)}
                    onChange={(e) =>
                      applySeasonalSelection(selectedSeason, Number(e.target.value), chorePreset)
                    }
                  >
                    {yearChoices.map((yr) => (
                      <SelectItem key={yr} value={String(yr)} text={String(yr)} />
                    ))}
                  </Select>
                </Column>
              </Grid>
              <Select
                id="badge-chore-set-select"
                labelText="Chore preset (auto-fills seasonal names)"
                value={chorePreset}
                onChange={(e) =>
                  applySeasonalSelection(
                    selectedSeason,
                    selectedYear,
                    e.target.value as ChorePresetKey,
                  )
                }
              >
                {CHORE_PRESET_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value || 'custom'} value={opt.value} text={opt.label} />
                ))}
              </Select>
            </Stack>
          </div>
        )}

        <TextInput
          id="badge-season-label"
          labelText="Season label (optional)"
          placeholder="e.g. 2027 Winter or 2027 Spring"
          value={seasonLabel}
          maxLength={40}
          onChange={(e) => setSeasonLabel(e.target.value)}
        />

        <Grid narrow>
          <Column sm={4} md={4} lg={8}>
            <TextInput
              id="badge-start-date"
              labelText="Start date"
              helperText="Past dates count approved chores from that day; future dates stay hidden until then."
              type="date"
              value={startsOn}
              onChange={(e) => setStartsOn(e.target.value)}
            />
          </Column>
          <Column sm={4} md={4} lg={8}>
            <TextInput
              id="badge-end-date"
              labelText="End date (optional)"
              helperText="Leave blank for no end date."
              type="date"
              value={endsOn}
              onChange={(e) => setEndsOn(e.target.value)}
            />
          </Column>
        </Grid>

        <Select
          id="badge-metric-select"
          labelText="How kids earn it"
          helperText="Counts at most 1 completion per day within the badge dates."
          value={metric}
          onChange={(e) => setMetric(e.target.value as ChoreBadgeMetric)}
        >
          <SelectItem value="day_streak" text={METRIC_LABELS.day_streak} />
          <SelectItem value="total_completions" text={METRIC_LABELS.total_completions} />
          <SelectItem value="weekly_streak" text={METRIC_LABELS.weekly_streak} />
        </Select>

        {badge && <BadgeArtPicker value={icon} onChange={setIcon} />}

        <IconPicker value={icon} onChange={setIcon} />

        <Stack gap={4}>
          {tiers.map((tier, idx) => (
            <div key={tier.key} className="badge-tier-editor">
              <div className="badge-tier-editor-head">
                <div className="badge-tier-label-row">
                  <BadgeMedallion
                    icon={tier.icon ?? icon}
                    title={tier.title}
                    seasonLabel={seasonLabel}
                    size="sm"
                    state="earned"
                    fallback="none"
                  />
                  <span className="badge-tier-label">
                    {badge ? 'Badge details' : `Tier ${idx + 1}`}
                  </span>
                </div>
                {!badge && tiers.length > 1 && (
                  <IconButton
                    kind="ghost"
                    size="sm"
                    label={`Remove tier ${idx + 1}`}
                    onClick={() => removeTier(tier.key)}
                  >
                    <TrashCan />
                  </IconButton>
                )}
              </div>
              <Stack gap={3}>
                <TextInput
                  id={`tier-title-${tier.key}`}
                  labelText="Badge name"
                  placeholder="e.g. Reading Champion or Dish Defender"
                  value={tier.title}
                  maxLength={80}
                  onChange={(e) => updateTier(tier.key, { title: e.target.value })}
                />
                <TextInput
                  id={`tier-profile-title-${tier.key}`}
                  labelText="Profile title (optional)"
                  helperText="Leave blank to use the badge name on the kid's profile."
                  placeholder="e.g. Reading Legend"
                  value={tier.profileTitle}
                  maxLength={60}
                  onChange={(e) => updateTier(tier.key, { profileTitle: e.target.value })}
                />
                <Grid narrow>
                  <Column sm={4} md={4} lg={8}>
                    <NumberInput
                      id={`tier-threshold-${tier.key}`}
                      label={
                        metric === 'day_streak'
                          ? 'Days in a row'
                          : metric === 'weekly_streak'
                            ? 'Weeks in a row'
                            : 'Times done'
                      }
                      min={1}
                      max={3650}
                      step={1}
                      value={tier.threshold}
                      onChange={(_, state) =>
                        updateTier(tier.key, { threshold: Number(state.value) })
                      }
                    />
                  </Column>
                  <Column sm={4} md={4} lg={8}>
                    <TextInput
                      id={`tier-bonus-${tier.key}`}
                      labelText="Payout ($)"
                      inputMode="decimal"
                      value={tier.bonusDollars}
                      onChange={(e) => updateTier(tier.key, { bonusDollars: e.target.value })}
                    />
                  </Column>
                </Grid>
              </Stack>
            </div>
          ))}
          {!badge && tiers.length < 10 && (
            <div>
              <Button kind="tertiary" size="sm" renderIcon={Add} onClick={addTier}>
                Add another tier
              </Button>
            </div>
          )}
        </Stack>

        {badge && (
          <div>
            <Button kind="danger--tertiary" size="md" onClick={onArchive}>
              Archive
            </Button>
          </div>
        )}
      </Stack>
    </SidePanel>
  );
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
