// Tests for the interest ready to claim tile on kid Home (src/web/views/KidHomeInterestTile.tsx),
// ADR 0035. Rendered in happy-dom.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RedeemSavingsInterestResponse } from '../../../src/web/api';

const mocks = vi.hoisted(() => ({
  redeemSavingsInterest: vi.fn(),
  playSound: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  redeemSavingsInterest: mocks.redeemSavingsInterest,
}));
vi.mock('../../../src/web/lib/sounds', () => ({
  playSound: mocks.playSound,
  RANDOM_SOUND: 'random',
}));

import { ApiError } from '../../../src/web/api';
import { KidHomeInterestTile } from '../../../src/web/views/home/KidHomeInterestTile';

describe('KidHomeInterestTile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when there is no unclaimed interest', () => {
    const { container } = render(
      <KidHomeInterestTile unclaimedInterestCents={0} unclaimedWeeksCount={0} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders the interest ready banner when unclaimedInterestCents > 0', () => {
    render(<KidHomeInterestTile unclaimedInterestCents={250} unclaimedWeeksCount={1} />);

    expect(screen.getByText('$2.50 in weekly interest is ready!')).toBeTruthy();
    expect(screen.getByText(/Earned across 1 completed week\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Redeem $2.50 interest' })).toBeTruthy();
  });

  it('defaults to 1 completed week if cached balance payload reports 0 weeks', () => {
    render(<KidHomeInterestTile unclaimedInterestCents={125} unclaimedWeeksCount={0} />);

    expect(screen.getByText('$1.25 in weekly interest is ready!')).toBeTruthy();
    expect(screen.getByText(/Earned across 1 completed week\./)).toBeTruthy();
  });

  it('pluralizes completed weeks correctly when more than 1 week is ready', () => {
    render(<KidHomeInterestTile unclaimedInterestCents={500} unclaimedWeeksCount={2} />);

    expect(screen.getByText('$5.00 in weekly interest is ready!')).toBeTruthy();
    expect(screen.getByText(/Earned across 2 completed weeks\./)).toBeTruthy();
  });

  it('redeems interest, prevents double taps, plays sound, shows dismissible success, and calls onClaimed', async () => {
    const user = userEvent.setup();
    const onClaimed = vi.fn();
    let resolveRedeem!: (value: RedeemSavingsInterestResponse) => void;
    mocks.redeemSavingsInterest.mockReturnValue(
      new Promise<RedeemSavingsInterestResponse>((resolve) => {
        resolveRedeem = resolve;
      }),
    );

    const { container } = render(
      <KidHomeInterestTile
        unclaimedInterestCents={250}
        unclaimedWeeksCount={1}
        onClaimed={onClaimed}
      />,
    );

    const redeemButton = screen.getByRole('button', { name: 'Redeem $2.50 interest' });
    await user.click(redeemButton);
    expect(screen.getByRole('button', { name: 'Redeeming...' })).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Redeeming...' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Redeeming...' }));
    expect(mocks.redeemSavingsInterest).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRedeem({
        ok: true,
        redeemedCents: 250,
        weeksCount: 1,
        weekKeys: ['2026-12-14'],
        savingsCents: 25250,
      });
    });

    await waitFor(() => expect(mocks.redeemSavingsInterest).toHaveBeenCalledWith(undefined));
    expect(mocks.playSound).toHaveBeenCalledWith('random');
    expect(onClaimed).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText('Redeemed $2.50 in weekly interest (1 week) straight into your Savings!'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Redeem/ })).toBeNull();

    // Closing the success notification removes the wrapper cleanly.
    await user.click(screen.getByRole('button', { name: /close/i }));
    expect(container.firstChild).toBeNull();
  });

  it('pluralizes multi-week redemption success copy', async () => {
    const user = userEvent.setup();
    mocks.redeemSavingsInterest.mockResolvedValue({
      ok: true,
      redeemedCents: 500,
      weeksCount: 2,
      weekKeys: ['2026-12-07', '2026-12-14'],
      savingsCents: 25500,
    });

    render(<KidHomeInterestTile unclaimedInterestCents={500} unclaimedWeeksCount={2} />);
    await user.click(screen.getByRole('button', { name: 'Redeem $5.00 interest' }));

    expect(
      await screen.findByText(
        'Redeemed $5.00 in weekly interest (2 weeks) straight into your Savings!',
      ),
    ).toBeTruthy();
  });

  it('passes previewId when previewing as kid', async () => {
    const user = userEvent.setup();
    mocks.redeemSavingsInterest.mockResolvedValue({
      ok: true,
      redeemedCents: 300,
      weeksCount: 1,
      weekKeys: ['2026-12-14'],
      savingsCents: 20300,
    });

    render(
      <KidHomeInterestTile previewId={42} unclaimedInterestCents={300} unclaimedWeeksCount={1} />,
    );

    expect(screen.getByText('$3.00 in weekly interest is ready!')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Redeem $3.00 interest' }));
    await waitFor(() => expect(mocks.redeemSavingsInterest).toHaveBeenCalledWith(42));
  });

  it('clears the stale banner, notifies parent, and allows dismissing on nothing_to_redeem', async () => {
    const user = userEvent.setup();
    const onClaimed = vi.fn();
    mocks.redeemSavingsInterest.mockRejectedValue(new ApiError(409, 'nothing_to_redeem'));

    const { container } = render(
      <KidHomeInterestTile
        unclaimedInterestCents={250}
        unclaimedWeeksCount={1}
        onClaimed={onClaimed}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Redeem $2.50 interest' }));

    expect(await screen.findByText('Your weekly interest was already redeemed.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Redeem/ })).toBeNull();
    expect(onClaimed).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /close/i }));
    expect(container.firstChild).toBeNull();
  });

  it('shows a dismissible error and keeps the redeem button available on transient failure', async () => {
    const user = userEvent.setup();
    const onClaimed = vi.fn();
    mocks.redeemSavingsInterest
      .mockRejectedValueOnce(new Error('500 server error'))
      .mockResolvedValueOnce({
        ok: true,
        redeemedCents: 250,
        weeksCount: 1,
        weekKeys: ['2026-12-14'],
        savingsCents: 25250,
      });

    render(
      <KidHomeInterestTile
        unclaimedInterestCents={250}
        unclaimedWeeksCount={1}
        onClaimed={onClaimed}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Redeem $2.50 interest' }));

    expect(
      await screen.findByText('Could not redeem your interest right now. Try again.'),
    ).toBeTruthy();
    expect(onClaimed).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Redeem $2.50 interest' })).toBeTruthy();

    // Retrying clears the error and succeeds.
    await user.click(screen.getByRole('button', { name: 'Redeem $2.50 interest' }));
    expect(
      await screen.findByText(
        'Redeemed $2.50 in weekly interest (1 week) straight into your Savings!',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Could not redeem your interest right now. Try again.')).toBeNull();
  });

  it('reappears if unclaimed interest drops to 0 after a claim and later becomes positive again', async () => {
    const user = userEvent.setup();
    mocks.redeemSavingsInterest.mockResolvedValue({
      ok: true,
      redeemedCents: 250,
      weeksCount: 1,
      weekKeys: ['2026-12-14'],
      savingsCents: 25250,
    });

    const { rerender } = render(
      <KidHomeInterestTile unclaimedInterestCents={250} unclaimedWeeksCount={1} />,
    );
    await user.click(screen.getByRole('button', { name: 'Redeem $2.50 interest' }));
    await screen.findByText(
      'Redeemed $2.50 in weekly interest (1 week) straight into your Savings!',
    );

    // Parent balance refreshes to 0, then next week arrives with $2.50 again.
    rerender(<KidHomeInterestTile unclaimedInterestCents={0} unclaimedWeeksCount={0} />);
    rerender(<KidHomeInterestTile unclaimedInterestCents={250} unclaimedWeeksCount={1} />);
    expect(screen.getByRole('button', { name: 'Redeem $2.50 interest' })).toBeTruthy();
  });
});
