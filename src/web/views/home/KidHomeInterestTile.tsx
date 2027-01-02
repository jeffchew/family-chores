// The interest ready to claim tile on kid Home (ADR 0035). Permanent.
//
// Why it exists: weekly Savings interest is ready to redeem as soon as Sunday ends. Showing this
// banner on Home makes it impossible for kids to miss, rather than relying solely on the "(1)"
// badge in the Investments tab title. Ready-to-claim cents and weeks come from KidScreens'
// balance payload so Home never issues an extra /savings fetch or D1 ledger scan.
import { useState } from 'react';
import { Gift } from '@carbon/icons-react';
import { Button, InlineNotification, Tile } from '@carbon/react';
import { ApiError, redeemSavingsInterest } from '../../api';
import { formatDollars } from '../../lib/format';
import { playSound, RANDOM_SOUND } from '../../lib/sounds';

export interface KidHomeInterestTileProps {
  previewId?: number;
  unclaimedInterestCents: number;
  unclaimedWeeksCount: number;
  onClaimed?: () => void;
}

export function KidHomeInterestTile({
  previewId,
  unclaimedInterestCents,
  unclaimedWeeksCount,
  onClaimed,
}: KidHomeInterestTileProps) {
  const [redeeming, setRedeeming] = useState(false);
  const [claimedMsg, setClaimedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cleared, setCleared] = useState(false);
  const [prevCents, setPrevCents] = useState(unclaimedInterestCents);

  // Once the parent balance refresh confirms 0 unclaimed cents, release the local hide flag so a
  // future week's payout can show without remounting.
  if (prevCents !== unclaimedInterestCents) {
    setPrevCents(unclaimedInterestCents);
    if (unclaimedInterestCents <= 0) {
      setCleared(false);
    }
  }

  const handleRedeem = () => {
    if (redeeming) return;
    setRedeeming(true);
    setError(null);
    redeemSavingsInterest(previewId)
      .then((res) => {
        playSound(RANDOM_SOUND);
        const weeksLabel = res.weeksCount === 1 ? '1 week' : `${res.weeksCount} weeks`;
        setClaimedMsg(
          `Redeemed ${formatDollars(res.redeemedCents)} in weekly interest (${weeksLabel}) straight into your Savings!`,
        );
        setCleared(true);
        onClaimed?.();
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.code === 'nothing_to_redeem') {
          setError('Your weekly interest was already redeemed.');
          setCleared(true);
          onClaimed?.();
        } else {
          setError('Could not redeem your interest right now. Try again.');
        }
      })
      .finally(() => setRedeeming(false));
  };

  const hasClaimable = unclaimedInterestCents > 0 && !cleared;
  const weeksCount = Math.max(1, unclaimedWeeksCount);

  if (!hasClaimable && !claimedMsg && !error) return null;

  return (
    <div className="home-savings-claim-tile">
      {claimedMsg && (
        <InlineNotification
          kind="success"
          lowContrast
          title={claimedMsg}
          onClose={() => {
            setClaimedMsg(null);
            return false;
          }}
        />
      )}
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
      {hasClaimable && (
        <Tile className="savings-claim-banner" role="status">
          <div className="invest-redeemed-copy">
            <strong>{formatDollars(unclaimedInterestCents)} in weekly interest is ready!</strong>
            <span>
              Earned across {weeksCount} {weeksCount === 1 ? 'completed week' : 'completed weeks'}.
              Tap below to add it straight into your Savings so it earns even more next week.
            </span>
          </div>
          <div className="invest-redeemed-actions">
            <Button
              kind="primary"
              size="md"
              renderIcon={Gift}
              disabled={redeeming}
              onClick={handleRedeem}
            >
              {redeeming
                ? 'Redeeming...'
                : `Redeem ${formatDollars(unclaimedInterestCents)} interest`}
            </Button>
          </div>
        </Tile>
      )}
    </div>
  );
}
