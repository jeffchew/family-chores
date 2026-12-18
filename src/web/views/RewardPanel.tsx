// Add or edit reward side panel, parents only. Permanent.
// Why it exists: one panel with one form makes and edits a whole reward: name, icon, price, daily
// limit and which kids may buy it (ADR 0010). It slides in from the side so the reward list stays
// in view behind it, the same as the chore panel.
// Run by: Rewards.tsx, which remounts it (new `key`) for each reward so its fields start fresh.
// The Worker validates everything again (adminRewards.ts), so this form only guides the parent
// and turns the Worker's error codes into plain messages.

import { useRef, useState, type KeyboardEvent } from 'react';
import {
  Button,
  InlineNotification,
  NumberInput,
  Select,
  SelectItem,
  SelectableTag,
  SidePanel,
  Stack,
  TextInput,
} from '@carbon/react';
import { api, ApiError, type Person, type Reward } from '../api';
import { formatDollars, parseDollars } from '../format';
import { IconPicker } from '../IconPicker';
import { normalizeSoundKey, playSound, RANDOM_SOUND, SOUND_CHOICES } from '../sounds';

// Quick prices in cents. The text box below them takes any other price.
const PRICE_PRESETS = [100, 200, 500, 1000, 2000];

interface Props {
  // Null means a new reward. A reward means edit it.
  reward: Reward | null;
  // Active kids, so a parent or a deactivated kid can never be picked.
  kids: Person[];
  onClose: () => void;
  // Edit mode only. Asks the list to archive this reward (it closes the panel and confirms).
  onArchive: () => void;
  // Called after a successful save so the list can reload.
  onSaved: () => void;
}

// Plain message for each error code the reward endpoints can send.
function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'invalid_kid') return 'One of the kids cannot get rewards. Refresh and try.';
    if (err.code === 'not_found') return 'That reward no longer exists.';
  }
  return 'Could not save that reward. Check the name and price.';
}

// Adds or removes one value from a list. Used for the kid chips.
function toggle<T>(list: T[], value: T, on: boolean): T[] {
  return on ? [...list, value] : list.filter((v) => v !== value);
}

/** Side panel with the whole reward form and Save and Cancel buttons. */
export function RewardPanel({ reward, kids, onClose, onArchive, onSaved }: Props) {
  const [title, setTitle] = useState(reward?.title ?? '');
  const [icon, setIcon] = useState<string | null>(reward?.icon ?? null);
  const [sound, setSound] = useState<string | null>(normalizeSoundKey(reward?.sound));
  const [dollars, setDollars] = useState(reward ? (reward.priceCents / 100).toFixed(2) : '');
  const [limit, setLimit] = useState(reward?.dailyLimit ?? 1);
  const [kidIds, setKidIds] = useState<number[]>(reward?.kids.map((k) => k.id) ?? []);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const cents = parseDollars(dollars);

  // Checks the form, then creates or replaces the reward. Dollar text is checked here so a typo
  // is caught before it becomes a price. The ref blocks a second tap that lands before React
  // re-renders with `saving` set, which would create a duplicate reward.
  const inFlight = useRef(false);
  async function save() {
    if (inFlight.current) return;
    setError(null);
    if (title.trim() === '') return setError('Enter a name for the reward.');
    if (cents === null || cents < 1 || cents > 100000) {
      return setError('Enter the price as dollars, for example 2.50. The most is $1,000.00.');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return setError('Limit must be a whole number from 1 to 50.');
    }
    if (kidIds.length === 0) return setError('Pick at least one kid.');

    // The description is not on this form, so an edit sends back what was there.
    const body = {
      title: title.trim(),
      description: reward?.description ?? '',
      priceCents: cents,
      dailyLimit: limit,
      icon,
      sound,
      kidIds,
    };
    inFlight.current = true;
    setSaving(true);
    try {
      if (reward) await api('PUT', `/api/admin/rewards/${reward.id}`, body);
      else await api('POST', '/api/admin/rewards', body);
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
      title={reward ? 'Edit reward' : 'Add reward'}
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
          id="reward-title"
          labelText="Name"
          value={title}
          maxLength={80}
          onChange={(e) => setTitle(e.target.value)}
        />
        <IconPicker value={icon} onChange={setIcon} />

        {/* Parents only: the kid never picks the sound. Play lets a parent hear it before saving. */}
        <div>
          <Select
            id="reward-sound"
            labelText="Sound when bought"
            helperText="Plays on the kid's screen when they ask to buy this."
            value={sound ?? ''}
            onChange={(e) => setSound(e.target.value === '' ? null : e.target.value)}
          >
            <SelectItem value="" text="No sound" />
            <SelectItem value={RANDOM_SOUND} text="Random" />
            {SOUND_CHOICES.map((choice) => (
              <SelectItem key={choice.key} value={choice.key} text={choice.label} />
            ))}
          </Select>
          {sound && (
            <Button kind="ghost" size="sm" onClick={() => playSound(sound)}>
              Play sound
            </Button>
          )}
        </div>

        <fieldset className="chip-group">
          <legend className="cds--label">Price</legend>
          <div className="chip-row">
            {PRICE_PRESETS.map((preset) => (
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
          id="reward-price"
          labelText="Custom price in dollars"
          helperText="Taken from the kid's balance each time they buy it."
          inputMode="decimal"
          value={dollars}
          onChange={(e) => setDollars(e.target.value)}
        />

        <NumberInput
          id="reward-limit"
          label="Times per day"
          helperText="How many times each kid can buy this in one day."
          min={1}
          max={50}
          step={1}
          value={limit}
          onChange={(_, state) => setLimit(Number(state.value))}
        />

        <fieldset className="chip-group">
          <legend className="cds--label">Kids</legend>
          {kids.length === 0 && <p>No active kids yet. Add one in Manage people.</p>}
          <div className="chip-row">
            {kids.map((kid) => (
              <SelectableTag
                key={kid.id}
                text={kid.displayName}
                selected={kidIds.includes(kid.id)}
                onChange={(on: boolean) => setKidIds(toggle(kidIds, kid.id, on))}
              />
            ))}
          </div>
        </fieldset>

        {/* Archive sits at the bottom, away from Save, and only when editing an existing reward. */}
        {reward && (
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
