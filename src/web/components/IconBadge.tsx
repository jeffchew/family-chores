// Draws a chore's or reward's icon from its stored key. Permanent.
// Why it exists: the chore list, the kid's list, the reward lists and the pickers all show the same
// icon, so the lookup and the "draw nothing when there is no icon" rule live in one place
// (ADR 0009). It was called ChoreIcon until rewards started using it too.
// Run by: Chores.tsx, MyChores.tsx, Rewards.tsx and Shop.tsx. The icon is decoration next to the
// name, so it is hidden from screen readers.

import type { ReactElement } from 'react';
import { iconChoice } from '../lib/icons';

/**
 * Returns the Carbon icon element for a stored key, or `undefined` when empty/unknown.
 * Lets callers passing `titleMedia` look up the icon once instead of checking `iconChoice`
 * separately before mounting `<IconBadge />`.
 */
export function iconBadge(iconKey: string | null | undefined, size = 24): ReactElement | undefined {
  const choice = iconChoice(iconKey);
  if (!choice) return undefined;
  return <choice.Icon size={size} aria-hidden />;
}

/** The Carbon icon for a stored key, or nothing when the key is empty or unknown. */
export function IconBadge({ iconKey, size = 24 }: { iconKey: string | null; size?: number }) {
  return iconBadge(iconKey, size) ?? null;
}
