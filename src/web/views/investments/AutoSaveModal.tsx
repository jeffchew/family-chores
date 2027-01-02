// Modal for configuring a kid's automatic Savings sweep rule (ADR 0035, #28). Permanent.
//
// Why it exists: lets a kid (or parent in View as kid, ADR 0022) choose to automatically move a
// percentage of newly approved chore and bonus earnings—or anything above a Spendable cushion—
// straight into Savings so earnings start earning 1% weekly interest immediately without repetitive
// manual micro-deposits.
// Run by: Investments.tsx (Savings pane, lazy-loaded off the entry boot graph).

import { useState } from 'react';
import { Button, InlineNotification, Modal, SelectableTag, TextInput } from '@carbon/react';
import { setKidAutoSave } from '../../api';
import { formatDollars, parseDollars } from '../../lib/format';
import {
  AUTO_SAVE_KEEP_PRESETS_CENTS,
  AUTO_SAVE_PERCENT_PRESETS,
  previewAutoSaveCents,
  SAVINGS_MAX_TRANSFER_CENTS,
  type AutoSaveConfig,
  type AutoSaveMode,
} from '../../lib/savings';
import type { PreviewKid } from '../../hooks/useActiveKids';

interface AutoSaveModalProps {
  current: AutoSaveConfig;
  availableCents: number;
  preview?: PreviewKid;
  onClose: () => void;
  onDone: (next: AutoSaveConfig) => void;
}

const MODE_CHOICES: readonly { key: AutoSaveMode; label: string }[] = [
  { key: 'off', label: 'Off' },
  { key: 'percent', label: '% of earnings' },
  { key: 'keep_spendable', label: 'Keep Spendable cushion' },
];

/**
 * Dialog for configuring per-kid Auto-Save rules (`off`, `percent`, or `keep_spendable`).
 */
export function AutoSaveModal({
  current,
  availableCents,
  preview,
  onClose,
  onDone,
}: AutoSaveModalProps) {
  const [mode, setMode] = useState<AutoSaveMode>(current.mode);
  const [percentText, setPercentText] = useState(
    current.mode === 'percent' && current.value >= 1 ? String(current.value) : '50',
  );
  const [keepText, setKeepText] = useState(
    current.mode === 'keep_spendable' ? (current.value / 100).toFixed(2) : '2.00',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedPercent = /^\d{1,3}$/.test(percentText.trim()) ? Number(percentText.trim()) : null;
  const percentValid = parsedPercent !== null && parsedPercent >= 1 && parsedPercent <= 100;

  const parsedKeepCents = parseDollars(keepText);
  const keepValid =
    parsedKeepCents !== null &&
    parsedKeepCents >= 0 &&
    parsedKeepCents <= SAVINGS_MAX_TRANSFER_CENTS;

  const valid =
    mode === 'off' ||
    (mode === 'percent' && percentValid) ||
    (mode === 'keep_spendable' && keepValid);

  const candidateConfig: AutoSaveConfig | null = !valid
    ? null
    : mode === 'off'
      ? { mode: 'off', value: 0 }
      : mode === 'percent'
        ? { mode: 'percent', value: parsedPercent! }
        : { mode: 'keep_spendable', value: parsedKeepCents! };

  // Example preview using a $1.00 approved chore on top of current Spendable.
  const sampleEarnedCents = 100;
  const sampleSweepCents = candidateConfig
    ? previewAutoSaveCents(candidateConfig, sampleEarnedCents, availableCents + sampleEarnedCents)
    : 0;

  async function submit() {
    if (!candidateConfig || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await setKidAutoSave(candidateConfig, preview?.id);
      onDone(res.autoSave);
    } catch {
      setError('Could not save your Auto-save rule. Try again.');
      setSaving(false);
    }
  }

  return (
    <Modal
      open={true}
      size="sm"
      modalHeading={preview ? `Auto-save for ${preview.displayName}` : 'Auto-save to Savings'}
      primaryButtonText={saving ? 'Saving...' : 'Save rule'}
      secondaryButtonText="Cancel"
      primaryButtonDisabled={!valid || saving}
      onRequestClose={() => {
        if (!saving) onClose();
      }}
      onRequestSubmit={() => void submit()}
    >
      <div className="invest-modal-body">
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

        <p className="chore-meta">
          Automatically move newly approved chore and bonus earnings straight into Savings so they
          start earning 1% weekly interest right away.
        </p>

        <fieldset className="chip-group modal-chip-group">
          <legend className="cds--label">Auto-save rule</legend>
          <div className="chip-row">
            {MODE_CHOICES.map((choice) => (
              <SelectableTag
                key={choice.key}
                text={choice.label}
                selected={mode === choice.key}
                onChange={() => {
                  setMode(choice.key);
                  setError(null);
                }}
              />
            ))}
          </div>
        </fieldset>

        {mode === 'percent' && (
          <>
            <fieldset className="chip-group">
              <legend className="cds--label">Quick percentages</legend>
              <div className="chip-row">
                {AUTO_SAVE_PERCENT_PRESETS.map((pct) => (
                  <Button
                    key={pct}
                    type="button"
                    kind={parsedPercent === pct ? 'primary' : 'tertiary'}
                    size="sm"
                    disabled={saving}
                    onClick={() => setPercentText(String(pct))}
                  >
                    {pct}%
                  </Button>
                ))}
              </div>
            </fieldset>
            <TextInput
              id="auto-save-percent"
              labelText="Percent of each approved chore/bonus (1–100%)"
              inputMode="numeric"
              placeholder="50"
              value={percentText}
              disabled={saving}
              invalid={percentText.trim() !== '' && !percentValid}
              invalidText="Enter a whole number from 1 to 100."
              onChange={(e) => setPercentText(e.target.value)}
            />
          </>
        )}

        {mode === 'keep_spendable' && (
          <>
            <fieldset className="chip-group">
              <legend className="cds--label">Spendable cushion</legend>
              <div className="chip-row">
                {AUTO_SAVE_KEEP_PRESETS_CENTS.map((cents) => (
                  <Button
                    key={cents}
                    type="button"
                    kind={parsedKeepCents === cents ? 'primary' : 'tertiary'}
                    size="sm"
                    disabled={saving}
                    onClick={() => setKeepText((cents / 100).toFixed(2))}
                  >
                    {formatDollars(cents)}
                  </Button>
                ))}
              </div>
            </fieldset>
            <TextInput
              id="auto-save-keep"
              labelText="Keep up to this much in Spendable ($)"
              inputMode="decimal"
              placeholder="2.00"
              value={keepText}
              disabled={saving}
              invalid={keepText.trim() !== '' && !keepValid}
              invalidText="Enter an amount from $0.00 to $1,000.00."
              onChange={(e) => setKeepText(e.target.value)}
            />
          </>
        )}

        {candidateConfig && candidateConfig.mode !== 'off' && (
          <div className="invest-preview-box" aria-live="polite">
            <div className="invest-preview-row">
              <span>Example: next $1.00 chore approved</span>
              <strong>+{formatDollars(sampleSweepCents)} to Savings</strong>
            </div>
            <p className="chore-meta">
              {candidateConfig.mode === 'percent'
                ? `Moves ${candidateConfig.value}% of each approved chore or bonus straight into Savings automatically.`
                : `Whenever a chore or bonus is approved, keeps up to ${formatDollars(candidateConfig.value)} available in Spendable and sweeps the rest into Savings.`}
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}
