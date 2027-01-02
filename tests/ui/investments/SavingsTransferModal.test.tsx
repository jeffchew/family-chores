// Tests for the Savings Deposit / Withdraw dialog (src/web/views/SavingsTransferModal.tsx), rendered
// in happy-dom (ADR 0039). Only the two network calls are replaced. The dialog moves real money
// between Spendable and Savings, so these tests protect: the amount sent is the amount shown, the
// limits (what you have, and the per-move cap), the Monday interest preview, and the idempotency
// key (one per distinct choice, kept across a retry that may have gone through, replaced after a
// definite refusal).
import { render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavingsTransferResponse } from '../../../src/web/api';
import { openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({ depositToSavings: vi.fn(), withdrawFromSavings: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  depositToSavings: mocks.depositToSavings,
  withdrawFromSavings: mocks.withdrawFromSavings,
}));

import { ApiError } from '../../../src/web/api';
import { SavingsTransferModal } from '../../../src/web/views/investments/SavingsTransferModal';

const WEEK = 7 * 86_400;

type Props = React.ComponentProps<typeof SavingsTransferModal>;

const onClose = vi.fn();
const onDone = vi.fn();

function show(over: Partial<Props> = {}) {
  render(
    <SavingsTransferModal
      mode="deposit"
      availableCents={2500}
      savingsCents={10_000}
      currentWeekAvgCents={10_000}
      currentWeekStart={0}
      nextPayoutAt={WEEK}
      nowSec={0}
      onClose={onClose}
      onDone={onDone}
      {...over}
    />,
  );
  return within(openDialog()!);
}

const result: SavingsTransferResponse = {
  id: 1,
  replay: false,
  amountCents: 100,
  balanceCents: 0,
  savingsCents: 0,
};

/** The idempotency key of the nth call of a mocked transfer. */
function clientIdOf(mock: typeof mocks.depositToSavings, n: number): string {
  return (mock.mock.calls[n]![0] as { clientId: string }).clientId;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.depositToSavings.mockResolvedValue(result);
  mocks.withdrawFromSavings.mockResolvedValue(result);
});

