// Tests for the dialog that opens a Time Vault (src/web/views/BuyInvestmentModal.tsx), rendered in
// happy-dom (ADR 0039). Only the network call is replaced. Opening a vault locks real money, so
// these tests protect: the amount, term and funding source sent are the ones shown, the payout and
// date preview, the starting choices (including the Re-invest shortcut), the cap of active vaults,
// and the idempotency key (kept across a retry that may have gone through, replaced after a
// definite refusal or any change of choice).
import { render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuyInvestmentResponse } from '../../../src/web/api';
import { formatMaturityDateTime } from '../../../src/web/lib/investments';
import { openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({ buyInvestment: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  buyInvestment: mocks.buyInvestment,
}));

import { ApiError } from '../../../src/web/api';
import { BuyInvestmentModal } from '../../../src/web/views/investments/BuyInvestmentModal';

type Props = React.ComponentProps<typeof BuyInvestmentModal>;

const onClose = vi.fn();
const onDone = vi.fn();

function show(over: Partial<Props> = {}) {
  render(<BuyInvestmentModal availableCents={3000} onClose={onClose} onDone={onDone} {...over} />);
  return within(openDialog()!);
}

const result: BuyInvestmentResponse = {
  id: 1,
  replay: false,
  source: 'spendable',
  principalCents: 500,
  bonusCents: 50,
  maturityCents: 550,
  maturesAt: 0,
  balanceCents: 0,
  savingsCents: 0,
  investingCents: 0,
};

function body(n = 0) {
  return mocks.buyInvestment.mock.calls[n]![0] as {
    principalCents: number;
    durationDays: number;
    clientId: string;
    source: string;
  };
}

function button(dialog: ReturnType<typeof show>, name: string | RegExp) {
  return dialog.getByRole('button', { name }) as HTMLButtonElement;
}

function row(dialog: ReturnType<typeof show>, label: string | RegExp): string {
  return dialog.getByText(label).parentElement!.textContent ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.buyInvestment.mockResolvedValue(result);
});

describe('BuyInvestmentModal defaults and sending', () => {
  it('starts on the smallest affordable amount, 30 days, from Spendable', async () => {
    const user = userEvent.setup();
    const dialog = show();
    expect(dialog.getByText('Open a Time Vault (CD)')).toBeTruthy();
    expect(
      (dialog.getByRole('radio', { name: /Spendable balance/ }) as HTMLInputElement).checked,
    ).toBe(true);
    expect((dialog.getByLabelText('Duration') as HTMLSelectElement).value).toBe('30');
    expect(row(dialog, 'You invest today (from Spendable)')).toContain('$5.00');
    await user.click(button(dialog, 'Invest $5.00'));
    expect(mocks.buyInvestment).toHaveBeenCalledWith(
      { principalCents: 500, durationDays: 30, clientId: expect.any(String), source: 'spendable' },
      undefined,
    );
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(result));
  });

  it('shows the payout for the amount and term before locking, and sends them', async () => {
    const user = userEvent.setup();
    const dialog = show();
    expect(dialog.getByText('+$0.50 (+10%)')).toBeTruthy();
    expect(row(dialog, 'You get back')).toContain('$5.50');
    await user.click(button(dialog, '$20.00'));
    await user.selectOptions(dialog.getByLabelText('Duration'), '90');
    expect(dialog.getByText('+$7.00 (+35%)')).toBeTruthy();
    expect(row(dialog, 'You get back')).toContain('$27.00');
    expect(row(dialog, 'You invest today (from Spendable)')).toContain('$20.00');
    await user.click(button(dialog, 'Invest $20.00'));
    expect(body()).toMatchObject({ principalCents: 2000, durationDays: 90, source: 'spendable' });
  });

  it('shows the 14 day bonus', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.selectOptions(dialog.getByLabelText('Duration'), '14');
    expect(dialog.getByText('+$0.20 (+4%)')).toBeTruthy();
    await user.click(button(dialog, 'Invest $5.00'));
    expect(body().durationDays).toBe(14);
  });

  it('offers each term with its bonus', () => {
    const dialog = show();
    const options = Array.from(
      (dialog.getByLabelText('Duration') as HTMLSelectElement).options,
    ).map((o) => o.textContent);
    expect(options).toEqual(['14 days (+4%)', '30 days (+10%)', '90 days (+35%)']);
  });

  it('shows the date the vault matures, counted from when the dialog opened', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-19T12:00:00Z'));
    const user = userEvent.setup({ advanceTimers: () => {} });
    const dialog = show();
    const nowSec = Math.floor(Date.now() / 1000);
    expect(row(dialog, 'Matures on')).toContain(formatMaturityDateTime(nowSec + 30 * 86_400));
    await user.selectOptions(dialog.getByLabelText('Duration'), '90');
    expect(row(dialog, 'Matures on')).toContain(formatMaturityDateTime(nowSec + 90 * 86_400));
    await user.selectOptions(dialog.getByLabelText('Duration'), '14');
    expect(row(dialog, 'Matures on')).toContain(formatMaturityDateTime(nowSec + 14 * 86_400));
  });

  it('disables the amounts the funding source cannot cover', () => {
    const dialog = show({ availableCents: 1500 });
    expect(button(dialog, '$5.00').disabled).toBe(false);
    expect(button(dialog, '$10.00').disabled).toBe(false);
    expect(button(dialog, '$20.00').disabled).toBe(true);
    expect(button(dialog, '$50.00').disabled).toBe(true);
  });

  it('names the kid in a parent preview and sends for that kid', async () => {
    const user = userEvent.setup();
    const dialog = show({ preview: { id: 4, displayName: 'Maya', avatarVersion: null } });
    expect(dialog.getByText('Open a Time Vault for Maya')).toBeTruthy();
    await user.click(button(dialog, 'Invest $5.00'));
    expect(mocks.buyInvestment).toHaveBeenCalledWith(expect.anything(), 4);
  });

  it('Cancel closes the dialog without sending', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(button(dialog, 'Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.buyInvestment).not.toHaveBeenCalled();
  });

  it('explains what happens at maturity and on early cancel', () => {
    const dialog = show();
    expect(dialog.getByText(/Starts right away with no parent approval needed/)).toBeTruthy();
    expect(dialog.getByText(/to send \$5\.50 to Spendable or Savings/)).toBeTruthy();
    expect(
      dialog.getByText(/you get your original \$5\.00 back to Spendable with no bonus/),
    ).toBeTruthy();
  });
});

