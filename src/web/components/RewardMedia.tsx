// Renders a reward's attached photo when set, or falls back cleanly to its Carbon icon (ADR 0044).
// Permanent.
// Why it exists: reward photos replace Carbon icons across the parent catalog, kid shop, Savings
// Goals, Home, and parent history. Centralizing the URL lookup, offline/broken-image fallback, and
// thumbnail sizing ensures every screen behaves identically.
// Run by: Rewards.tsx, Shop.tsx, homeCards.tsx, ParentHistory.tsx, GoalSetDialog.tsx, GoalPane.tsx, and
// KidHomeGoalCard.tsx.

import { useState } from 'react';
import { rewardImageUrl } from '../api';
import { IconBadge } from './IconBadge';
import { iconChoice } from '../lib/icons';

export type RewardMediaSize = 'sm' | 'md' | 'lg' | 'xl';

const FALLBACK_ICON_PX: Record<RewardMediaSize, number> = {
  sm: 20,
  md: 24,
  lg: 28,
  xl: 32,
};

/** True when a reward has an attached photo (not just a Carbon icon). */
export function hasRewardPhoto(imageVersion?: number | null): boolean {
  return imageVersion !== null && imageVersion !== undefined;
}

/**
 * True when a reward has either an attached photo or a known Carbon icon to display. Used before
 * passing `titleMedia` to Carbon `Card.Title` so cards with neither render no empty spacer.
 */
export function hasRewardMedia(
  icon: string | null | undefined,
  imageVersion?: number | null,
): boolean {
  return (
    (imageVersion !== null && imageVersion !== undefined) || iconChoice(icon ?? null) !== undefined
  );
}

/**
 * Displays a reward's square thumbnail photo when `imageVersion` is set, falling back to its
 * Carbon icon if there is no photo or if the image fails to load (for example while offline).
 * Decorative because the reward title sits beside it, so `alt=""`.
 */
export function RewardMedia({
  rewardId,
  icon,
  imageVersion,
  size = 'md',
}: {
  rewardId: number;
  icon: string | null;
  imageVersion?: number | null;
  size?: RewardMediaSize;
}) {
  const url = rewardImageUrl(rewardId, imageVersion);
  // Keyed by URL so a replaced photo (new ?v=) gets a fresh load attempt immediately.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (url !== null && failedUrl !== url) {
    return (
      <span className={`reward-media reward-media-size-${size}`}>
        <img
          className="reward-media-img"
          src={url}
          alt=""
          loading="lazy"
          onError={() => setFailedUrl(url)}
        />
      </span>
    );
  }
  return <IconBadge iconKey={icon} size={FALLBACK_ICON_PX[size]} />;
}
