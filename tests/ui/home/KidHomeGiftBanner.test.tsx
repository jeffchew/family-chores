// Direct UI tests for the Kid Home gifted Time Vault notification banner
// (src/web/views/KidHomeGiftBanner.tsx), rendered in happy-dom (ADR 0039, ADR 0045).
// Only the dismiss API call is replaced. These tests protect: rendering gift details with/without
// a note, View in Time vaults navigation, Dismiss persistence (kid and parent preview routes),
// double-tap in-flight locking, 404 stale cleanup, and dismissible error recovery.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeGiftedVault } from '../../../src/web/api';

const mocks = vi.hoisted(() => ({ dismissGiftedInvestment: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  dismissGiftedInvestment: mocks.dismissGiftedInvestment,
}));

import { ApiError } from '../../../src/web/api';
import { KidHomeGiftBanner } from '../../../src/web/views/home/KidHomeGiftBanner';

function gift(over: Partial<HomeGiftedVault> = {}): HomeGiftedVault {
  return {
    id: 11,
    principalCents: 2000,
    durationDays: 90,
    bonusCents: 700,
    maturityCents: 2700,
    giftNote: 'Happy birthday!',
    giftedByName: 'Mom',
    createdAt: 1_700_000_000,
    maturesAt: 1_707_776_000,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.dismissGiftedInvestment.mockResolvedValue({ ok: true });
});

describe('KidHomeGiftBanner', () => {
  it('renders nothing when there are no undismissed gifts', () => {
    const { container } = render(<KidHomeGiftBanner gifts={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows who gifted the vault, the amounts, the note, and omits quotes when note is null', () => {
    render(
      <KidHomeGiftBanner
        gifts={[
          gift({ id: 1, giftedByName: 'Mom', giftNote: 'Happy birthday!' }),
          gift({
            id: 2,
            giftedByName: 'Dad',
            principalCents: 1000,
            durationDays: 30,
            bonusCents: 100,
            maturityCents: 1100,
            giftNote: null,
          }),
        ]}
      />,
    );
    expect(screen.getAllByRole('status')).toHaveLength(2);
    expect(screen.getByText('Mom gifted you a $20.00 Time Vault!')).toBeTruthy();
    expect(screen.getByText('90-day Time Vault · Grows to $27.00 (+$7.00 bonus)')).toBeTruthy();
    expect(screen.getByText('“Happy birthday!”')).toBeTruthy();
    expect(screen.getByText('Dad gifted you a $10.00 Time Vault!')).toBeTruthy();
    expect(screen.getByText('30-day Time Vault · Grows to $11.00 (+$1.00 bonus)')).toBeTruthy();
    expect(screen.queryByText('“”')).toBeNull();
    // Without onOpenVaults, no shortcut button is rendered.
    expect(screen.queryByRole('button', { name: 'View in Time vaults' })).toBeNull();
  });

  it('navigates straight to Time vaults when View in Time vaults is tapped', async () => {
    const u = userEvent.setup();
    const onOpenVaults = vi.fn();
    render(<KidHomeGiftBanner gifts={[gift()]} onOpenVaults={onOpenVaults} />);
    await u.click(screen.getByRole('button', { name: 'View in Time vaults' }));
    expect(onOpenVaults).toHaveBeenCalledTimes(1);
  });

  it('dismisses a single gift, forwards previewId, keeps other gifts visible, and calls onDismissed', async () => {
    const u = userEvent.setup();
    const onDismissed = vi.fn();
    render(
      <KidHomeGiftBanner
        previewId={7}
        gifts={[
          gift({ id: 11, giftedByName: 'Mom' }),
          gift({ id: 12, giftedByName: 'Dad', giftNote: null }),
        ]}
        onDismissed={onDismissed}
      />,
    );
    const buttons = screen.getAllByRole('button', { name: 'Dismiss' });
    await u.click(buttons[0]!);
    expect(mocks.dismissGiftedInvestment).toHaveBeenCalledWith(11, 7);
    await waitFor(() =>
      expect(screen.queryByText('Mom gifted you a $20.00 Time Vault!')).toBeNull(),
    );
    expect(screen.getByText('Dad gifted you a $20.00 Time Vault!')).toBeTruthy();
    expect(onDismissed).toHaveBeenCalledTimes(1);
  });

  it('locks the button while dismissing and ignores a double-tap', async () => {
    const u = userEvent.setup();
    let resolve!: (v: { ok: true }) => void;
    mocks.dismissGiftedInvestment.mockReturnValue(new Promise((r) => (resolve = r)));
    render(<KidHomeGiftBanner gifts={[gift({ id: 5 })]} />);

    await u.click(screen.getByRole('button', { name: 'Dismiss' }));
    const busyBtn = screen.getByRole('button', { name: 'Dismissing...' }) as HTMLButtonElement;
    expect(busyBtn.disabled).toBe(true);
    await u.click(busyBtn);
    expect(mocks.dismissGiftedInvestment).toHaveBeenCalledTimes(1);

    resolve({ ok: true });
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('clears a stale gift cleanly on 404 not_found without showing an error', async () => {
    const u = userEvent.setup();
    const onDismissed = vi.fn();
    mocks.dismissGiftedInvestment.mockRejectedValueOnce(new ApiError(404, 'not_found'));
    render(<KidHomeGiftBanner gifts={[gift({ id: 9 })]} onDismissed={onDismissed} />);

    await u.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.queryByText(/Could not dismiss/)).toBeNull();
    expect(onDismissed).toHaveBeenCalledTimes(1);
  });

  it('shows a dismissible error when dismiss fails, clears it on retry, and succeeds', async () => {
    const u = userEvent.setup();
    const onDismissed = vi.fn();
    mocks.dismissGiftedInvestment
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new ApiError(500, 'server_error'))
      .mockResolvedValueOnce({ ok: true });
    render(<KidHomeGiftBanner gifts={[gift({ id: 15 })]} onDismissed={onDismissed} />);

    await u.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(
      await screen.findByText('Could not dismiss that gift notice right now. Try again.'),
    ).toBeTruthy();
    expect(screen.getByText('Mom gifted you a $20.00 Time Vault!')).toBeTruthy();
    expect(onDismissed).not.toHaveBeenCalled();

    // Error notification can be closed manually.
    await u.click(screen.getByRole('button', { name: /close notification/i }));
    expect(screen.queryByText(/Could not dismiss/)).toBeNull();

    // Second failure shows error again; retrying clears it and hides the banner on success.
    await u.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(await screen.findByText(/Could not dismiss/)).toBeTruthy();
    await u.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText(/Could not dismiss/)).toBeNull());
    await waitFor(() =>
      expect(screen.queryByText('Mom gifted you a $20.00 Time Vault!')).toBeNull(),
    );
    expect(onDismissed).toHaveBeenCalledTimes(1);
  });
});
