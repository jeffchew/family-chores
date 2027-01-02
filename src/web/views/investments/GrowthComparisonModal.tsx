// Interactive "See how your money can grow" comparison modal (ADR 0034, ADR 0035). Permanent.
//
// Why it exists: lets kids tap a starting amount ($5–$100), timeframe (30d / 90d / 1y), and
// compounding switch to visually compare Spendable (0%), Savings (1%/week), and Time Vaults
// (14d +4%, 30d +10%, 90d +35%) using the exact app math.
// Run by: KidScreens.tsx when the header "How money grows" CTA is tapped on the Investments tab.

import { useMemo, useState } from 'react';
import { Button, ContentSwitcher, Modal, Switch, Tag, Toggle } from '@carbon/react';
import { formatDollars } from '../../lib/format';
import {
  computeGrowthComparison,
  GROWTH_AMOUNT_PRESETS_CENTS,
  GROWTH_TIMEFRAMES,
  type GrowthTimeframeId,
} from '../../lib/growthComparison';

interface GrowthComparisonModalProps {
  onClose: () => void;
}

export function GrowthComparisonModal({ onClose }: GrowthComparisonModalProps) {
  const [startingCents, setStartingCents] = useState<number>(1000);
  const [timeframeId, setTimeframeId] = useState<GrowthTimeframeId>('1y');
  const [compound, setCompound] = useState<boolean>(true);

  const comparison = useMemo(
    () => computeGrowthComparison(startingCents, timeframeId, compound),
    [startingCents, timeframeId, compound],
  );

  const savingsRow = comparison.rows.find((row) => row.id === 'savings');
  const topVaultRow = comparison.rows
    .filter((row) => row.id.startsWith('vault_') && !row.lockedBeyondTimeframe)
    .reduce(
      (best, row) => (!best || row.endingCents > best.endingCents ? row : best),
      null as (typeof comparison.rows)[number] | null,
    );

  const selectedTimeframeIndex = Math.max(
    0,
    GROWTH_TIMEFRAMES.findIndex((tf) => tf.id === timeframeId),
  );

  return (
    <Modal
      open
      passiveModal
      size="md"
      modalHeading="See how your money can grow"
      onRequestClose={onClose}
    >
      <div className="invest-modal-body growth-modal-body">
        <p className="chore-meta">
          Pick a starting amount and timeframe to compare keeping money in Spendable, Savings, or
          Time Vaults.
        </p>

        <fieldset className="invest-preset-group">
          <legend className="cds--label">Starting amount</legend>
          <div className="growth-preset-grid">
            {GROWTH_AMOUNT_PRESETS_CENTS.map((cents) => {
              const selected = startingCents === cents;
              return (
                <Button
                  key={cents}
                  type="button"
                  kind={selected ? 'primary' : 'tertiary'}
                  size="sm"
                  aria-pressed={selected}
                  onClick={() => setStartingCents(cents)}
                >
                  {formatDollars(cents)}
                </Button>
              );
            })}
          </div>
        </fieldset>

        <div className="growth-controls-row">
          <div className="growth-timeframe-field">
            <span className="cds--label" id="growth-timeframe-label">
              Timeframe
            </span>
            <ContentSwitcher
              size="sm"
              selectedIndex={selectedTimeframeIndex}
              aria-labelledby="growth-timeframe-label"
              onChange={({ index }) => {
                const next = GROWTH_TIMEFRAMES[index ?? 2];
                if (next) setTimeframeId(next.id);
              }}
            >
              {GROWTH_TIMEFRAMES.map((tf) => (
                <Switch key={tf.id} name={tf.id} text={tf.label} />
              ))}
            </ContentSwitcher>
          </div>

          <div className="growth-toggle-field">
            <Toggle
              id="growth-compound-toggle"
              size="sm"
              labelText="Re-invest interest & bonuses"
              labelA="Keep payouts"
              labelB="Re-invest"
              toggled={compound}
              onToggle={(checked) => setCompound(checked)}
            />
          </div>
        </div>

        <p className="chore-meta">
          {compound
            ? 'Re-investing adds every weekly interest payout and Time Vault bonus back in so your earnings earn even more.'
            : `Keeping payouts only re-invests your original ${formatDollars(startingCents)} and lets you pocket each bonus.`}
        </p>

        <div className="growth-legend" aria-hidden="true">
          <span className="growth-legend-item">
            <span className="growth-swatch growth-swatch-principal" />
            Your starting {formatDollars(startingCents)}
          </span>
          <span className="growth-legend-item">
            <span className="growth-swatch growth-swatch-earned" />
            Free interest / bonus
          </span>
        </div>

        <div className="growth-list">
          {comparison.rows.map((row) => {
            const principalPct = row.lockedBeyondTimeframe
              ? 0
              : Math.min(100, (row.startingCents / comparison.maxEndingCents) * 100);
            const earnedPct = row.lockedBeyondTimeframe
              ? 0
              : Math.max(
                  0,
                  Math.min(100 - principalPct, (row.earnedCents / comparison.maxEndingCents) * 100),
                );

            return (
              <div
                key={row.id}
                className={
                  row.lockedBeyondTimeframe ? 'growth-row growth-row-locked' : 'growth-row'
                }
              >
                <div className="growth-row-head">
                  <div className="growth-row-title-group">
                    <span className="growth-row-title">{row.label}</span>
                    <span className="growth-row-meta">
                      {row.rateLabel} · {row.accessLabel}
                      {row.cycles > 1 ? ` · ${row.cycles} payouts` : ''}
                    </span>
                  </div>
                  <div className="growth-row-figures">
                    {row.lockedBeyondTimeframe ? (
                      <Tag size="sm" type="warm-gray">
                        Matures at 90 days
                      </Tag>
                    ) : (
                      <>
                        <strong className="growth-row-ending">
                          {formatDollars(row.endingCents)}
                        </strong>
                        <Tag size="sm" type={row.earnedCents > 0 ? 'green' : 'gray'}>
                          +{formatDollars(row.earnedCents)}
                        </Tag>
                      </>
                    )}
                  </div>
                </div>

                {!row.lockedBeyondTimeframe && (
                  <div className="growth-bar-track" aria-hidden="true">
                    <div
                      className="growth-bar-principal"
                      style={{ width: `${principalPct.toFixed(2)}%` }}
                    />
                    {row.earnedCents > 0 && (
                      <div
                        className={
                          row.id === 'savings'
                            ? 'growth-bar-earned growth-bar-savings'
                            : 'growth-bar-earned'
                        }
                        style={{ width: `${earnedPct.toFixed(2)}%` }}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {savingsRow && topVaultRow && (
          <div className="invest-preview-box growth-summary-box">
            <p className="growth-summary-copy">
              With <strong>{formatDollars(startingCents)}</strong> over{' '}
              <strong>{comparison.timeframe.label}</strong>, <strong>Savings</strong> grows to{' '}
              <strong>{formatDollars(savingsRow.endingCents)}</strong> (+
              {formatDollars(savingsRow.earnedCents)}) with no lock-in, and{' '}
              <strong>{topVaultRow.label}</strong> can grow it to{' '}
              <strong>{formatDollars(topVaultRow.endingCents)}</strong> (+
              {formatDollars(topVaultRow.earnedCents)} free)!
            </p>
            <p className="chore-meta">
              Savings pays 1% per completed Mon–Sun week on up to $500.00. Time Vaults use $5, $10,
              $20, and $50 presets (up to 10 active); cancelling early returns your original money
              with no bonus.
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}
