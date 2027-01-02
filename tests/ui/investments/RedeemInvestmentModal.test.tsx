// Tests for the dialog that redeems a matured Time Vault (src/web/views/RedeemInvestmentModal.tsx),
// rendered in happy-dom (ADR 0039). Only the network call is replaced. These tests protect: the
// payout shown is the payout the vault holds, the money goes where the kid chose (Spendable by
// default), a parent's preview redeems for that kid, and each refusal is explained.
import { render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvestmentCard, RedeemInvestmentResponse } from '../../../src/web/api';
import { openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({ redeemInvestment: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  redeemInvestment: mocks.redeemInvestment,
}));

import { ApiError } from '../../../src/web/api';
import { RedeemInvestmentModal } from '../../../src/web/views/investments/RedeemInvestmentModal';

type Props = React.ComponentProps<typeof RedeemInvestmentModal>;

const onClose = vi.fn();
const onDone = vi.fn();

function vault(over: Partial<InvestmentCard> = {}): InvestmentCard {
  return {
    id: 12,
    kidId: 1,
    principalCents: 1000,
    durationDays: 30,
    bonusBps: 1000,
    bonusCents: 100,
    maturityCents: 1100,
    status: 'active',
    fundingSource: 'spendable',
    payoutDestination: null,
    isGift: false,
    giftNote: null,
    createdAt: 0,
    maturesAt: 1,
    resolvedAt: null,
    matured: true,
    ...over,
  };
}

function show(over: Partial<Props> = {}) {
  render(
    <RedeemInvestmentModal
      cd={vault()}
      availableCents={500}
      savingsCents={2500}
      onClose={onClose}
      onDone={onDone}
      {...over}
    />,
  );
  return within(openDialog()!);
}

const result: RedeemInvestmentResponse = {
  ok: true,
  id: 12,
  destination: 'spendable',
  principalCents: 1000,
  bonusCents: 100,
  maturityCents: 1100,
  durationDays: 30,
  balanceCents: 0,
  savingsCents: 0,
  investingCents: 0,
};

function button(dialog: ReturnType<typeof show>, name: string | RegExp) {
  return dialog.getByRole('button', { name }) as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.redeemInvestment.mockResolvedValue(result);
});

describe('RedeemInvestmentModal', () => {
  it('shows the payout split and sends it to Spendable by default', async () => {
    const user = userEvent.setup();
    const dialog = show();
    expect(dialog.getByText('Redeem $11.00')).toBeTruthy();
    expect(dialog.getByText('Original principal').nextElementSibling?.textContent).toBe('$10.00');
    expect(dialog.getByText('30-day bonus').nextElementSibling?.textContent).toBe('+$1.00 (+10%)');
    expect(dialog.getByText('Total payout').nextElementSibling?.textContent).toBe('$11.00');
    expect(
      (dialog.getByRole('radio', { name: /Spendable balance/ }) as HTMLInputElement).checked,
    ).toBe(true);
    await user.click(button(dialog, 'Send $11.00 to Spendable'));
    expect(mocks.redeemInvestment).toHaveBeenCalledWith(12, 'spendable', undefined);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(result));
  });

  it('calls the principal a gift for a parent-gifted vault', () => {
    const dialog = show({ cd: vault({ isGift: true, giftNote: 'Great job' }) });
    expect(dialog.getByText('Gifted principal').nextElementSibling?.textContent).toBe('$10.00');
    expect(dialog.queryByText('Original principal')).toBeNull();
  });

  it('shows the balances it would land on', () => {
    const dialog = show({ availableCents: 500, savingsCents: 2500 });
    expect(
      dialog.getByRole('radio', { name: /Spendable balance \(currently \$5\.00\)/ }),
    ).toBeTruthy();
    expect(
      dialog.getByRole('radio', { name: /Savings account \(currently \$25\.00\)/ }),
    ).toBeTruthy();
  });

  it('sends to Savings when chosen and the button says so', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(dialog.getByRole('radio', { name: /Savings account/ }));
    expect(button(dialog, 'Send $11.00 to Savings')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Send $11.00 to Spendable' })).toBeNull();
    await user.click(button(dialog, 'Send $11.00 to Savings'));
    expect(mocks.redeemInvestment).toHaveBeenCalledWith(12, 'savings', undefined);
  });

  it('can switch back to Spendable', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(dialog.getByRole('radio', { name: /Savings account/ }));
    await user.click(dialog.getByRole('radio', { name: /Spendable balance/ }));
    await user.click(button(dialog, 'Send $11.00 to Spendable'));
    expect(mocks.redeemInvestment).toHaveBeenCalledWith(12, 'spendable', undefined);
  });

  it.each([
    [14, 400, 40, 1040, '14-day bonus', '+$0.40 (+4%)'],
    [90, 3500, 350, 1350, '90-day bonus', '+$3.50 (+35%)'],
  ])('shows the %i day term', (durationDays, bonusBps, bonusCents, maturityCents, label, tag) => {
    const dialog = show({ cd: vault({ durationDays, bonusBps, bonusCents, maturityCents }) });
    expect(dialog.getByText(label).nextElementSibling?.textContent).toBe(tag);
    expect(dialog.getByText(`Redeem $${(maturityCents / 100).toFixed(2)}`)).toBeTruthy();
  });

  it('redeems the vault it was given, for the kid in a parent preview', async () => {
    const user = userEvent.setup();
    const dialog = show({
      cd: vault({ id: 99 }),
      preview: { id: 4, displayName: 'Maya', avatarVersion: null },
    });
    await user.click(button(dialog, 'Send $11.00 to Spendable'));
    expect(mocks.redeemInvestment).toHaveBeenCalledWith(99, 'spendable', 4);
  });

  it('Cancel closes the dialog without sending', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(button(dialog, 'Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.redeemInvestment).not.toHaveBeenCalled();
  });

  it.each([
    ['not_matured', 'This Time Vault has not matured yet.'],
    ['already_redeemed', 'This Time Vault was already redeemed.'],
    ['not_active', 'This Time Vault is no longer active.'],
    ['other', 'Could not redeem this Time Vault. Try again.'],
  ])('%s is explained and the dialog stays open', async (code, message) => {
    const user = userEvent.setup();
    mocks.redeemInvestment.mockRejectedValue(new ApiError(409, code));
    const dialog = show();
    await user.click(button(dialog, 'Send $11.00 to Spendable'));
    expect(await dialog.findByText(message)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a network failure gets the generic message and can be tried again', async () => {
    const user = userEvent.setup();
    mocks.redeemInvestment.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const dialog = show();
    await user.click(button(dialog, 'Send $11.00 to Spendable'));
    expect(await dialog.findByText('Could not redeem this Time Vault. Try again.')).toBeTruthy();
    await user.click(button(dialog, 'Send $11.00 to Spendable'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(dialog.queryByText('Could not redeem this Time Vault. Try again.')).toBeNull();
  });

  it('locks the dialog while sending, and sends once', async () => {
    const user = userEvent.setup();
    let finish: (r: RedeemInvestmentResponse) => void = () => {};
    mocks.redeemInvestment.mockReturnValue(new Promise((r) => (finish = r)));
    const dialog = show();
    await user.click(button(dialog, 'Send $11.00 to Spendable'));
    expect(button(dialog, 'Redeeming...').disabled).toBe(true);
    expect(
      dialog.getByRole('radio', { name: /Savings account/ }).closest('fieldset')?.disabled,
    ).toBe(true);
    await user.click(button(dialog, 'Cancel'));
    expect(onClose).not.toHaveBeenCalled();
    finish(result);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.redeemInvestment).toHaveBeenCalledTimes(1);
  });
});