describe('BuyInvestmentModal funding source', () => {
  it('lists both balances', () => {
    const dialog = show({ availableCents: 3000, savingsCents: 1250 });
    expect(dialog.getByText('Spendable balance ($30.00 available)')).toBeTruthy();
    expect(dialog.getByText('Savings account ($12.50)')).toBeTruthy();
  });

  it('pays from Savings when chosen, and says so', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 3000, savingsCents: 1250 });
    await user.click(dialog.getByRole('radio', { name: /Savings account/ }));
    expect(row(dialog, 'You invest today (from Savings)')).toContain('$5.00');
    expect(
      dialog.getByText(/Moving money out of Savings lowers your current-week balance/),
    ).toBeTruthy();
    expect(dialog.queryByText(/If you cancel early/)).toBeNull();
    await user.click(button(dialog, 'Invest $5.00'));
    expect(body()).toMatchObject({ source: 'savings', principalCents: 500 });
  });

  it('moves the amount down to one Savings can cover when the source changes', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 6000, savingsCents: 1200 });
    await user.click(button(dialog, '$50.00'));
    await user.click(dialog.getByRole('radio', { name: /Savings account/ }));
    // Savings (.00) covers $5 and $10, and the modal picks the smallest amount it can cover.
    expect(button(dialog, 'Invest $5.00').disabled).toBe(false);
    expect(button(dialog, '$10.00').disabled).toBe(false);
    expect(button(dialog, '$20.00').disabled).toBe(true);
  });

  it('keeps the amount when the new source can cover it', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 6000, savingsCents: 6000 });
    await user.click(button(dialog, '$20.00'));
    await user.click(dialog.getByRole('radio', { name: /Savings account/ }));
    expect(button(dialog, 'Invest $20.00')).toBeTruthy();
  });

  it('falls back to the smallest amount, which it cannot cover, and blocks the send', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 6000, savingsCents: 100 });
    await user.click(button(dialog, '$50.00'));
    await user.click(dialog.getByRole('radio', { name: /Savings account/ }));
    expect(button(dialog, 'Invest $5.00').disabled).toBe(true);
    await user.click(button(dialog, 'Invest $5.00'));
    expect(mocks.buyInvestment).not.toHaveBeenCalled();
  });

  it('clears an earlier error when the source changes', async () => {
    const user = userEvent.setup();
    mocks.buyInvestment.mockRejectedValue(new ApiError(409, 'insufficient'));
    const dialog = show({ availableCents: 3000, savingsCents: 3000 });
    await user.click(button(dialog, 'Invest $5.00'));
    await dialog.findByText(/You do not have enough/);
    await user.click(dialog.getByRole('radio', { name: /Savings account/ }));
    expect(dialog.queryByText(/You do not have enough/)).toBeNull();
  });
});

