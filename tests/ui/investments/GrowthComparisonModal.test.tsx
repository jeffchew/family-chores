// Tests for GrowthComparisonModal.tsx (ADR 0034, ADR 0035): the "See how your money can grow" modal.
// The modal is pure: no network. The figures below are worked out by hand from the rules in the
// modal's own copy (Savings pays 1% a week; Time Vaults pay +4% / +10% / +35% over 14 / 30 / 90 days).
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { GrowthComparisonModal } from '../../../src/web/views/investments/GrowthComparisonModal';

function renderModal(onClose = vi.fn()) {
  render(<GrowthComparisonModal onClose={onClose} />);
  return { onClose, user: userEvent.setup() };
}

/** The comparison row for a strategy, found by its visible name. */
function rowOf(label: string): HTMLElement {
  const row = screen.getByText(label, { selector: '.growth-row-title' }).closest('.growth-row');
  if (!(row instanceof HTMLElement)) throw new Error(`No comparison row named ${label}`);
  return row;
}

/** The "ending balance" and "earned" figures of a row, e.g. ['$10.40', '+$0.40']. */
function figuresOf(label: string): [string, string] {
  const row = rowOf(label);
  const ending = row.querySelector('.growth-row-ending')?.textContent;
  const earned = row.querySelector('.growth-row-figures .cds--tag')?.textContent;
  if (ending == null || earned == null) throw new Error(`${label} has no figures`);
  return [ending, earned];
}

function startingAmount(label: string): HTMLElement {
  return screen.getByRole('button', { name: label });
}

describe('GrowthComparisonModal', () => {
  it('starts at $10.00 over 1 year with re-investing on', () => {
    renderModal();
    expect(startingAmount('$10.00').getAttribute('aria-pressed')).toBe('true');
    for (const other of ['$5.00', '$20.00', '$50.00', '$100.00']) {
      expect(startingAmount(other).getAttribute('aria-pressed')).toBe('false');
    }
    expect(screen.getByRole('tab', { name: '1 year' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
  });

  it('lists Spendable, Savings and the three Time Vaults, with Spendable never growing', () => {
    renderModal();
    for (const label of [
      'Spendable',
      'Savings',
      '14-day Vaults',
      '30-day Vaults',
      '90-day Vaults',
    ]) {
      expect(rowOf(label)).toBeTruthy();
    }
    expect(figuresOf('Spendable')).toEqual(['$10.00', '+$0.00']);
    // Only money that was earned is shown as a gain.
    expect(rowOf('Spendable').querySelector('.cds--tag--gray')).toBeTruthy();
    expect(rowOf('Savings').querySelector('.cds--tag--green')).toBeTruthy();
    expect(rowOf('Spendable').querySelector('.growth-bar-track')).toBeTruthy();
  });

  it('shows the amount picked as the starting balance everywhere it is used', async () => {
    const { user } = renderModal();
    await user.click(startingAmount('$50.00'));
    expect(startingAmount('$50.00').getAttribute('aria-pressed')).toBe('true');
    expect(startingAmount('$10.00').getAttribute('aria-pressed')).toBe('false');
    expect(figuresOf('Spendable')).toEqual(['$50.00', '+$0.00']);
    expect(screen.getByText(/Your starting \$50\.00/)).toBeTruthy();
  });

  describe('keeping payouts, over 30 days, from $10.00', () => {
    async function keepPayoutsFor30Days() {
      const view = renderModal();
      await view.user.click(screen.getByRole('tab', { name: '30 days' }));
      await view.user.click(screen.getByRole('switch'));
      return view;
    }

    it('pays Savings 1% of $10.00 for each of the 4 weeks', async () => {
      await keepPayoutsFor30Days();
      expect(figuresOf('Savings')).toEqual(['$10.40', '+$0.40']);
      expect(rowOf('Savings').textContent).toContain('4 payouts');
    });

    it('pays each Time Vault its bonus once per whole term that fits', async () => {
      await keepPayoutsFor30Days();
      // 14 days fits twice at +4% ($0.40 each); 30 days fits once at +10%.
      expect(figuresOf('14-day Vaults')).toEqual(['$10.80', '+$0.80']);
      expect(figuresOf('30-day Vaults')).toEqual(['$11.00', '+$1.00']);
    });

    it('shows a 90-day Vault as maturing later, with no figures', async () => {
      await keepPayoutsFor30Days();
      const row = rowOf('90-day Vaults');
      expect(row.textContent).toContain('Matures at 90 days');
      expect(row.querySelector('.growth-row-ending')).toBeNull();
      expect(row.querySelector('.growth-bar-track')).toBeNull();
    });

    it('names Savings and the best Time Vault that fits in the summary', async () => {
      await keepPayoutsFor30Days();
      const summary = document.querySelector('.growth-summary-copy') as HTMLElement;
      expect(within(summary).getByText('$10.40')).toBeTruthy();
      expect(within(summary).getByText('30-day Vaults')).toBeTruthy();
      expect(within(summary).getByText('$11.00')).toBeTruthy();
      expect(summary.textContent).toContain('(+$1.00 free)');
    });

    it('says only the starting amount is reinvested and the bonuses are pocketed', async () => {
      await keepPayoutsFor30Days();
      expect(screen.getByText(/only re-invests your original \$10\.00/)).toBeTruthy();
    });
  });

  it('lets the 90-day Vault pay out once the timeframe reaches 90 days', async () => {
    const { user } = renderModal();
    await user.click(screen.getByRole('tab', { name: '90 days' }));
    await user.click(screen.getByRole('switch'));
    // One 90-day term at +35% of $10.00.
    expect(figuresOf('90-day Vaults')).toEqual(['$13.50', '+$3.50']);
    expect(rowOf('90-day Vaults').textContent).not.toContain('Matures at 90 days');
    // A single payout is not described as a count of payouts.
    expect(rowOf('90-day Vaults').textContent).not.toContain('payouts');
    expect(rowOf('Spendable').textContent).not.toContain('payouts');
    // The best vault is now the 90-day one.
    const summary = document.querySelector('.growth-summary-copy') as HTMLElement;
    expect(within(summary).getByText('90-day Vaults')).toBeTruthy();
  });

  it('keeping payouts over a year adds 52 weeks of the same 1% Savings payout', async () => {
    const { user } = renderModal();
    await user.click(screen.getByRole('switch'));
    expect(figuresOf('Savings')).toEqual(['$15.20', '+$5.20']);
  });

  it('earns more from Savings when payouts are re-invested than when they are kept', async () => {
    const { user } = renderModal();
    const dollars = (text: string) => Number(text.replace(/[^0-9.]/g, ''));
    const reinvested = dollars(figuresOf('Savings')[0]);
    await user.click(screen.getByRole('switch'));
    const kept = dollars(figuresOf('Savings')[0]);
    expect(reinvested).toBeGreaterThan(kept);
    expect(kept).toBe(15.2);
  });

  it('turns re-investing back on', async () => {
    const { user } = renderModal();
    await user.click(screen.getByRole('switch'));
    await user.click(screen.getByRole('switch'));
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/adds every weekly interest payout/)).toBeTruthy();
  });

  it('asks the parent screen to close when the modal is dismissed', async () => {
    const { user, onClose } = renderModal();
    await user.click(screen.getByRole('button', { name: /close/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
