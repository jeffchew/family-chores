// The icon grid in the Add and Edit side panels. Permanent.
// Why it exists: chores and rewards both let a parent pick an optional icon (ADR 0009). One
// component keeps the two panels identical and the picker code in one place.
// Run by: ChorePanel.tsx and RewardPanel.tsx. The parent owns the chosen key, so this component
// only shows the grid and reports clicks.

import { IconButton } from '@carbon/react';
import { ICON_CHOICES } from '../lib/icons';

interface Props {
  // The stored key of the chosen icon, or null for none.
  value: string | null;
  onChange: (key: string | null) => void;
}

/** A labelled grid of icon buttons. Picking the chosen icon again clears it. */
export function IconPicker({ value, onChange }: Props) {
  return (
    <fieldset className="chip-group">
      <legend className="cds--label">Icon (optional)</legend>
      <div className="icon-grid">
        {ICON_CHOICES.map(({ key, label, Icon }) => (
          <IconButton
            key={key}
            label={label}
            kind="ghost"
            size="md"
            align="bottom"
            isSelected={value === key}
            aria-pressed={value === key}
            // Picking the chosen icon again clears it, so there is no separate clear button.
            onClick={() => onChange(value === key ? null : key)}
          >
            <Icon size={20} />
          </IconButton>
        ))}
      </div>
    </fieldset>
  );
}