describe('BuyInvestmentModal starting choices', () => {
  it.each([
    ['Spendable has enough', { availableCents: 600, savingsCents: 9000 }, 'spendable'],
    ['only Savings has enough', { availableCents: 100, savingsCents: 600 }, 'savings'],
    ['neither has enough', { availableCents: 100, savingsCents: 200 }, 'spendable'],
    [
      'Savings is asked for and has enough',
      { availableCents: 3000, savingsCents: 600, initialSource: 'savings' as const },
      'savings',
    ],
    [
      'Savings is asked for but cannot cover the smallest amount',
      { availableCents: 3000, savingsCents: 100, initialSource: 'savings' as const },
      'spendable',
    ],
    [
      'Spendable is asked for and has enough',
      { availableCents: 600, savingsCents: 9000, initialSource: 'spendable' as const },
      'spendable',
    ],
    [
      'Spendable is asked for but cannot cover the smallest amount',
      { availableCents: 100, savingsCents: 9000, initialSource: 'spendable' as const },
      'savings',
    ],
    [
      'Savings is asked for and neither has enough',
      { availableCents: 100, savingsCents: 200, initialSource: 'savings' as const },
      'savings',
    ],
    [
      'exactly the smallest amount is in Spendable',
      { availableCents: 500, savingsCents: 0 },
      'spendable',
    ],
    [
      'exactly the smallest amount is in Savings',
      { availableCents: 0, savingsCents: 500 },
      'savings',
    ],
  ])('pays from the right place when %s', (_name, props, expected) => {
    const dialog = show(props);
    const checked = (id: RegExp) =>
      (dialog.getByRole('radio', { name: id }) as HTMLInputElement).checked;
    expect(checked(/Spendable balance/)).toBe(expected === 'spendable');
    expect(checked(/Savings account/)).toBe(expected === 'savings');
  });

  it('treats Savings as empty when it is not given', () => {
    const dialog = show({ availableCents: 0 });
    expect(dialog.getByText('Savings account ($0.00)')).toBeTruthy();
  });

  it.each([
    ['an offered amount it can afford', 2000, 'Invest $20.00'],
    ['an amount that is not offered', 700, 'Invest $5.00'],
    ['an amount it cannot afford', 5000, 'Invest $5.00'],
    ['exactly what it can afford', 3000, 'Invest $5.00'],
  ])('Re-invest with %s', (_name, initialPrincipalCents, expected) => {
    const dialog = show({ availableCents: 3000, initialPrincipalCents });
    expect(button(dialog, expected)).toBeTruthy();
  });

  it('Re-invest keeps an amount that equals what Spendable holds', () => {
    const dialog = show({ availableCents: 2000, initialPrincipalCents: 2000 });
    expect(button(dialog, 'Invest $20.00')).toBeTruthy();
  });

  it('Re-invest measures the amount against Savings when it starts from Savings', () => {
    const dialog = show({
      availableCents: 9000,
      savingsCents: 1000,
      initialSource: 'savings',
      initialPrincipalCents: 2000,
    });
    expect(button(dialog, 'Invest $5.00')).toBeTruthy();
  });

  it.each([
    ['an offered term', 90, '90'],
    ['the first term', 14, '14'],
    ['a term that is not offered', 45, '30'],
  ])('Re-invest with %s', (_name, initialDurationDays, expected) => {
    const dialog = show({ initialDurationDays });
    expect((dialog.getByLabelText('Duration') as HTMLSelectElement).value).toBe(expected);
  });

  it('Re-invest sends what it started with', async () => {
    const user = userEvent.setup();
    const dialog = show({
      availableCents: 1000,
      savingsCents: 5000,
      initialSource: 'savings',
      initialPrincipalCents: 1000,
      initialDurationDays: 14,
    });
    await user.click(button(dialog, 'Invest $10.00'));
    expect(body()).toMatchObject({ principalCents: 1000, durationDays: 14, source: 'savings' });
  });
});

describe('BuyInvestmentModal when there is not enough', () => {
  it('says to save up and cannot be sent when neither balance reaches $5', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 400, savingsCents: 300 });
    expect(dialog.getByText(/Save up to \$5\.00 in either Spendable or Savings/)).toBeTruthy();
    expect(button(dialog, 'Invest $5.00').disabled).toBe(true);
    await user.click(button(dialog, 'Invest $5.00'));
    expect(mocks.buyInvestment).not.toHaveBeenCalled();
  });

  it('does not say it when either balance reaches $5', () => {
    expect(show({ availableCents: 0, savingsCents: 500 }).queryByText(/Save up to/)).toBeNull();
  });
});

describe('BuyInvestmentModal active vault limit', () => {
  it('warns and blocks at the limit', async () => {
    const user = userEvent.setup();
    const dialog = show({ activeCount: 10 });
    expect(dialog.getByText('Maximum 10 active Time Vaults reached.')).toBeTruthy();
    expect(button(dialog, 'Invest $5.00').disabled).toBe(true);
    await user.click(button(dialog, 'Invest $5.00'));
    expect(mocks.buyInvestment).not.toHaveBeenCalled();
  });

  it('allows one below the limit, and when the count is not known', () => {
    expect(show({ activeCount: 9 }).queryByText(/Maximum 10 active/)).toBeNull();
  });

  it('allows an unknown count', () => {
    const dialog = show();
    expect(dialog.queryByText(/Maximum 10 active/)).toBeNull();
    expect(button(dialog, 'Invest $5.00').disabled).toBe(false);
  });
});

