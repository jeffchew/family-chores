// Pure unit tests for the Investments "How money grows" comparison calculator. Permanent.
//
// Why this exists: proves the interactive GrowthComparisonModal displays exact Spendable, Savings
// (1%/wk with integer-cent flooring and $500 interest cap), and Time Vault (+4%/+10%/+35% packed
// into $5/$10/$20/$50 presets up to 10 active vaults) numbers across every timeframe and toggle.
import { describe, expect, it } from 'vitest';
import { computeGrowthComparison } from '../../src/web/lib/growthComparison';

function rowById(
  comparison: ReturnType<typeof computeGrowthComparison>,
  id: 'spendable' | 'savings' | 'vault_14' | 'vault_30' | 'vault_90',
) {
  const row = comparison.rows.find((r) => r.id === id);
  if (!row) throw new Error(`Missing row ${id}`);
  return row;
}

describe('computeGrowthComparison', () => {
  it('matches exact 1-year $10.00 outcomes with compounding on and off', () => {
    const compounded = computeGrowthComparison(1000, '1y', true);
    expect(rowById(compounded, 'spendable')).toMatchObject({
      endingCents: 1000,
      earnedCents: 0,
    });
    expect(rowById(compounded, 'savings')).toMatchObject({
      endingCents: 1645,
      earnedCents: 645,
      cycles: 52,
    });
    expect(rowById(compounded, 'vault_14')).toMatchObject({
      endingCents: 2400,
      earnedCents: 1400,
      cycles: 26,
    });
    expect(rowById(compounded, 'vault_30')).toMatchObject({
      endingCents: 2750,
      earnedCents: 1750,
      cycles: 12,
    });
    expect(rowById(compounded, 'vault_90')).toMatchObject({
      endingCents: 2925,
      earnedCents: 1925,
      cycles: 4,
    });
    expect(compounded.maxEndingCents).toBe(2925);

    const simple = computeGrowthComparison(1000, '1y', false);
    expect(rowById(simple, 'savings')).toMatchObject({ endingCents: 1520, earnedCents: 520 });
    expect(rowById(simple, 'vault_14')).toMatchObject({ endingCents: 2040, earnedCents: 1040 });
    expect(rowById(simple, 'vault_30')).toMatchObject({ endingCents: 2200, earnedCents: 1200 });
    expect(rowById(simple, 'vault_90')).toMatchObject({ endingCents: 2400, earnedCents: 1400 });
  });

  it('matches exact 1-year $20.00 and $100.00 compounded outcomes', () => {
    const twenty = computeGrowthComparison(2000, '1y', true);
    expect(rowById(twenty, 'savings').endingCents).toBe(3324);
    expect(rowById(twenty, 'vault_14').endingCents).toBe(5120);
    expect(rowById(twenty, 'vault_30').endingCents).toBe(5800);
    expect(rowById(twenty, 'vault_90').endingCents).toBe(6375);

    const hundred = computeGrowthComparison(10_000, '1y', true);
    expect(rowById(hundred, 'savings').endingCents).toBe(16_749);
    expect(rowById(hundred, 'vault_14').endingCents).toBe(27_360);
    expect(rowById(hundred, 'vault_30').endingCents).toBe(31_050);
    expect(rowById(hundred, 'vault_90').endingCents).toBe(33_100);
  });

  it('marks 90-day Time Vaults as locked beyond the 30-day timeframe', () => {
    const month = computeGrowthComparison(2000, '30d', true);
    expect(rowById(month, 'savings')).toMatchObject({
      endingCents: 2080,
      earnedCents: 80,
      cycles: 4,
      lockedBeyondTimeframe: false,
    });
    expect(rowById(month, 'vault_14')).toMatchObject({
      endingCents: 2160,
      earnedCents: 160,
      cycles: 2,
      lockedBeyondTimeframe: false,
    });
    expect(rowById(month, 'vault_30')).toMatchObject({
      endingCents: 2200,
      earnedCents: 200,
      cycles: 1,
      lockedBeyondTimeframe: false,
    });
    expect(rowById(month, 'vault_90')).toMatchObject({
      endingCents: 2000,
      earnedCents: 0,
      cycles: 0,
      lockedBeyondTimeframe: true,
    });
    expect(month.maxEndingCents).toBe(2200);
  });

  it('enforces the $500 Savings balance cap and 10x$50 Time Vault cap at high balances', () => {
    const capped = computeGrowthComparison(50_000, '1y', true);
    // $500 cap -> $5.00/wk max * 52 = $260.00 interest
    expect(rowById(capped, 'savings')).toMatchObject({
      endingCents: 76_000,
      earnedCents: 26_000,
    });
    // 10 active $50 vaults max -> $500 invested per cycle -> +$175 * 4 = +$700
    expect(rowById(capped, 'vault_90')).toMatchObject({
      endingCents: 120_000,
      earnedCents: 70_000,
    });
  });
});
