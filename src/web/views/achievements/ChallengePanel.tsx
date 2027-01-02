// Side panel for creating or editing a reusable Countdown Challenge (ADR 0036). Permanent.
import { useRef, useState } from 'react';
import {
  Button,
  Column,
  Grid,
  InlineNotification,
  NumberInput,
  SelectableTag,
  SidePanel,
  Stack,
  TextInput,
} from '@carbon/react';
import { api, type Chore, type CountdownChallengeRecord } from '../../api';
import { BadgeArtPicker } from '../../components/BadgeArtwork';
import { CHRISTMAS_CHALLENGE_BADGE_KEY } from '../../lib/badgeArt';
import { householdToday, parseDollars } from '../../lib/format';
import { IconPicker } from '../../components/IconPicker';
function localTodayYmd(): string {
  return householdToday();
}

function nextChristmasYmd(today: string): string {
  const year = Number(today.slice(0, 4));
  const thisYear = `${year}-12-25`;
  return today <= thisYear ? thisYear : `${year + 1}-12-25`;
}

/** Side panel for creating or editing a reusable Countdown Challenge. */
export function ChallengePanel({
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
