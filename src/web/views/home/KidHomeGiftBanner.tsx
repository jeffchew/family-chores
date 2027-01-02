// Dismissible notification banner(s) on kid Home for parent-gifted Time Vaults (ADR 0045). Permanent.
//
// Why it exists: when a parent gifts a kid a Time Vault, the kid may not have push notifications
// enabled or may open the app directly on Home. Showing a celebratory banner at the top of Kid
// Home makes the gift impossible to miss, offers a one-tap shortcut to Investments -> Time vaults,
// and lets the kid dismiss it once they have seen it (persisted server-side via gift_dismissed_at).
// Run by: KidHome.tsx, sourced directly from GET /api/me/home (or the View-as-kid twin) so
// Home never issues an extra fetch.
import { useState } from 'react';
import { Gift } from '@carbon/icons-react';
import { Button, InlineNotification, Tag, Tile } from '@carbon/react';
import { ApiError, dismissGiftedInvestment, type HomeGiftedVault } from '../../api';
import { formatDollars } from '../../lib/format';

export interface KidHomeGiftBannerProps {
  previewId?: number;
  gifts: readonly HomeGiftedVault[];
  onDismissed?: () => void;
  onOpenVaults?: () => void;
}

export function KidHomeGiftBanner({
  previewId,
  gifts,
  onDismissed,
  onOpenVaults,
}: KidHomeGiftBannerProps) {
  const [dismissingIds, setDismissingIds] = useState<ReadonlySet<number>>(new Set());
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const visible = gifts.filter((g) => !dismissedIds.has(g.id));
  if (visible.length === 0 && !error) return null;

  const handleDismiss = (investmentId: number) => {
    if (dismissingIds.has(investmentId)) return;
    setDismissingIds((prev) => new Set(prev).add(investmentId));
    setError(null);
    dismissGiftedInvestment(investmentId, previewId)
      .then(() => {
        setDismissedIds((prev) => new Set(prev).add(investmentId));
        onDismissed?.();
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.code === 'not_found') {
          setDismissedIds((prev) => new Set(prev).add(investmentId));
          onDismissed?.();
        } else {
          setError('Could not dismiss that gift notice right now. Try again.');
        }
      })
      .finally(() => {
        setDismissingIds((prev) => {
          const next = new Set(prev);
          next.delete(investmentId);
          return next;
        });
      });
  };

  return (
    <div className="home-gift-vault-banners">
      {error && (
        <InlineNotification
          kind="error"
          lowContrast
          title={error}
          onClose={() => {
            setError(null);
            return false;
          }}
        />
      )}
      {visible.map((gift) => {
        const busy = dismissingIds.has(gift.id);
        return (
          <Tile key={gift.id} className="gift-vault-banner" role="status">
            <div className="invest-redeemed-copy">
              <div className="gift-vault-banner-head">
                <Tag size="sm" type="purple" renderIcon={Gift}>
                  Gift
                </Tag>
                <strong>
                  {gift.giftedByName} gifted you a {formatDollars(gift.principalCents)} Time Vault!
                </strong>
              </div>
              <span>
                {gift.durationDays}-day Time Vault &middot; Grows to{' '}
                {formatDollars(gift.maturityCents)} (+{formatDollars(gift.bonusCents)} bonus)
              </span>
              {gift.giftNote && <span className="chore-meta">&ldquo;{gift.giftNote}&rdquo;</span>}
            </div>
            <div className="invest-redeemed-actions">
              {onOpenVaults && (
                <Button kind="primary" size="md" onClick={onOpenVaults}>
                  View in Time vaults
                </Button>
              )}
              <Button
                kind="tertiary"
                size="md"
                disabled={busy}
                onClick={() => handleDismiss(gift.id)}
              >
                {busy ? 'Dismissing...' : 'Dismiss'}
              </Button>
            </div>
          </Tile>
        );
      })}
    </div>
  );
}
