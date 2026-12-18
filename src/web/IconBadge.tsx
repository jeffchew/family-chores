// Draws a chore's or reward's icon from its stored key. Permanent.
// Why it exists: the chore list, the kid's list, the reward lists and the pickers all show the same
// icon, so the lookup and the "draw nothing when there is no icon" rule live in one place
// (ADR 0009). It was called ChoreIcon until rewards started using it too.
// Run by: Chores.tsx, MyChores.tsx, Rewards.tsx and Shop.tsx. The icon is decoration next to the
// name, so it is hidden from screen readers.

import { iconChoice } from './icons';

/** The Carbon icon for a stored key, or nothing when the key is empty or unknown. */
export function IconBadge({ iconKey, size = 24 }: { iconKey: string | null; size?: number }) {
  const choice = iconChoice(iconKey);
  if (!choice) return null;
  return <choice.Icon size={size} aria-hidden />;
}