describe('SavingsTransferModal deposit', () => {
  it('starts on the first preset the kid can afford and sends exactly that amount', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 700 });
    expect(dialog.getByText('Available Spendable balance:')).toBeTruthy();
    expect(dialog.getByText('$7.00')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    expect(mocks.depositToSavings).toHaveBeenCalledWith(
      { amountCents: 100, clientId: expect.any(String) },
      undefined,
    );
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(result));
    expect(mocks.withdrawFromSavings).not.toHaveBeenCalled();
  });

  it('has a heading, a legend and quick-select amounts for the move', () => {
    const dialog = show();
    expect(dialog.getByText('Deposit to Savings')).toBeTruthy();
    expect(dialog.getByText('Amount to deposit')).toBeTruthy();
    for (const label of ['$1.00', '$5.00', '$10.00', '$20.00', 'All', 'Custom']) {
      expect(dialog.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(
      dialog.getByText(/Moves right away with no parent approval\. Starts earning 1%/),
    ).toBeTruthy();
  });

  it('disables the amounts the kid cannot afford', () => {
    const dialog = show({ availableCents: 700 });
    expect((dialog.getByRole('button', { name: '$1.00' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect((dialog.getByRole('button', { name: '$5.00' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect((dialog.getByRole('button', { name: '$10.00' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((dialog.getByRole('button', { name: '$20.00' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('picks the other presets and previews the new balances before sending', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 2500, savingsCents: 10_000 });
    await user.click(dialog.getByRole('button', { name: '$10.00' }));
    expect(dialog.getByText('Moving to Savings').nextElementSibling?.textContent).toBe('$10.00');
    expect(dialog.getByText('New Savings balance').nextElementSibling?.textContent).toBe('$110.00');
    expect(dialog.getByText('New Spendable available').nextElementSibling?.textContent).toBe(
      '$15.00',
    );
    await user.click(dialog.getByRole('button', { name: 'Deposit $10.00' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 1000 });
  });

  it('All sends everything spendable', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 1234 });
    await user.click(dialog.getByRole('button', { name: 'All' }));
    await user.click(dialog.getByRole('button', { name: 'Deposit $12.34' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 1234 });
  });

  it('All is held to the per-move limit', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 250_000 });
    await user.click(dialog.getByRole('button', { name: 'All' }));
    await user.click(dialog.getByRole('button', { name: 'Deposit $1000.00' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 100_000 });
  });

  it('starts on All when the kid has less than the smallest preset', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 60 });
    await user.click(dialog.getByRole('button', { name: 'Deposit $0.60' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 60 });
  });

  it('with nothing to move, says so and cannot be submitted', () => {
    const dialog = show({ availableCents: 0 });
    expect(dialog.getByText(/complete a chore to earn money to save/)).toBeTruthy();
    expect((dialog.getByRole('button', { name: 'Deposit' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((dialog.getByRole('button', { name: 'All' }) as HTMLButtonElement).disabled).toBe(true);
    expect((dialog.getByRole('button', { name: 'Custom' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(dialog.queryByText('Moving to Savings')).toBeNull();
  });

  it('does not tell a kid who has money to complete a chore', () => {
    const dialog = show({ availableCents: 500 });
    expect(dialog.queryByText(/complete a chore/)).toBeNull();
  });

  it('names the kid in a parent preview and sends for that kid', async () => {
    const user = userEvent.setup();
    const dialog = show({ preview: { id: 4, displayName: 'Maya', avatarVersion: null } });
    expect(dialog.getByText("Deposit to Maya's Savings")).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    expect(mocks.depositToSavings).toHaveBeenCalledWith(expect.anything(), 4);
  });

  it('Cancel closes the dialog', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.depositToSavings).not.toHaveBeenCalled();
  });
});

describe('SavingsTransferModal custom amount', () => {
  async function custom(text: string, over: Partial<Props> = {}) {
    const user = userEvent.setup();
    const dialog = show(over);
    await user.click(dialog.getByRole('button', { name: 'Custom' }));
    if (text) await user.type(dialog.getByLabelText('Custom amount ($)'), text);
    return { user, dialog };
  }

  it('shows no input until Custom is chosen', () => {
    const dialog = show();
    expect(dialog.queryByLabelText('Custom amount ($)')).toBeNull();
  });

  it('sends the dollars typed as cents', async () => {
    const { user, dialog } = await custom('2.50');
    await user.click(dialog.getByRole('button', { name: 'Deposit $2.50' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 250 });
  });

  it('shows no complaint before anything is typed, and cannot be submitted', async () => {
    const { dialog } = await custom('');
    expect(dialog.queryByText('Enter an amount like 2.50')).toBeNull();
    expect((dialog.getByRole('button', { name: 'Deposit' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it.each([['abc'], ['0'], ['1.234']])('refuses %s', async (text) => {
    const { dialog } = await custom(text);
    expect(dialog.getByText('Enter an amount like 2.50')).toBeTruthy();
    expect((dialog.getByRole('button', { name: 'Deposit' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('refuses more than the kid has', async () => {
    const { dialog } = await custom('30', { availableCents: 2500 });
    expect(dialog.getByText('Max available is $25.00')).toBeTruthy();
    expect(
      (dialog.getByRole('button', { name: 'Deposit $30.00' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('accepts exactly what the kid has', async () => {
    const { user, dialog } = await custom('25', { availableCents: 2500 });
    expect(dialog.queryByText(/Max available/)).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Deposit $25.00' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 2500 });
  });

  it('refuses more than the per-move limit even when the kid has it', async () => {
    const { dialog } = await custom('1500', { availableCents: 300_000 });
    expect(dialog.getByText('Max per move is $1000.00')).toBeTruthy();
  });

  it('accepts exactly the per-move limit', async () => {
    const { dialog } = await custom('1000', { availableCents: 300_000 });
    expect(dialog.queryByText(/Max per move/)).toBeNull();
    expect(dialog.getByRole('button', { name: 'Deposit $1000.00' })).toBeTruthy();
  });

  it('a preset chosen after typing replaces the typed amount', async () => {
    const { user, dialog } = await custom('2.50');
    await user.click(dialog.getByRole('button', { name: '$5.00' }));
    expect(dialog.queryByLabelText('Custom amount ($)')).toBeNull();
    expect(dialog.getByRole('button', { name: 'Deposit $5.00' })).toBeTruthy();
  });
});

describe('SavingsTransferModal withdraw', () => {
  it('limits the amounts to Savings, not Spendable, and calls the withdraw route', async () => {
    const user = userEvent.setup();
    const dialog = show({ mode: 'withdraw', availableCents: 5000, savingsCents: 700 });
    expect(dialog.getByText('Withdraw from Savings')).toBeTruthy();
    expect(dialog.getByText('Amount to withdraw')).toBeTruthy();
    expect(dialog.getByText('Current Savings balance:')).toBeTruthy();
    expect((dialog.getByRole('button', { name: '$5.00' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect((dialog.getByRole('button', { name: '$10.00' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.click(dialog.getByRole('button', { name: 'Withdraw $1.00' }));
    expect(mocks.withdrawFromSavings).toHaveBeenCalledWith(
      { amountCents: 100, clientId: expect.any(String) },
      undefined,
    );
    expect(mocks.depositToSavings).not.toHaveBeenCalled();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(result));
  });

  it('All takes out the whole Savings balance and the preview moves it to Spendable', async () => {
    const user = userEvent.setup();
    const dialog = show({ mode: 'withdraw', availableCents: 500, savingsCents: 1234 });
    await user.click(dialog.getByRole('button', { name: 'All' }));
    expect(dialog.getByText('Moving to Spendable').nextElementSibling?.textContent).toBe('$12.34');
    expect(dialog.getByText('New Savings balance').nextElementSibling?.textContent).toBe('$0.00');
    expect(dialog.getByText('New Spendable available').nextElementSibling?.textContent).toBe(
      '$17.34',
    );
    await user.click(dialog.getByRole('button', { name: 'Withdraw $12.34' }));
    expect(mocks.withdrawFromSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 1234 });
  });

  it('says so when there is nothing in Savings and cannot be submitted', () => {
    const dialog = show({ mode: 'withdraw', savingsCents: 0 });
    expect(dialog.getByText(/nothing in Savings to withdraw yet/)).toBeTruthy();
    expect((dialog.getByRole('button', { name: 'Withdraw' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('names the kid in a parent preview', () => {
    const dialog = show({
      mode: 'withdraw',
      preview: { id: 4, displayName: 'Maya', avatarVersion: null },
    });
    expect(dialog.getByText("Withdraw from Maya's Savings")).toBeTruthy();
  });

  it('explains there is no penalty', () => {
    const dialog = show({ mode: 'withdraw' });
    expect(
      dialog.getByText('Moves right away with no penalty and no parent approval.'),
    ).toBeTruthy();
  });
});

describe('SavingsTransferModal suggested amount', () => {
  it('starts on the matching preset and sends exactly that amount', async () => {
    const user = userEvent.setup();
    const dialog = show({ suggestedCents: 500, availableCents: 5000 });
    expect(dialog.queryByLabelText('Custom amount ($)')).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Deposit $5.00' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 500 });
  });

  it('starts on Custom, filled in, when no preset matches, and the kid can change it', async () => {
    const user = userEvent.setup();
    const dialog = show({ suggestedCents: 1234, availableCents: 5000 });
    const field = dialog.getByLabelText('Custom amount ($)') as HTMLInputElement;
    expect(field.value).toBe('12.34');
    await user.clear(field);
    await user.type(field, '7');
    await user.click(dialog.getByRole('button', { name: 'Deposit $7.00' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 700 });
  });

  it('never starts above what the kid can move', async () => {
    const user = userEvent.setup();
    const dialog = show({ suggestedCents: 9999, availableCents: 1234 });
    expect((dialog.getByLabelText('Custom amount ($)') as HTMLInputElement).value).toBe('12.34');
    await user.click(dialog.getByRole('button', { name: 'Deposit $12.34' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 1234 });
  });

  it('is limited by Savings, not Spendable, on a withdrawal', async () => {
    const user = userEvent.setup();
    const dialog = show({
      mode: 'withdraw',
      suggestedCents: 800,
      availableCents: 5000,
      savingsCents: 650,
    });
    expect((dialog.getByLabelText('Custom amount ($)') as HTMLInputElement).value).toBe('6.50');
    await user.click(dialog.getByRole('button', { name: 'Withdraw $6.50' }));
    expect(mocks.withdrawFromSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 650 });
  });

  it.each([[0], [-300], [undefined]])('falls back to the usual start for %s', (suggestedCents) => {
    const dialog = show({ suggestedCents, availableCents: 700 });
    expect(dialog.getByRole('button', { name: 'Deposit $1.00' })).toBeTruthy();
    expect(dialog.queryByLabelText('Custom amount ($)')).toBeNull();
  });
});

describe('SavingsTransferModal interest preview', () => {
  it('shows the projected Monday payout rising after a deposit', async () => {
    const user = userEvent.setup();
    const dialog = show({
      availableCents: 2500,
      savingsCents: 10_000,
      currentWeekAvgCents: 10_000,
    });
    await user.click(dialog.getByRole('button', { name: '$10.00' }));
    const row = dialog.getByText('Projected Monday payout').parentElement!;
    expect(row.textContent).toContain('+$1.00');
    expect(row.textContent).toContain('+$1.10');
  });

  it('shows no payout change when the week is over', async () => {
    const user = userEvent.setup();
    const dialog = show({ nowSec: WEEK });
    await user.click(dialog.getByRole('button', { name: '$10.00' }));
    expect(dialog.queryByText('Projected Monday payout')).toBeNull();
  });

  it('warns that a withdrawal lowers this week\u2019s interest, with both amounts', async () => {
    const user = userEvent.setup();
    const dialog = show({
      mode: 'withdraw',
      savingsCents: 10_000,
      currentWeekAvgCents: 10_000,
    });
    expect(
      dialog.getByText(/Your projected Monday payout will change from \$1\.00 to \$0\.99/),
    ).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: '$10.00' }));
    expect(dialog.getByText("This withdrawal lowers this week's interest")).toBeTruthy();
    expect(
      dialog.getByText(/Your projected Monday payout will change from \$1\.00 to \$0\.90/),
    ).toBeTruthy();
    expect(dialog.queryByText('Projected Monday payout')).toBeNull();
  });

  it('does not warn about interest on a deposit', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: '$10.00' }));
    expect(dialog.queryByText("This withdrawal lowers this week's interest")).toBeNull();
  });

  it('does not warn when a withdrawal changes nothing', async () => {
    const user = userEvent.setup();
    const dialog = show({
      mode: 'withdraw',
      savingsCents: 10_000,
      currentWeekAvgCents: 10_000,
      nowSec: WEEK,
    });
    await user.click(dialog.getByRole('button', { name: '$10.00' }));
    expect(dialog.queryByText("This withdrawal lowers this week's interest")).toBeNull();
  });

  it('says when a deposit takes Savings above the interest cap', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 5000, savingsCents: 49_000 });
    expect(dialog.queryByText('Above the $500.00 interest cap')).toBeNull();
    await user.click(dialog.getByRole('button', { name: '$20.00' }));
    expect(dialog.getByText('Above the $500.00 interest cap')).toBeTruthy();
  });

  it('does not mention the cap when a deposit lands exactly on it', async () => {
    const user = userEvent.setup();
    const dialog = show({ availableCents: 5000, savingsCents: 48_000 });
    await user.click(dialog.getByRole('button', { name: '$20.00' }));
    expect(dialog.queryByText('Above the $500.00 interest cap')).toBeNull();
  });

  it('does not mention the cap on a withdrawal', async () => {
    const user = userEvent.setup();
    const dialog = show({ mode: 'withdraw', savingsCents: 60_000 });
    await user.click(dialog.getByRole('button', { name: '$10.00' }));
    expect(dialog.queryByText('Above the $500.00 interest cap')).toBeNull();
  });
});

describe('SavingsTransferModal errors and retries', () => {
  it.each([
    [
      'deposit',
      'insufficient',
      'You do not have enough available money in your Spendable balance.',
    ],
    ['withdraw', 'insufficient', 'You do not have that much in your Savings account.'],
    [
      'deposit',
      'client_id_conflict',
      'That move may have already gone through. Close this and check your balance.',
    ],
    [
      'withdraw',
      'client_id_conflict',
      'That move may have already gone through. Close this and check your balance.',
    ],
    ['deposit', 'other', 'Could not move money into Savings right now. Try again.'],
    ['withdraw', 'other', 'Could not move money out of Savings right now. Try again.'],
  ] as const)('%s refused with %s explains it and stays open', async (mode, code, message) => {
    const user = userEvent.setup();
    const mock = mode === 'deposit' ? mocks.depositToSavings : mocks.withdrawFromSavings;
    mock.mockRejectedValue(new ApiError(409, code));
    const dialog = show({ mode, savingsCents: 5000 });
    await user.click(dialog.getByRole('button', { name: /^(Deposit|Withdraw) \$1\.00$/ }));
    expect(await dialog.findByText(message)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a network failure gets the generic message', async () => {
    const user = userEvent.setup();
    mocks.depositToSavings.mockRejectedValue(new TypeError('Failed to fetch'));
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    expect(
      await dialog.findByText('Could not move money into Savings right now. Try again.'),
    ).toBeTruthy();
  });

  it('after a definite refusal the retry uses a new key', async () => {
    const user = userEvent.setup();
    mocks.depositToSavings.mockRejectedValueOnce(new ApiError(409, 'insufficient'));
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    await dialog.findByText(/You do not have enough/);
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    await waitFor(() => expect(mocks.depositToSavings).toHaveBeenCalledTimes(2));
    expect(clientIdOf(mocks.depositToSavings, 1)).not.toBe(clientIdOf(mocks.depositToSavings, 0));
  });

  it('after a failure that may have gone through the retry keeps the same key', async () => {
    const user = userEvent.setup();
    mocks.depositToSavings.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    await dialog.findByText(/Could not move money/);
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    await waitFor(() => expect(mocks.depositToSavings).toHaveBeenCalledTimes(2));
    expect(clientIdOf(mocks.depositToSavings, 1)).toBe(clientIdOf(mocks.depositToSavings, 0));
  });

  it('a server error that may have gone through also keeps the key', async () => {
    const user = userEvent.setup();
    mocks.depositToSavings.mockRejectedValueOnce(new ApiError(503, 'unavailable'));
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    await dialog.findByText(/Could not move money/);
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    await waitFor(() => expect(mocks.depositToSavings).toHaveBeenCalledTimes(2));
    expect(clientIdOf(mocks.depositToSavings, 1)).toBe(clientIdOf(mocks.depositToSavings, 0));
  });

  it('choosing a different amount, All, Custom or typing gets a new key', async () => {
    const user = userEvent.setup();
    mocks.depositToSavings.mockRejectedValue(new TypeError('Failed to fetch'));
    const dialog = show({ availableCents: 5000 });
    const submit = async (name: string) => {
      await user.click(dialog.getByRole('button', { name }));
      await waitFor(() => expect(dialog.queryByText(/Depositing/)).toBeNull());
    };
    await submit('Deposit $1.00');
    await user.click(dialog.getByRole('button', { name: '$5.00' }));
    await submit('Deposit $5.00');
    await user.click(dialog.getByRole('button', { name: 'All' }));
    await submit('Deposit $50.00');
    await user.click(dialog.getByRole('button', { name: 'Custom' }));
    await user.type(dialog.getByLabelText('Custom amount ($)'), '3');
    await submit('Deposit $3.00');
    await user.type(dialog.getByLabelText('Custom amount ($)'), '.5');
    await submit('Deposit $3.50');
    const keys = [0, 1, 2, 3, 4].map((n) => clientIdOf(mocks.depositToSavings, n));
    expect(new Set(keys).size).toBe(5);
  });

  it('clears an earlier error when a different amount is chosen', async () => {
    const user = userEvent.setup();
    mocks.depositToSavings.mockRejectedValue(new ApiError(409, 'insufficient'));
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    await dialog.findByText(/You do not have enough/);
    await user.click(dialog.getByRole('button', { name: '$5.00' }));
    expect(dialog.queryByText(/You do not have enough/)).toBeNull();
  });

  it('clears an earlier error when the custom amount is edited', async () => {
    const user = userEvent.setup();
    mocks.depositToSavings.mockRejectedValue(new ApiError(409, 'insufficient'));
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: 'Custom' }));
    await user.type(dialog.getByLabelText('Custom amount ($)'), '2');
    await user.click(dialog.getByRole('button', { name: 'Deposit $2.00' }));
    await dialog.findByText(/You do not have enough/);
    await user.type(dialog.getByLabelText('Custom amount ($)'), '5');
    expect(dialog.queryByText(/You do not have enough/)).toBeNull();
  });
});

describe('SavingsTransferModal while sending', () => {
  it('locks the dialog, shows progress and sends once', async () => {
    const user = userEvent.setup();
    let finish: (r: SavingsTransferResponse) => void = () => {};
    mocks.depositToSavings.mockReturnValue(new Promise((r) => (finish = r)));
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: 'Deposit $1.00' }));
    const busy = dialog.getByRole('button', { name: 'Depositing...' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect((dialog.getByRole('button', { name: '$5.00' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((dialog.getByRole('button', { name: 'All' }) as HTMLButtonElement).disabled).toBe(true);
    expect((dialog.getByRole('button', { name: 'Custom' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).not.toHaveBeenCalled();
    finish(result);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.depositToSavings).toHaveBeenCalledTimes(1);
  });

  it('says Withdrawing... on a withdrawal', async () => {
    const user = userEvent.setup();
    mocks.withdrawFromSavings.mockReturnValue(new Promise(() => {}));
    const dialog = show({ mode: 'withdraw' });
    await user.click(dialog.getByRole('button', { name: 'Withdraw $1.00' }));
    expect(dialog.getByRole('button', { name: 'Withdrawing...' })).toBeTruthy();
  });

  it('disables the custom input while sending', async () => {
    const user = userEvent.setup();
    mocks.depositToSavings.mockReturnValue(new Promise(() => {}));
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: 'Custom' }));
    await user.type(dialog.getByLabelText('Custom amount ($)'), '2');
    await user.click(dialog.getByRole('button', { name: 'Deposit $2.00' }));
    expect((dialog.getByLabelText('Custom amount ($)') as HTMLInputElement).disabled).toBe(true);
  });
});
