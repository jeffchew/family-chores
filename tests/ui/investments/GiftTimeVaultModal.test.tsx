// Tests for the dialog a parent uses to gift a Time Vault (src/web/views/GiftTimeVaultModal.tsx),
// rendered in happy-dom (ADR 0039). Only the network call is replaced. These tests protect: the
// amount is sent in whole cents and stays inside the allowed range, the payout preview matches the
// term, the optional message is trimmed and left out when blank, a refusal is explained and the
// dialog stays open, and a retry after a lost connection reuses the same clientId (ADR 0045).
import { render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GiftInvestmentResponse } from '../../../src/web/api';
import { openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({ giftInvestment: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  giftInvestment: mocks.giftInvestment,
}));

import { ApiError } from '../../../src/web/api';
import { formatMaturityDateTime } from '../../../src/web/lib/investments';
import { GiftTimeVaultModal } from '../../../src/web/views/investments/GiftTimeVaultModal';

const onClose = vi.fn();
const onDone = vi.fn();

function show() {
  render(<GiftTimeVaultModal kidId={4} kidName="Maya" onDone={onDone} onClose={onClose} />);
  return within(openDialog()!);
}

const result: GiftInvestmentResponse = {
  id: 77,
  replay: false,
  principalCents: 1000,
  durationDays: 30,
  bonusCents: 100,
  maturityCents: 1100,
  maturesAt: 2_000_000_000,
  giftNote: null,
};

function button(dialog: ReturnType<typeof show>, name: string | RegExp) {
  return dialog.getByRole('button', { name }) as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.giftInvestment.mockResolvedValue(result);
});

