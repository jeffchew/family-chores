// Side panel for creating a multi-tier achievement badge ladder or editing a badge (ADR 0036).
// Permanent.
import { useRef, useState } from 'react';
import { Add, TrashCan } from '@carbon/icons-react';
import {
  Button,
  Column,
  Grid,
  IconButton,
  InlineNotification,
  NumberInput,
  Select,
  SelectItem,
  SelectableTag,
  SidePanel,
  Stack,
  TextInput,
} from '@carbon/react';
import { api, ApiError, type Chore, type ChoreBadgeMetric, type ChoreBadgeRecord } from '../../api';
import { BadgeArtPicker, BadgeMedallion } from '../../components/BadgeArtwork';
import { seasonalPresetBadgeKey } from '../../lib/badgeArt';
import { householdToday, parseDollars } from '../../lib/format';
import { IconPicker } from '../../components/IconPicker';

export const METRIC_LABELS: Record<ChoreBadgeMetric, string> = {
  day_streak: 'Consecutive days',
  total_completions: 'Total times completed',
  weekly_streak: 'Weekly goals in a row',
};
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

function localTodayYmd(): string {
  return householdToday();
}

function makeTierKey(): string {
  return Math.random().toString(36).slice(2, 10);
}

/** Side panel for creating a multi-tier badge ladder on a chore, or editing a single badge. */
export function BadgePanel({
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
