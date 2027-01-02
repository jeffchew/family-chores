// Add or edit chore side panel, parents only. Permanent.
// Why it exists: the owner found "make a template, then assign it" too complicated. One panel with
// one form makes and edits a whole chore: name, repeat, times per period, value and kids
// (ADR 0008). It slides in from the side so the chore list stays in view behind it.
// Run by: Chores.tsx, which remounts it (new `key`) for each chore so its fields start fresh.
// The Worker validates everything again (adminChores.ts), so this form only guides the parent and
// turns the Worker's error codes into plain messages.

import { useRef, useState, type KeyboardEvent } from 'react';
import {
  Button,
  Checkbox,
  IconButton,
  InlineNotification,
  NumberInput,
  SelectableTag,
  SidePanel,
  Stack,
  TextInput,
} from '@carbon/react';
import { Add, TrashCan } from '@carbon/icons-react';
import {
  api,
  ApiError,
  type Cadence,
  type Chore,
  type ChoreTier,
  type MonthlyTargetWeeks,
  type Person,
  type StreakTheme,
} from '../../api';
import { CHORE_CATEGORY_LIST, type ChoreCategory } from '../../lib/categories';
import { IconPicker } from '../../components/IconPicker';
import { WEEKDAY_NAMES, formatDollars, parseDollars } from '../../lib/format';
import { STREAK_THEME_CHOICES } from '../../components/habitHelpers';

// What the repeat chips offer. "adhoc" is the one-time chore, the rest are cadence types.
type Repeat = Cadence['type'] | 'adhoc';

const REPEAT_CHOICES: { value: Repeat; label: string }[] = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Certain days' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
  { value: 'adhoc', label: 'One time' },
];

// Quick amounts in cents. The text box below them takes any other amount.
const VALUE_PRESETS = [25, 50, 100, 200, 500];
// Allowed weekly streak targets (distinct approved days per Mon–Sun week, ADR 0036).
const WEEKLY_TARGET_CHOICES = [3, 4, 5, 6, 7];
// Allowed monthly streak targets for weekly chores (0 = every week in the month, auto 4 or 5).
const MONTHLY_TARGET_CHOICES: { value: MonthlyTargetWeeks; label: string }[] = [
  { value: 3, label: '3 weeks' },
  { value: 4, label: '4 weeks' },
  { value: 0, label: 'Every week (4–5)' },
];
const WEEKLY_BONUS_PRESETS = [50, 100, 200, 500];

// Editable tier row state and quick presets for tiered chore sizes (Issue #31).
interface TierRow {
  label: string;
  dollars: string;
}

const MIN_TIERS = 2;
const MAX_TIERS = 5;
const TWO_TIER_PRESET: TierRow[] = [
  { label: 'Small', dollars: '0.25' },
  { label: 'Large', dollars: '0.50' },
];
const THREE_TIER_PRESET: TierRow[] = [
  { label: 'Small', dollars: '0.25' },
  { label: 'Medium', dollars: '0.50' },
  { label: 'Large', dollars: '1.00' },
];

// "Times per ..." wording for each repeat, so the label matches how the cap resets.
const PERIOD_WORD: Record<Repeat, string> = {
  daily: 'day',
  weekdays: 'day',
  weekly: 'week',
  monthly: 'month',
  adhoc: 'time',
};

interface Props {
  // Null means a new chore. A chore means edit it.
  chore: Chore | null;
  // Active kids, so a parent or a deactivated kid can never be picked.
  kids: Person[];
  onClose: () => void;
  // Edit mode only. Asks the list to archive this chore (it closes the panel and confirms).
  onArchive: () => void;
  // Called after a successful save so the list can reload.
  onSaved: () => void;
}

// Plain message for each error code the chore endpoints can send.
function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'invalid_kid') return 'One of the kids cannot get chores. Refresh and try.';
    if (err.code === 'not_found') return 'That chore no longer exists.';
  }
  return 'Could not save that chore. Check the name, value and dates.';
}

// Adds or removes one value from a list. Used for the kid and weekday chips.
function toggle<T>(list: T[], value: T, on: boolean): T[] {
  return on ? [...list, value] : list.filter((v) => v !== value);
}

// True when a chore assigns different payout amounts to its kids.
function choreHasCustomKidValues(chore: Chore): boolean {
  if (chore.kids.length <= 1) return false;
  const first = chore.kids[0]?.valueCents ?? chore.valueCents;
  return chore.kids.some((k) => (k.valueCents ?? chore.valueCents) !== first);
}