describe('GiftTimeVaultModal', () => {
  it('starts on $10 for 30 days with the payout, maturity date, active preset, and no error banner', () => {
    const beforeSec = Math.floor(Date.now() / 1000);
    const dialog = show();
    const afterSec = Math.floor(Date.now() / 1000);
    expect(dialog.getByText('Gift a Time Vault to Maya')).toBeTruthy();
    expect(dialog.queryByRole('status')).toBeNull();
    const amountInput = dialog.getByLabelText(/custom amount/) as HTMLInputElement;
    expect(amountInput.value).toBe('10');
    expect(amountInput.getAttribute('aria-invalid')).not.toBe('true');
    expect(dialog.queryByText(/Enter an amount from/)).toBeNull();
    // Active preset chip is highlighted as primary; the other presets stay tertiary.
    expect(button(dialog, '$10.00').className).toContain('cds--btn--primary');
    for (const other of ['$5.00', '$20.00', '$50.00']) {
      expect(button(dialog, other).className).toContain('cds--btn--tertiary');
    }
    expect(dialog.getByText('Gift principal').nextElementSibling?.textContent).toBe('$10.00');
    expect(dialog.getByText('Maya gets').nextElementSibling?.textContent).toBe('$11.00');
    expect(dialog.getByText('+$1.00 (+10%)')).toBeTruthy();
    const expectedDates = new Set([
      formatMaturityDateTime(beforeSec + 30 * 86_400),
      formatMaturityDateTime(afterSec + 30 * 86_400),
    ]);
    const maturesText = dialog.getByText('Matures on').nextElementSibling?.textContent ?? '';
    expect(expectedDates.has(maturesText)).toBe(true);
    expect(button(dialog, 'Gift $10.00').disabled).toBe(false);
  });

  it('says nothing is taken from the kid and that the vault is locked', () => {
    const dialog = show();
    expect(dialog.getByText(/nothing is taken from their balance/)).toBeTruthy();
    expect(dialog.getByText(/cannot be cancelled early/)).toBeTruthy();
  });

  it('sends a preset amount, the chosen term, updates maturity date and chip highlight, and omits blank message', async () => {
    const user = userEvent.setup();
    const beforeSec = Math.floor(Date.now() / 1000);
    const dialog = show();
    const afterSec = Math.floor(Date.now() / 1000);
    await user.click(button(dialog, '$20.00'));
    expect(button(dialog, '$20.00').className).toContain('cds--btn--primary');
    expect(button(dialog, '$10.00').className).toContain('cds--btn--tertiary');
    await user.selectOptions(dialog.getByLabelText('Duration'), '90');
    expect(dialog.getByText('Maya gets').nextElementSibling?.textContent).toBe('$27.00');
    const expected90d = new Set([
      formatMaturityDateTime(beforeSec + 90 * 86_400),
      formatMaturityDateTime(afterSec + 90 * 86_400),
    ]);
    expect(
      expected90d.has(dialog.getByText('Matures on').nextElementSibling?.textContent ?? ''),
    ).toBe(true);
    await user.click(button(dialog, 'Gift $20.00'));
    expect(mocks.giftInvestment).toHaveBeenCalledTimes(1);
    const [kidId, body] = mocks.giftInvestment.mock.calls[0] as [number, Record<string, unknown>];
    expect(kidId).toBe(4);
    expect(body).toMatchObject({ principalCents: 2000, durationDays: 90, giftNote: undefined });
    expect(typeof body.clientId).toBe('string');
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(result));
  });

  it('sends a custom amount in whole cents, clears preset highlight, and trims the message', async () => {
    const user = userEvent.setup();
    const dialog = show();
    const amount = dialog.getByLabelText(/custom amount/);
    await user.clear(amount);
    await user.type(amount, '12.50');
    for (const preset of ['$5.00', '$10.00', '$20.00', '$50.00']) {
      expect(button(dialog, preset).className).toContain('cds--btn--tertiary');
    }
    await user.type(dialog.getByLabelText('Message (optional)'), '  Great week!  ');
    await user.click(button(dialog, 'Gift $12.50'));
    expect(mocks.giftInvestment.mock.calls[0]?.[1]).toMatchObject({
      principalCents: 1250,
      giftNote: 'Great week!',
    });
  });

  it.each(['', '   '])(
    'disables sending without showing an invalid error for blank amount "%s"',
    async (text) => {
      const user = userEvent.setup();
      const dialog = show();
      const amount = dialog.getByLabelText(/custom amount/) as HTMLInputElement;
      await user.clear(amount);
      if (text) await user.type(amount, text);
      expect(button(dialog, 'Gift').disabled).toBe(true);
      expect(amount.getAttribute('aria-invalid')).not.toBe('true');
      expect(dialog.queryByText(/Enter an amount from/)).toBeNull();
      expect(mocks.giftInvestment).not.toHaveBeenCalled();
    },
  );

  it.each(['0', '0.50', '1000.01', '5.555', 'abc', '-5'])(
    'marks the input invalid and disables sending for bad amount "%s"',
    async (text) => {
      const user = userEvent.setup();
      const dialog = show();
      const amount = dialog.getByLabelText(/custom amount/) as HTMLInputElement;
      await user.clear(amount);
      await user.type(amount, text);
      expect(button(dialog, 'Gift').disabled).toBe(true);
      expect(amount.getAttribute('aria-invalid')).toBe('true');
      expect(dialog.getByText('Enter an amount from $1.00 to $1000.00.')).toBeTruthy();
      expect(mocks.giftInvestment).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['1', 100],
    ['1000', 100_000],
  ])('accepts the limit amount $%s', async (text, cents) => {
    const user = userEvent.setup();
    const dialog = show();
    const amount = dialog.getByLabelText(/custom amount/);
    await user.clear(amount);
    await user.type(amount, text);
    await user.click(button(dialog, /^Gift \$/));
    expect(mocks.giftInvestment.mock.calls[0]?.[1]).toMatchObject({ principalCents: cents });
  });

  it('Cancel closes the dialog without sending', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(button(dialog, 'Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.giftInvestment).not.toHaveBeenCalled();
  });

  it.each([
    [
      'max_active_reached',
      'Maya already has 10 active Time Vaults. Try again after one is redeemed.',
    ],
    [
      'client_id_conflict',
      'That gift may have already gone through. Close this and check Investments before trying again.',
    ],
    ['invalid_input', 'Check the amount and message, then try again.'],
    ['other', 'Could not send that gift. Try again.'],
  ])('%s is explained and the dialog stays open', async (code, message) => {
    const user = userEvent.setup();
    mocks.giftInvestment.mockRejectedValue(new ApiError(409, code));
    const dialog = show();
    await user.click(button(dialog, 'Gift $10.00'));
    expect(await dialog.findByText(message)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('uses the generic message for a non-ApiError even if it carries a code property', async () => {
    const user = userEvent.setup();
    mocks.giftInvestment.mockRejectedValueOnce(
      Object.assign(new Error('network blip'), { code: 'max_active_reached' }),
    );
    const dialog = show();
    await user.click(button(dialog, 'Gift $10.00'));
    expect(await dialog.findByText('Could not send that gift. Try again.')).toBeTruthy();
  });

  it('clears an earlier error banner as soon as the parent retries', async () => {
    const user = userEvent.setup();
    let finish: (r: GiftInvestmentResponse) => void = () => {};
    mocks.giftInvestment
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockReturnValueOnce(new Promise((r) => (finish = r)));
    const dialog = show();
    await user.click(button(dialog, 'Gift $10.00'));
    await dialog.findByText('Could not send that gift. Try again.');
    await user.click(button(dialog, 'Gift $10.00'));
    expect(dialog.queryByText('Could not send that gift. Try again.')).toBeNull();
    finish(result);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('keeps the same clientId for a retry after a lost connection', async () => {
    const user = userEvent.setup();
    mocks.giftInvestment.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const dialog = show();
    await user.click(button(dialog, 'Gift $10.00'));
    await dialog.findByText('Could not send that gift. Try again.');
    await user.click(button(dialog, 'Gift $10.00'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const first = mocks.giftInvestment.mock.calls[0]?.[1] as { clientId: string };
    const second = mocks.giftInvestment.mock.calls[1]?.[1] as { clientId: string };
    expect(second.clientId).toBe(first.clientId);
  });

  it.each([
    [
      'picking another preset',
      async (user: ReturnType<typeof userEvent.setup>, dialog: ReturnType<typeof show>) => {
        await user.click(button(dialog, '$20.00'));
      },
      'Gift $20.00',
    ],
    [
      'typing a custom amount',
      async (user: ReturnType<typeof userEvent.setup>, dialog: ReturnType<typeof show>) => {
        const input = dialog.getByLabelText(/custom amount/);
        await user.clear(input);
        await user.type(input, '15');
      },
      'Gift $15.00',
    ],
    [
      'changing the duration',
      async (user: ReturnType<typeof userEvent.setup>, dialog: ReturnType<typeof show>) => {
        await user.selectOptions(dialog.getByLabelText('Duration'), '90');
      },
      'Gift $10.00',
    ],
    [
      'editing the message',
      async (user: ReturnType<typeof userEvent.setup>, dialog: ReturnType<typeof show>) => {
        await user.type(dialog.getByLabelText('Message (optional)'), 'Nice job');
      },
      'Gift $10.00',
    ],
  ])(
    'rotates clientId after a lost connection when %s',
    async (_label, changeField, submitLabel) => {
      const user = userEvent.setup();
      mocks.giftInvestment.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      const dialog = show();
      await user.click(button(dialog, 'Gift $10.00'));
      await dialog.findByText('Could not send that gift. Try again.');
      await changeField(user, dialog);
      await user.click(button(dialog, submitLabel));
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
      const first = mocks.giftInvestment.mock.calls[0]?.[1] as { clientId: string };
      const second = mocks.giftInvestment.mock.calls[1]?.[1] as { clientId: string };
      expect(second.clientId).not.toBe(first.clientId);
    },
  );

  it('uses a fresh clientId after a definite refusal', async () => {
    const user = userEvent.setup();
    mocks.giftInvestment.mockRejectedValueOnce(new ApiError(409, 'max_active_reached'));
    const dialog = show();
    await user.click(button(dialog, 'Gift $10.00'));
    await dialog.findByText(/already has 10 active Time Vaults/);
    await user.click(button(dialog, 'Gift $10.00'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const first = mocks.giftInvestment.mock.calls[0]?.[1] as { clientId: string };
    const second = mocks.giftInvestment.mock.calls[1]?.[1] as { clientId: string };
    expect(second.clientId).not.toBe(first.clientId);
  });

  it('locks the dialog while sending, and sends once', async () => {
    const user = userEvent.setup();
    let finish: (r: GiftInvestmentResponse) => void = () => {};
    mocks.giftInvestment.mockReturnValue(new Promise((r) => (finish = r)));
    const dialog = show();
    await user.click(button(dialog, 'Gift $10.00'));
    expect(button(dialog, 'Sending...').disabled).toBe(true);
    await user.click(button(dialog, 'Cancel'));
    expect(onClose).not.toHaveBeenCalled();
    finish(result);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.giftInvestment).toHaveBeenCalledTimes(1);
  });
});