describe('BuyInvestmentModal errors and retries', () => {
  it.each([
    [
      'insufficient',
      'spendable',
      'You do not have enough available money in Spendable for that Time Vault right now.',
    ],
    [
      'insufficient',
      'savings',
      'You do not have enough money in your Savings account for that Time Vault.',
    ],
    [
      'max_active_reached',
      'spendable',
      'You already have 10 active Time Vaults. Wait for one to mature or cancel one first.',
    ],
    ['client_id_conflict', 'spendable', 'That request could not be matched. Close and try again.'],
    ['other', 'spendable', 'Could not open that Time Vault right now. Try again.'],
  ] as const)(
    '%s from %s is explained and the dialog stays open',
    async (code, source, message) => {
      const user = userEvent.setup();
      mocks.buyInvestment.mockRejectedValue(new ApiError(409, code));
      const dialog = show({ availableCents: 3000, savingsCents: 3000, initialSource: source });
      await user.click(button(dialog, 'Invest $5.00'));
      expect(await dialog.findByText(message)).toBeTruthy();
      expect(onDone).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it('a network failure gets the generic message', async () => {
    const user = userEvent.setup();
    mocks.buyInvestment.mockRejectedValue(new TypeError('Failed to fetch'));
    const dialog = show();
    await user.click(button(dialog, 'Invest $5.00'));
    expect(
      await dialog.findByText('Could not open that Time Vault right now. Try again.'),
    ).toBeTruthy();
  });

  it('after a definite refusal the retry uses a new key', async () => {
    const user = userEvent.setup();
    mocks.buyInvestment.mockRejectedValueOnce(new ApiError(409, 'insufficient'));
    const dialog = show();
    await user.click(button(dialog, 'Invest $5.00'));
    await dialog.findByText(/You do not have enough/);
    await user.click(button(dialog, 'Invest $5.00'));
    await waitFor(() => expect(mocks.buyInvestment).toHaveBeenCalledTimes(2));
    expect(body(1).clientId).not.toBe(body(0).clientId);
  });

  it('after a failure that may have gone through the retry keeps the same key', async () => {
    const user = userEvent.setup();
    mocks.buyInvestment.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const dialog = show();
    await user.click(button(dialog, 'Invest $5.00'));
    await dialog.findByText(/Could not open that Time Vault/);
    await user.click(button(dialog, 'Invest $5.00'));
    await waitFor(() => expect(mocks.buyInvestment).toHaveBeenCalledTimes(2));
    expect(body(1).clientId).toBe(body(0).clientId);
  });

  it('a different amount, term or source gets a new key', async () => {
    const user = userEvent.setup();
    mocks.buyInvestment.mockRejectedValue(new TypeError('Failed to fetch'));
    const dialog = show({ availableCents: 6000, savingsCents: 6000 });
    const submit = async (name: string) => {
      await user.click(button(dialog, name));
      await waitFor(() => expect(dialog.queryByText(/Opening/)).toBeNull());
    };
    await submit('Invest $5.00');
    await user.click(button(dialog, '$10.00'));
    await submit('Invest $10.00');
    await user.selectOptions(dialog.getByLabelText('Duration'), '90');
    await submit('Invest $10.00');
    await user.click(dialog.getByRole('radio', { name: /Savings account/ }));
    await submit('Invest $10.00');
    const keys = [0, 1, 2, 3].map((n) => body(n).clientId);
    expect(new Set(keys).size).toBe(4);
  });
});

describe('BuyInvestmentModal while sending', () => {
  it('locks the dialog, shows progress and sends once', async () => {
    const user = userEvent.setup();
    let finish: (r: BuyInvestmentResponse) => void = () => {};
    mocks.buyInvestment.mockReturnValue(new Promise((r) => (finish = r)));
    const dialog = show({ availableCents: 3000, savingsCents: 3000 });
    await user.click(button(dialog, 'Invest $5.00'));
    expect(button(dialog, 'Opening...').disabled).toBe(true);
    expect(button(dialog, '$10.00').disabled).toBe(true);
    expect((dialog.getByLabelText('Duration') as HTMLSelectElement).disabled).toBe(true);
    expect(
      dialog.getByRole('radio', { name: /Savings account/ }).closest('fieldset')?.disabled,
    ).toBe(true);
    await user.click(button(dialog, 'Cancel'));
    expect(onClose).not.toHaveBeenCalled();
    finish(result);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.buyInvestment).toHaveBeenCalledTimes(1);
  });
});