// Kids currently enrolled in a chore's weekly habit (defaults to all assigned kids when unset).
function habitEnrolledKids(chore: Chore): Chore['kids'] {
  const enrolled = chore.kids.filter((k) => k.habitEnabled !== false);
  return enrolled.length > 0 ? enrolled : chore.kids;
}

// True when a chore's streak assigns different bonuses to its enrolled kids.
function choreHasCustomHabitBonuses(chore: Chore): boolean {
  if (chore.weeklyTargetDays == null && chore.monthlyTargetWeeks == null) return false;
  const enrolled = habitEnrolledKids(chore);
  if (enrolled.length <= 1) return false;
  const first = enrolled[0]?.weeklyBonusCents ?? chore.weeklyBonusCents ?? 0;
  return enrolled.some((k) => (k.weeklyBonusCents ?? chore.weeklyBonusCents ?? 0) !== first);
}

/** Side panel with the whole chore form and Save and Cancel buttons. */
export function ChorePanel({ chore, kids, onClose, onArchive, onSaved }: Props) {
  const initialTiered = Boolean(chore?.tiers && chore.tiers.length >= MIN_TIERS);
  const initialCustomPerKid = !initialTiered && chore ? choreHasCustomKidValues(chore) : false;
  const initialSingleCents =
    chore && chore.kids.length === 1
      ? (chore.kids[0]?.valueCents ?? chore.valueCents)
      : chore?.valueCents;
  const [title, setTitle] = useState(chore?.title ?? '');
  const [repeat, setRepeat] = useState<Repeat>(
    chore ? (chore.kind === 'adhoc' ? 'adhoc' : (chore.cadence?.type ?? 'daily')) : 'daily',
  );
  const [days, setDays] = useState<number[]>(
    chore?.cadence?.type === 'weekdays' ? chore.cadence.days : [],
  );
  const [dueOn, setDueOn] = useState(chore?.dueOn ?? '');
  const [cap, setCap] = useState(chore?.maxPerPeriod ?? 1);
  const [dollars, setDollars] = useState(
    initialSingleCents !== undefined ? (initialSingleCents / 100).toFixed(2) : '',
  );
  const [tiered, setTiered] = useState(initialTiered);
  const [tierRows, setTierRows] = useState<TierRow[]>(() =>
    chore?.tiers && chore.tiers.length >= MIN_TIERS
      ? chore.tiers.map((t) => ({ label: t.label, dollars: (t.valueCents / 100).toFixed(2) }))
      : THREE_TIER_PRESET.map((t) => ({ ...t })),
  );
  const [requireNote, setRequireNote] = useState(chore?.requireNote ?? false);
  const [customPerKid, setCustomPerKid] = useState(initialCustomPerKid);
  const [kidDollars, setKidDollars] = useState<Record<number, string>>(() => {
    if (!chore || !initialCustomPerKid) return {};
    return Object.fromEntries(
      chore.kids.map((k) => [k.id, ((k.valueCents ?? chore.valueCents) / 100).toFixed(2)]),
    );
  });
  const [icon, setIcon] = useState<string | null>(chore?.icon ?? null);
  const [category, setCategory] = useState<ChoreCategory | null>(chore?.category ?? null);
  const initialHabitEnabled =
    (chore?.weeklyTargetDays !== null && chore?.weeklyTargetDays !== undefined) ||
    (chore?.monthlyTargetWeeks !== null && chore?.monthlyTargetWeeks !== undefined);
  const initialHabitKids = chore && initialHabitEnabled ? habitEnrolledKids(chore) : [];
  const initialHabitCustomPerKid = chore ? choreHasCustomHabitBonuses(chore) : false;
  const initialSingleHabitBonusCents =
    chore && initialHabitEnabled
      ? initialHabitKids.length === 1
        ? (initialHabitKids[0]?.weeklyBonusCents ?? chore.weeklyBonusCents ?? 0)
        : (chore.weeklyBonusCents ?? 0)
      : null;
  const [habitEnabled, setHabitEnabled] = useState(initialHabitEnabled);
  const [weeklyTargetDays, setWeeklyTargetDays] = useState<number>(chore?.weeklyTargetDays ?? 4);
  const [monthlyTargetWeeks, setMonthlyTargetWeeks] = useState<MonthlyTargetWeeks>(
    chore?.monthlyTargetWeeks ?? 0,
  );
  const [streakTheme, setStreakTheme] = useState<StreakTheme | null>(chore?.streakTheme ?? null);
  const [weeklyBonusDollars, setWeeklyBonusDollars] = useState(
    initialSingleHabitBonusCents !== null
      ? (initialSingleHabitBonusCents / 100).toFixed(2)
      : '1.00',
  );
  const [habitKidIds, setHabitKidIds] = useState<number[]>(() =>
    chore && initialHabitEnabled
      ? initialHabitKids.map((k) => k.id)
      : (chore?.kids.map((k) => k.id) ?? []),
  );
  const [habitCustomPerKid, setHabitCustomPerKid] = useState(initialHabitCustomPerKid);
  const [kidHabitBonusDollars, setKidHabitBonusDollars] = useState<Record<number, string>>(() => {
    if (!chore || !initialHabitCustomPerKid) return {};
    return Object.fromEntries(
      initialHabitKids.map((k) => [
        k.id,
        ((k.weeklyBonusCents ?? chore.weeklyBonusCents ?? 0) / 100).toFixed(2),
      ]),
    );
  });
  const [kidIds, setKidIds] = useState<number[]>(chore?.kids.map((k) => k.id) ?? []);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const selectedKids = kids.filter((k) => kidIds.includes(k.id));
  const habitSelectedKids = selectedKids.filter((k) => habitKidIds.includes(k.id));
  const isMonthlyStreak = repeat === 'weekly';
  const cents = parseDollars(dollars);
  const weeklyBonusCents = habitEnabled ? parseDollars(weeklyBonusDollars) : 0;

  function handleKidToggle(kidId: number, on: boolean) {
    const next = toggle(kidIds, kidId, on);
    setKidIds(next);
    if (on) {
      if (customPerKid) {
        setKidDollars((prev) => (prev[kidId] !== undefined ? prev : { ...prev, [kidId]: dollars }));
      }
      setHabitKidIds((prev) => (prev.includes(kidId) ? prev : [...prev, kidId]));
      if (habitCustomPerKid) {
        setKidHabitBonusDollars((prev) =>
          prev[kidId] !== undefined ? prev : { ...prev, [kidId]: weeklyBonusDollars },
        );
      }
    } else {
      if (customPerKid && next.length < 2) {
        const remainingId = next[0];
        const remainingVal = remainingId !== undefined ? kidDollars[remainingId] : undefined;
        if (remainingVal !== undefined && parseDollars(remainingVal) !== null) {
          setDollars(remainingVal);
        }
        setKidDollars({});
        setCustomPerKid(false);
      }
      const nextHabitKids = habitKidIds.filter((id) => id !== kidId);
      const resolvedHabitKids =
        next.length === 1 && nextHabitKids.length === 0 ? [...next] : nextHabitKids;
      setHabitKidIds(resolvedHabitKids);
      if (habitCustomPerKid && resolvedHabitKids.length < 2) {
        const remainingId = resolvedHabitKids[0];
        const remainingBonus =
          remainingId !== undefined ? kidHabitBonusDollars[remainingId] : undefined;
        if (remainingBonus !== undefined && parseDollars(remainingBonus) !== null) {
          setWeeklyBonusDollars(remainingBonus);
        }
        setKidHabitBonusDollars({});
        setHabitCustomPerKid(false);
      }
    }
  }

  function handleHabitToggle(checked: boolean) {
    setHabitEnabled(checked);
    if (checked && !habitKidIds.some((id) => kidIds.includes(id))) {
      setHabitKidIds([...kidIds]);
    }
  }

  function handleHabitKidToggle(kidId: number, on: boolean) {
    const next = toggle(habitKidIds, kidId, on);
    setHabitKidIds(next);
    if (on && habitCustomPerKid) {
      setKidHabitBonusDollars((prev) =>
        prev[kidId] !== undefined ? prev : { ...prev, [kidId]: weeklyBonusDollars },
      );
    } else if (!on && habitCustomPerKid && next.length < 2) {
      const remainingId = next[0];
      const remainingBonus =
        remainingId !== undefined ? kidHabitBonusDollars[remainingId] : undefined;
      if (remainingBonus !== undefined && parseDollars(remainingBonus) !== null) {
        setWeeklyBonusDollars(remainingBonus);
      }
      setKidHabitBonusDollars({});
      setHabitCustomPerKid(false);
    }
  }

  function handleHabitCustomPerKidChange(checked: boolean) {
    if (checked) {
      const seedValue = parseDollars(weeklyBonusDollars) !== null ? weeklyBonusDollars : '1.00';
      const seeded: Record<number, string> = {};
      for (const kid of habitSelectedKids) {
        seeded[kid.id] = seedValue;
      }
      setKidHabitBonusDollars(seeded);
      setHabitCustomPerKid(true);
    } else {
      const firstId = habitSelectedKids[0]?.id;
      const firstVal = firstId !== undefined ? kidHabitBonusDollars[firstId] : undefined;
      if (firstVal !== undefined && parseDollars(firstVal) !== null) {
        setWeeklyBonusDollars(firstVal);
      }
      setKidHabitBonusDollars({});
      setHabitCustomPerKid(false);
    }
  }

  function handleTieredChange(checked: boolean) {
    if (checked) {
      setCustomPerKid(false);
      setKidDollars({});
      if (tierRows.length < MIN_TIERS) {
        setTierRows(THREE_TIER_PRESET.map((t) => ({ ...t })));
      }
      setTiered(true);
    } else {
      if (parseDollars(dollars) === null) {
        setDollars(tierRows[0]?.dollars ?? '0.50');
      }
      setTiered(false);
    }
  }

  function handleCustomPerKidChange(checked: boolean) {
    if (checked) {
      const seedValue = parseDollars(dollars) !== null ? dollars : (tierRows[0]?.dollars ?? '0.50');
      setTiered(false);
      const seeded: Record<number, string> = {};
      for (const kid of selectedKids) {
        seeded[kid.id] = seedValue;
      }
      setKidDollars(seeded);
      setCustomPerKid(true);
    } else {
      const firstId = selectedKids[0]?.id;
      const firstVal = firstId !== undefined ? kidDollars[firstId] : undefined;
      if (firstVal !== undefined && parseDollars(firstVal) !== null) {
        setDollars(firstVal);
      }
      setKidDollars({});
      setCustomPerKid(false);
    }
  }

  // Checks the form, then creates or replaces the chore. Dollar text is checked here so a typo
  // is caught before it becomes a payout amount. The ref blocks a second tap that lands before
  // React re-renders with `saving` set, which would create a duplicate chore.
  const inFlight = useRef(false);
  async function save() {
    if (inFlight.current) return;
    setError(null);
    if (title.trim() === '') return setError('Enter a name for the chore.');
    if (!Number.isInteger(cap) || cap < 1 || cap > 50) {
      return setError('Times must be a whole number from 1 to 50.');
    }
    if (repeat === 'weekdays' && days.length === 0) return setError('Pick at least one day.');
    if (kidIds.length === 0) return setError('Pick at least one kid.');

    let finalValueCents: number;
    let finalKidValues: Record<number, number> | undefined;
    let finalTiers: ChoreTier[] | null = null;
    if (tiered) {
      if (tierRows.length < MIN_TIERS || tierRows.length > MAX_TIERS) {
        return setError(`Add between ${MIN_TIERS} and ${MAX_TIERS} size tiers.`);
      }
      const parsedTiers: ChoreTier[] = [];
      const seen = new Set<string>();
      for (const [idx, row] of tierRows.entries()) {
        const label = row.label.trim();
        if (label === '' || label.length > 30) {
          return setError(`Enter a short label (1–30 characters) for size ${idx + 1}.`);
        }
        const key = label.toLowerCase();
        if (seen.has(key)) {
          return setError(`Each size tier needs a unique label ("${label}" is repeated).`);
        }
        seen.add(key);
        const tierCents = parseDollars(row.dollars);
        if (tierCents === null || tierCents > 100000) {
          return setError(
            `Enter "${label}" value as dollars, for example 0.50. The most is $1,000.00.`,
          );
        }
        parsedTiers.push({ label, valueCents: tierCents });
      }
      finalTiers = parsedTiers;
      finalValueCents = parsedTiers.reduce(
        (min, t) => Math.min(min, t.valueCents),
        parsedTiers[0]!.valueCents,
      );
    } else if (customPerKid && selectedKids.length > 1) {
      const parsed: Record<number, number> = {};
      for (const kid of selectedKids) {
        const kidCents = parseDollars(kidDollars[kid.id] ?? '');
        if (kidCents === null || kidCents > 100000) {
          return setError(
            `Enter ${kid.displayName}'s value as dollars, for example 2.50. The most is $1,000.00.`,
          );
        }
        parsed[kid.id] = kidCents;
      }
      const values = selectedKids.map((k) => parsed[k.id]!);
      finalValueCents = values[0]!;
      if (values.some((v) => v !== finalValueCents)) {
        finalKidValues = parsed;
      }
    } else {
      if (cents === null || cents > 100000) {
        return setError('Enter the value as dollars, for example 2.50. The most is $1,000.00.');
      }
      finalValueCents = cents;
    }

    let finalWeeklyBonusCents = 0;
    let finalHabitKidIds: number[] | undefined;
    let finalKidWeeklyBonuses: Record<number, number> | undefined;
    if (habitEnabled) {
      const activeHabitKids = selectedKids.length === 1 ? selectedKids : habitSelectedKids;
      if (activeHabitKids.length === 0) {
        return setError('Pick at least one kid for the weekly streak.');
      }
      finalHabitKidIds = activeHabitKids.map((k) => k.id);
      if (habitCustomPerKid && activeHabitKids.length > 1) {
        const parsedBonuses: Record<number, number> = {};
        for (const kid of activeHabitKids) {
          const kidBonus = parseDollars(kidHabitBonusDollars[kid.id] ?? '');
          if (kidBonus === null || kidBonus > 100000) {
            return setError(
              `Enter ${kid.displayName}'s weekly bonus as dollars, for example 1.00. The most is $1,000.00.`,
            );
          }
          parsedBonuses[kid.id] = kidBonus;
        }
        const bonusList = activeHabitKids.map((k) => parsedBonuses[k.id]!);
        finalWeeklyBonusCents = bonusList[0]!;
        if (bonusList.some((v) => v !== finalWeeklyBonusCents)) {
          finalKidWeeklyBonuses = parsedBonuses;
        }
      } else {
        if (weeklyBonusCents === null || weeklyBonusCents > 100000) {
          return setError(
            'Enter the weekly streak bonus as dollars, for example 1.00. The most is $1,000.00.',
          );
        }
        finalWeeklyBonusCents = weeklyBonusCents;
      }
    }

    // Only send the fields that apply to the repeat. The Worker rejects the wrong ones. The
    // description and end date are not on this form, so an edit sends back what was there.
    const schedule =
      repeat === 'adhoc'
        ? { kind: 'adhoc', ...(dueOn && { dueOn }) }
        : {
            kind: 'recurring',
            cadence:
              repeat === 'weekdays'
                ? { type: 'weekdays', days: [...days].sort((a, b) => a - b) }
                : { type: repeat },
            ...(chore?.endsOn && { endsOn: chore.endsOn }),
          };
    const body = {
      title: title.trim(),
      description: chore?.description ?? '',
      valueCents: finalValueCents,
      ...(finalKidValues && { kidValues: finalKidValues }),
      icon,
      category,
      requireNote,
      tiers: finalTiers,
      weeklyTargetDays: habitEnabled && !isMonthlyStreak ? weeklyTargetDays : null,
      monthlyTargetWeeks: habitEnabled && isMonthlyStreak ? monthlyTargetWeeks : null,
      weeklyBonusCents: habitEnabled ? finalWeeklyBonusCents : 0,
      streakTheme: habitEnabled ? streakTheme : null,
      ...(finalHabitKidIds && { habitKidIds: finalHabitKidIds }),
      ...(finalKidWeeklyBonuses && { kidWeeklyBonuses: finalKidWeeklyBonuses }),
      maxPerPeriod: cap,
      kidIds,
      ...schedule,
    };
    inFlight.current = true;
    setSaving(true);
    try {
      if (chore) await api('PUT', `/api/admin/chores/${chore.id}`, body);
      else await api('POST', '/api/admin/chores', body);
      onSaved();
    } catch (err) {
      setError(messageFor(err));
      inFlight.current = false;
      setSaving(false);
    }
  }

  // Enter in a text box saves, like a form would.
  function saveOnEnter(e: KeyboardEvent<HTMLElement>) {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type === 'text') {
      e.preventDefault();
      void save();
    }
  }

  return (
    <SidePanel
      open
      size="md"
      title={chore ? 'Edit chore' : 'Add chore'}
      onRequestClose={onClose}
      preventCloseOnClickOutside
      includeOverlay
      // SidePanel's ActionSet renders each button's text from `label` (it ignores `children`).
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
      <Stack gap={6} onKeyDown={saveOnEnter}>
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

        <TextInput
          id="chore-title"
          labelText="Name"
          value={title}
          maxLength={80}
          onChange={(e) => setTitle(e.target.value)}
        />

        <IconPicker value={icon} onChange={setIcon} />

        <fieldset className="chip-group">
          <legend className="cds--label">Category (optional)</legend>
          <div className="chip-row">
            {CHORE_CATEGORY_LIST.map((choice) => (
              <SelectableTag
                key={choice.key}
                text={choice.label}
                selected={category === choice.key}
                onChange={(on: boolean) => setCategory(on ? choice.key : null)}
              />
            ))}
          </div>
        </fieldset>

        <fieldset className="chip-group">
          <legend className="cds--label">Repeat</legend>
          <div className="chip-row">
            {REPEAT_CHOICES.map((choice) => (
              <SelectableTag
                key={choice.value}
                text={choice.label}
                selected={repeat === choice.value}
                onChange={() => setRepeat(choice.value)}
              />
            ))}
          </div>
        </fieldset>

        {repeat === 'weekdays' && (
          <fieldset className="chip-group">
            <legend className="cds--label">Days</legend>
            <div className="chip-row">
              {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                <SelectableTag
                  key={d}
                  text={WEEKDAY_NAMES[d] ?? ''}
                  selected={days.includes(d)}
                  onChange={(on: boolean) => setDays(toggle(days, d, on))}
                />
              ))}
            </div>
          </fieldset>
        )}

        {repeat === 'adhoc' && (
          <TextInput
            id="chore-due"
            labelText="Due date (optional)"
            helperText="Leave blank for no deadline."
            type="date"
            value={dueOn}
            onChange={(e) => setDueOn(e.target.value)}
          />
        )}

        {repeat !== 'adhoc' && (
          <NumberInput
            id="chore-cap"
            label={`Times per ${PERIOD_WORD[repeat]}`}
            helperText="How many times a kid can earn this each time it repeats."
            min={1}
            max={50}
            step={1}
            value={cap}
            onChange={(_, state) => setCap(Number(state.value))}
          />
        )}

        <fieldset className="chip-group">
          <legend className="cds--label">Kids</legend>
          {kids.length === 0 && <p>No active kids yet. Add one in Manage people.</p>}
          <div className="chip-row">
            {kids.map((kid) => (
              <SelectableTag
                key={kid.id}
                text={kid.displayName}
                selected={kidIds.includes(kid.id)}
                onChange={(on: boolean) => handleKidToggle(kid.id, on)}
              />
            ))}
          </div>
        </fieldset>

        {!customPerKid && !tiered && (
          <>
            <fieldset className="chip-group">
              <legend className="cds--label">Value</legend>
              <div className="chip-row">
                {VALUE_PRESETS.map((preset) => (
                  <SelectableTag
                    key={preset}
                    text={formatDollars(preset)}
                    selected={cents === preset}
                    onChange={() => setDollars((preset / 100).toFixed(2))}
                  />
                ))}
              </div>
            </fieldset>
            <TextInput
              id="chore-value"
              labelText="Custom value in dollars"
              helperText="Paid each time a parent approves it."
              inputMode="decimal"
              value={dollars}
              onChange={(e) => setDollars(e.target.value)}
            />
          </>
        )}

        <div className="habit-goal-box">
          <Checkbox
            id="chore-tiered-toggle"
            labelText="Size / effort tiers (e.g., Small / Medium / Large)"
            checked={tiered}
            onChange={(_, { checked }) => handleTieredChange(checked)}
          />
          {tiered && (
            <Stack gap={4} className="habit-goal-fields">
              <div className="chore-tier-presets">
                <Button
                  kind="ghost"
                  size="sm"
                  onClick={() => setTierRows(TWO_TIER_PRESET.map((t) => ({ ...t })))}
                >
                  Small / Large
                </Button>
                <Button
                  kind="ghost"
                  size="sm"
                  onClick={() => setTierRows(THREE_TIER_PRESET.map((t) => ({ ...t })))}
                >
                  Small / Medium / Large
                </Button>
              </div>
              {tierRows.map((row, idx) => (
                <div key={idx} className="chore-tier-row">
                  <div className="chore-tier-label">
                    <TextInput
                      id={`chore-tier-label-${idx}`}
                      labelText={`Size ${idx + 1} label`}
                      maxLength={30}
                      value={row.label}
                      onChange={(e) =>
                        setTierRows((prev) =>
                          prev.map((item, j) =>
                            j === idx ? { ...item, label: e.target.value } : item,
                          ),
                        )
                      }
                    />
                  </div>
                  <div className="chore-tier-value">
                    <TextInput
                      id={`chore-tier-value-${idx}`}
                      labelText="Value ($)"
                      inputMode="decimal"
                      value={row.dollars}
                      onChange={(e) =>
                        setTierRows((prev) =>
                          prev.map((item, j) =>
                            j === idx ? { ...item, dollars: e.target.value } : item,
                          ),
                        )
                      }
                    />
                  </div>
                  {tierRows.length > MIN_TIERS && (
                    <div className="chore-tier-remove">
                      <IconButton
                        kind="ghost"
                        size="md"
                        label={`Remove size ${idx + 1}`}
                        onClick={() => setTierRows((prev) => prev.filter((_, j) => j !== idx))}
                      >
                        <TrashCan />
                      </IconButton>
                    </div>
                  )}
                </div>
              ))}
              {tierRows.length < MAX_TIERS && (
                <div>
                  <Button
                    kind="tertiary"
                    size="sm"
                    renderIcon={Add}
                    onClick={() => setTierRows((prev) => [...prev, { label: '', dollars: '0.50' }])}
                  >
                    Add size
                  </Button>
                </div>
              )}
            </Stack>
          )}
        </div>

        {selectedKids.length > 1 && !tiered && (
          <div className="habit-goal-box">
            <Checkbox
              id="chore-custom-per-kid"
              labelText="Different amount per kid"
              checked={customPerKid}
              onChange={(_, { checked }) => handleCustomPerKidChange(checked)}
            />
            {customPerKid && (
              <Stack gap={5} className="habit-goal-fields">
                {selectedKids.map((kid) => {
                  const raw = kidDollars[kid.id] ?? '';
                  const kidCents = parseDollars(raw);
                  return (
                    <Stack key={kid.id} gap={3}>
                      <fieldset className="chip-group">
                        <legend className="cds--label">{kid.displayName}&apos;s value</legend>
                        <div className="chip-row">
                          {VALUE_PRESETS.map((preset) => (
                            <SelectableTag
                              key={preset}
                              text={formatDollars(preset)}
                              selected={kidCents === preset}
                              onChange={() =>
                                setKidDollars((prev) => ({
                                  ...prev,
                                  [kid.id]: (preset / 100).toFixed(2),
                                }))
                              }
                            />
                          ))}
                        </div>
                      </fieldset>
                      <TextInput
                        id={`chore-kid-value-${kid.id}`}
                        labelText={`${kid.displayName}'s value in dollars`}
                        helperText="Paid each time a parent approves it."
                        inputMode="decimal"
                        value={raw}
                        onChange={(e) =>
                          setKidDollars((prev) => ({ ...prev, [kid.id]: e.target.value }))
                        }
                      />
                    </Stack>
                  );
                })}
              </Stack>
            )}
          </div>
        )}

        <div className="habit-goal-box">
          <Checkbox
            id="chore-require-note"
            labelText="Require a note from the kid"
            checked={requireNote}
            onChange={(_, { checked }) => setRequireNote(checked)}
          />
          <p className="chore-toggle-hint">
            Kids must write a short note before sending this chore for approval.
          </p>
        </div>

        <div className="habit-goal-box">
          <Checkbox
            id="chore-habit-toggle"
            labelText={
              isMonthlyStreak
                ? 'Monthly streak goal (calendar month)'
                : 'Weekly streak goal (Mon–Sun)'
            }
            checked={habitEnabled}
            onChange={(_, { checked }) => handleHabitToggle(checked)}
          />
          {habitEnabled && (
            <Stack gap={4} className="habit-goal-fields">
              {selectedKids.length > 1 && (
                <fieldset className="chip-group">
                  <legend className="cds--label">
                    {isMonthlyStreak ? 'Apply monthly streak to' : 'Apply weekly streak to'}
                  </legend>
                  <div className="chip-row">
                    {selectedKids.map((kid) => (
                      <SelectableTag
                        key={kid.id}
                        text={kid.displayName}
                        selected={habitKidIds.includes(kid.id)}
                        onChange={(on: boolean) => handleHabitKidToggle(kid.id, on)}
                      />
                    ))}
                  </div>
                </fieldset>
              )}
              {isMonthlyStreak ? (
                <fieldset className="chip-group">
                  <legend className="cds--label">Weeks per month to earn bonus</legend>
                  <div className="chip-row">
                    {MONTHLY_TARGET_CHOICES.map((choice) => (
                      <SelectableTag
                        key={choice.value}
                        text={choice.label}
                        selected={monthlyTargetWeeks === choice.value}
                        onChange={() => setMonthlyTargetWeeks(choice.value)}
                      />
                    ))}
                  </div>
                </fieldset>
              ) : (
                <fieldset className="chip-group">
                  <legend className="cds--label">Days per week to earn bonus</legend>
                  <div className="chip-row">
                    {WEEKLY_TARGET_CHOICES.map((d) => (
                      <SelectableTag
                        key={d}
                        text={`${d} days`}
                        selected={weeklyTargetDays === d}
                        onChange={() => setWeeklyTargetDays(d)}
                      />
                    ))}
                  </div>
                </fieldset>
              )}
              <fieldset className="chip-group">
                <legend className="cds--label">Streak illustration</legend>
                <div className="chip-row">
                  {STREAK_THEME_CHOICES.map((choice) => (
                    <SelectableTag
                      key={choice.label}
                      text={choice.label}
                      selected={streakTheme === choice.value}
                      onChange={() => setStreakTheme(choice.value)}
                    />
                  ))}
                </div>
              </fieldset>
              {habitSelectedKids.length > 1 && (
                <Checkbox
                  id="chore-habit-custom-per-kid"
                  labelText="Different bonus per kid"
                  checked={habitCustomPerKid}
                  onChange={(_, { checked }) => handleHabitCustomPerKidChange(checked)}
                />
              )}
              {habitCustomPerKid && habitSelectedKids.length > 1 ? (
                <Stack gap={5}>
                  {habitSelectedKids.map((kid) => {
                    const raw = kidHabitBonusDollars[kid.id] ?? '';
                    const kidBonusCents = parseDollars(raw);
                    const periodAdj = isMonthlyStreak ? 'monthly' : 'weekly';
                    return (
                      <Stack key={kid.id} gap={3}>
                        <fieldset className="chip-group">
                          <legend className="cds--label">
                            {kid.displayName}&apos;s {periodAdj} bonus
                          </legend>
                          <div className="chip-row">
                            {WEEKLY_BONUS_PRESETS.map((preset) => (
                              <SelectableTag
                                key={preset}
                                text={formatDollars(preset)}
                                selected={kidBonusCents === preset}
                                onChange={() =>
                                  setKidHabitBonusDollars((prev) => ({
                                    ...prev,
                                    [kid.id]: (preset / 100).toFixed(2),
                                  }))
                                }
                              />
                            ))}
                          </div>
                        </fieldset>
                        <TextInput
                          id={`chore-kid-weekly-bonus-${kid.id}`}
                          labelText={`${kid.displayName}'s ${periodAdj} bonus in dollars`}
                          helperText={
                            isMonthlyStreak
                              ? "Claimable after the month's final week ends."
                              : 'Claimable every Monday after completing the Mon–Sun target.'
                          }
                          inputMode="decimal"
                          value={raw}
                          onChange={(e) =>
                            setKidHabitBonusDollars((prev) => ({
                              ...prev,
                              [kid.id]: e.target.value,
                            }))
                          }
                        />
                      </Stack>
                    );
                  })}
                </Stack>
              ) : (
                <>
                  <fieldset className="chip-group">
                    <legend className="cds--label">
                      {isMonthlyStreak ? 'End-of-month bonus' : 'End-of-week bonus'}
                    </legend>
                    <div className="chip-row">
                      {WEEKLY_BONUS_PRESETS.map((preset) => (
                        <SelectableTag
                          key={preset}
                          text={formatDollars(preset)}
                          selected={weeklyBonusCents === preset}
                          onChange={() => setWeeklyBonusDollars((preset / 100).toFixed(2))}
                        />
                      ))}
                    </div>
                  </fieldset>
                  <TextInput
                    id="chore-weekly-bonus"
                    labelText={
                      isMonthlyStreak ? 'Monthly bonus in dollars' : 'Weekly bonus in dollars'
                    }
                    helperText={
                      isMonthlyStreak
                        ? "Claimable after the month's final week ends."
                        : 'Claimable every Monday after completing the Mon–Sun target.'
                    }
                    inputMode="decimal"
                    value={weeklyBonusDollars}
                    onChange={(e) => setWeeklyBonusDollars(e.target.value)}
                  />
                </>
              )}
            </Stack>
          )}
        </div>

        {/* Archive sits at the bottom, away from Save, and only when editing an existing chore. */}
        {chore && (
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
