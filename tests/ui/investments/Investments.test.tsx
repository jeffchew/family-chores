// Tests for the kid Investments view (src/web/views/Investments.tsx), rendered in happy-dom
// (ADR 0039): the Savings account and the Time Vault CDs under one ContentSwitcher.
// Only the network calls and the four dialogs are replaced. The dialogs have their own screens, so
// here they are stand-ins that show what they were given and can report "done", which is all the
// view reacts to. These tests protect money wording and the rules around it: interest and bonus
// amounts in dollars, Redeem only when a vault has matured, cancelling early only after typing
// CANCEL, and the parent-only twin of every call in a "View as kid" preview.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  InvestmentCard,
  KidInvestmentsResponse,
  KidSavingsResponse,
  SavingsActivityItem,
} from '../../../src/web/api';
import { SAVINGS_EXPLAINER_PROMPT } from '../../../src/web/lib/savings';
import { INVESTMENT_EXPLAINER_PROMPT } from '../../../src/web/lib/investments';
import { pageButton, pageButtons } from '../helpers';

const mocks = vi.hoisted(() => ({
  getKidSavings: vi.fn(),
  getKidInvestments: vi.fn(),
  getKidGoal: vi.fn(),
  completeGoal: vi.fn(),
  cancelGoal: vi.fn(),
  redeemSavingsInterest: vi.fn(),
  cancelInvestment: vi.fn(),
  playSound: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getKidSavings: mocks.getKidSavings,
  getKidInvestments: mocks.getKidInvestments,
  getKidGoal: mocks.getKidGoal,
  completeGoal: mocks.completeGoal,
  cancelGoal: mocks.cancelGoal,
  redeemSavingsInterest: mocks.redeemSavingsInterest,
  cancelInvestment: mocks.cancelInvestment,
}));
vi.mock('../../../src/web/lib/sounds', () => ({
  playSound: mocks.playSound,
  RANDOM_SOUND: 'random',
}));

// GoalPane and GoalSetDialog are covered by their own tests. Here they are stand-ins that show
// what the view gave them and have one button for each way the view reacts to them.
vi.mock('../../../src/web/views/goals/GoalPane', () => ({
  GoalPane: (p: {
    data: { goal: { id: number } | null };
    theme?: string;
    onSetGoal: () => void;
    onCancelGoal: () => void;
    onCompleteGoal: () => void;
  }) => (
    <div data-testid="goal-pane">
      <span>{`Goal pane stub goal ${p.data.goal?.id ?? 'none'} theme ${p.theme}`}</span>
      <button onClick={p.onSetGoal}>set goal</button>
      <button onClick={p.onCancelGoal}>cancel goal</button>
      <button onClick={p.onCompleteGoal}>complete goal</button>
    </div>
  ),
}));
vi.mock('../../../src/web/views/goals/GoalSetDialog', () => ({
  GoalSetDialog: (p: {
    existingGoal?: { id: number };
    countedCents: number;
    plannerInputs?: object;
    preview?: { id: number };
    onClose: () => void;
    onDone: () => void;
  }) => (
    <div data-testid="goal-set-dialog">
      <span>
        {`goal dialog ${p.existingGoal === undefined ? 'new' : `edit ${p.existingGoal.id}`} counted ${p.countedCents} planner ${p.plannerInputs === undefined ? 'none' : 'some'} preview ${p.preview?.id}`}
      </span>
      <button onClick={p.onDone}>finish goal dialog</button>
      <button onClick={p.onClose}>close goal dialog</button>
    </div>
  ),
}));

// Each dialog stand-in shows the props the view gave it and has one button to finish.
vi.mock('../../../src/web/views/investments/AutoSaveModal', () => ({
  AutoSaveModal: (p: {
    current: { mode: string; value: number };
    availableCents: number;
    preview?: { id: number };
    onDone: (next: { mode: string; value: number }) => void;
    onClose: () => void;
  }) => (
    <div data-testid="auto-save-modal">
      <span>{`auto-save ${JSON.stringify(p.current)} spendable ${p.availableCents} preview ${p.preview?.id}`}</span>
      <button onClick={() => p.onDone({ mode: 'percent', value: 40 })}>finish percent</button>
      <button onClick={() => p.onDone({ mode: 'keep_spendable', value: 500 })}>finish keep</button>
      <button onClick={() => p.onDone({ mode: 'off', value: 0 })}>finish off</button>
      <button onClick={p.onClose}>close auto-save</button>
    </div>
  ),
}));
vi.mock('../../../src/web/views/investments/SavingsTransferModal', () => ({
  SavingsTransferModal: (p: {
    mode: string;
    availableCents: number;
    savingsCents: number;
    onDone: (res: { amountCents: number }) => void;
    onClose: () => void;
  }) => (
    <div data-testid="transfer-modal">
      <span>{`${p.mode} spendable ${p.availableCents} savings ${p.savingsCents}`}</span>
      <button onClick={() => p.onDone({ amountCents: 1250 })}>finish transfer</button>
      <button onClick={p.onClose}>close transfer</button>
    </div>
  ),
}));
vi.mock('../../../src/web/views/investments/BuyInvestmentModal', () => ({
  BuyInvestmentModal: (p: {
    availableCents: number;
    savingsCents: number;
    activeCount?: number;
    initialPrincipalCents?: number;
    initialDurationDays?: number;
    initialSource?: string;
    onDone: () => void;
    onClose: () => void;
  }) => (
    <div data-testid="buy-modal">
      <span>
        {`buy spendable ${p.availableCents} savings ${p.savingsCents} active ${p.activeCount} preset ${p.initialPrincipalCents}/${p.initialDurationDays}/${p.initialSource}`}
      </span>
      <button onClick={p.onDone}>finish buy</button>
      <button onClick={p.onClose}>close buy</button>
    </div>
  ),
}));
vi.mock('../../../src/web/views/investments/RedeemInvestmentModal', () => ({
  RedeemInvestmentModal: (p: {
    cd: { id: number };
    onDone: (res: object) => void;
    onClose: () => void;
  }) => (
    <div data-testid="redeem-modal">
      <span>{`redeem ${p.cd.id}`}</span>
      <button
        onClick={() =>
          p.onDone({
            ok: true,
            id: p.cd.id,
            destination: 'savings',
            principalCents: 1000,
            bonusCents: 100,
            maturityCents: 1100,
            durationDays: 30,
          })
        }
      >
        finish redeem to savings
      </button>
      <button
        onClick={() =>
          p.onDone({
            ok: true,
            id: p.cd.id,
            destination: 'spendable',
            principalCents: 1000,
            bonusCents: 100,
            maturityCents: 1100,
            durationDays: 30,
          })
        }
      >
        finish redeem to spendable
      </button>
      <button onClick={p.onClose}>close redeem</button>
    </div>
  ),
}));

import { ApiError } from '../../../src/web/api';
import { Investments } from '../../../src/web/views/investments/Investments';

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86_400;

function savings(over: Partial<KidSavingsResponse> = {}): KidSavingsResponse {
  return {
    balanceCents: 2000,
    reservedCents: 0,
    availableCents: 2000,
    savingsCents: 5000,
    weeklyRateBps: 100,
    interestCapCents: 50_000,
    currentWeekKey: '2026-W51',
    currentWeekStart: NOW - 2 * DAY,
    currentWeekAvgCents: 4000,
    projectedInterestCents: 0,
    nextPayoutAt: NOW + 3 * DAY,
    claimableWeeks: [],
    unclaimedInterestCents: 0,
    unclaimedWeeksCount: 0,
    lifetimeInterestCents: 0,
    serverNow: NOW,
    recentActivity: [],
    ...over,
  };
}

function vault(over: Partial<InvestmentCard> = {}): InvestmentCard {
  return {
    id: 1,
    kidId: 3,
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
    createdAt: NOW - 10 * DAY,
    maturesAt: NOW + 3 * DAY + 2 * 3600 + 1800,
    resolvedAt: null,
    matured: false,
    ...over,
  };
}

function investments(over: Partial<KidInvestmentsResponse> = {}): KidInvestmentsResponse {
  return {
    balanceCents: 2000,
    reservedCents: 0,
    availableCents: 2000,
    savingsCents: 5000,
    investingCents: 0,
    readyInvestmentsCount: 0,
    lifetimeBonusCents: 0,
    maxActive: 10,
    serverNow: NOW,
    active: [],
    ...over,
  };
}

function activity(over: Partial<SavingsActivityItem> = {}): SavingsActivityItem {
  return {
    id: 1,
    type: 'deposit',
    deltaCents: 500,
    refType: 'savings_transfer',
    refId: '1',
    createdAt: NOW - 3600,
    ...over,
  };
}

// Minimal KidGoalPayload stub — the goal pane is stubbed, so only the shape matters.
const noGoal = {
  goal: null,
  savingsCents: 0,
  vaultsCents: 0,
  countedCents: 0,
  availableCents: 0,
  recent: [],
  plannerInputs: null,
  forecast: null,
  serverNow: Math.floor(Date.now() / 1000),
  today: '2026-01-01',
};

function serve(sav: KidSavingsResponse, inv: KidInvestmentsResponse) {
  mocks.getKidSavings.mockResolvedValue(sav);
  mocks.getKidInvestments.mockResolvedValue(inv);
  mocks.getKidGoal.mockResolvedValue(noGoal);
}

/**
 * Serves the first load, then holds every later reload open, so a test can look at the message a
 * refusal produces without the reload that follows it landing.
 */
function serveFirstLoadOnly(sav: KidSavingsResponse, inv: KidInvestmentsResponse) {
  mocks.getKidSavings.mockResolvedValueOnce(sav).mockReturnValue(new Promise(() => {}));
  mocks.getKidInvestments.mockResolvedValueOnce(inv).mockReturnValue(new Promise(() => {}));
  mocks.getKidGoal.mockResolvedValueOnce(noGoal).mockReturnValue(new Promise(() => {}));
}

function renderView(props: Partial<React.ComponentProps<typeof Investments>> = {}) {
  const onChanged = vi.fn();
  const view = render(<Investments refresh={0} onChanged={onChanged} {...props} />);
  return { ...view, onChanged };
}

const user = () => userEvent.setup();
type User = ReturnType<typeof user>;

async function openVaults(u: User) {
  await u.click(await screen.findByRole('tab', { name: /^Time vaults/ }));
}

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
  // Default: no active goal. Individual tests can override.
  mocks.getKidGoal.mockResolvedValue(noGoal);
});

describe('Investments loading, error and preview', () => {
  it('shows a loading line, then the Savings pane first', async () => {
    let release: () => void = () => undefined;
    mocks.getKidSavings.mockReturnValue(new Promise((r) => (release = () => r(savings()))));
    mocks.getKidInvestments.mockResolvedValue(investments());
    renderView();
    expect(screen.getByText('Loading investments')).toBeTruthy();
    release();
    expect(await screen.findByText('Savings balance')).toBeTruthy();
    expect(screen.queryByText('Loading investments')).toBeNull();
  });

  it('says so when either read fails, and shows no half-loaded numbers', async () => {
    mocks.getKidSavings.mockResolvedValue(savings());
    mocks.getKidInvestments.mockRejectedValue(new ApiError(500, 'server_error'));
    renderView();
    expect(await screen.findByText('Could not load your investments. Try again.')).toBeTruthy();
    expect(screen.queryByText('Loading investments')).toBeNull();
    expect(screen.queryByText('Savings balance')).toBeNull();
  });

  it('reads the kid’s own accounts, and the previewed kid’s when a parent is looking', async () => {
    serve(savings(), investments());
    const { unmount } = renderView();
    await screen.findByText('Savings balance');
    expect(mocks.getKidSavings).toHaveBeenCalledWith(undefined);
    expect(mocks.getKidInvestments).toHaveBeenCalledWith(undefined);
    unmount();

    mocks.getKidSavings.mockClear();
    mocks.getKidInvestments.mockClear();
    renderView({ preview: { id: 9, displayName: 'Maya', avatarVersion: null } });
    await screen.findByText('Savings balance');
    expect(mocks.getKidSavings).toHaveBeenCalledWith(9);
    expect(mocks.getKidInvestments).toHaveBeenCalledWith(9);
  });

  it('reads again when the screen above bumps `refresh`', async () => {
    serve(savings(), investments());
    const onChanged = vi.fn();
    const { rerender } = render(<Investments refresh={0} onChanged={onChanged} />);
    await screen.findByText('Savings balance');
    expect(mocks.getKidSavings).toHaveBeenCalledTimes(1);
    serve(savings({ savingsCents: 7777 }), investments());
    rerender(<Investments refresh={1} onChanged={onChanged} />);
    expect(await screen.findByText('$77.77')).toBeTruthy();
    expect(mocks.getKidSavings).toHaveBeenCalledTimes(2);
  });
});

describe('Investments Savings pane', () => {
  it('shows the balance, the lifetime interest and the cap in dollars', async () => {
    serve(
      savings({ savingsCents: 12_345, lifetimeInterestCents: 678, interestCapCents: 50_000 }),
      investments(),
    );
    renderView();
    await screen.findByText('Savings balance');
    expect(screen.getByText('$123.45')).toBeTruthy();
    expect(screen.getByText('$6.78')).toBeTruthy();
    expect(screen.getByText(/up to\s+\$500\.00\)/)).toBeTruthy();
  });

  it('disables Deposit with nothing spendable and Withdraw with nothing saved', async () => {
    serve(savings({ availableCents: 0, savingsCents: 0 }), investments());
    renderView();
    await screen.findByText('Savings balance');
    expect(pageButton('Deposit').disabled).toBe(true);
    expect(pageButton('Withdraw').disabled).toBe(true);
    expect(pageButton('Make your first deposit').disabled).toBe(true);
  });

  it('enables Deposit and Withdraw once there is money on each side', async () => {
    serve(savings({ availableCents: 1, savingsCents: 1 }), investments());
    renderView();
    await screen.findByText('Savings balance');
    expect(pageButton('Deposit').disabled).toBe(false);
    expect(pageButton('Withdraw').disabled).toBe(false);
  });

  it('opens the transfer dialog in the right direction with both balances', async () => {
    const u = user();
    serve(savings({ availableCents: 2000, savingsCents: 5000 }), investments());
    renderView();
    await screen.findByText('Savings balance');
    await u.click(pageButton('Deposit'));
    expect(screen.getByText('deposit spendable 2000 savings 5000')).toBeTruthy();
    await u.click(screen.getByRole('button', { name: 'close transfer' }));
    expect(screen.queryByTestId('transfer-modal')).toBeNull();
    await u.click(pageButton('Withdraw'));
    expect(screen.getByText('withdraw spendable 2000 savings 5000')).toBeTruthy();
  });

  it('confirms a finished deposit or withdrawal in dollars, reloads and tells the screen above', async () => {
    const u = user();
    serve(savings(), investments());
    const { onChanged } = renderView();
    await screen.findByText('Savings balance');
    await u.click(pageButton('Deposit'));
    await u.click(screen.getByRole('button', { name: 'finish transfer' }));
    expect(await screen.findByText('Deposited $12.50 into Savings.')).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.getKidSavings).toHaveBeenCalledTimes(2));

    await u.click(pageButton('Withdraw'));
    await u.click(screen.getByRole('button', { name: 'finish transfer' }));
    expect(await screen.findByText('Withdrew $12.50 back to Spendable.')).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it('shows the first-deposit invitation when there is no activity yet', async () => {
    serve(savings({ recentActivity: [] }), investments());
    renderView();
    expect(await screen.findByText('Start growing your Savings')).toBeTruthy();
    expect(screen.queryByText('Recent Savings activity')).toBeNull();
  });

  it('labels each activity row and signs the amount', async () => {
    serve(
      savings({
        recentActivity: [
          activity({ id: 1, type: 'deposit', deltaCents: 500, refType: 'savings_transfer' }),
          activity({ id: 2, type: 'deposit', deltaCents: 250, refType: 'auto_save' }),
          activity({ id: 3, type: 'withdraw', deltaCents: -300 }),
          activity({ id: 4, type: 'interest', deltaCents: 12, refId: '2026-W50' }),
          activity({ id: 5, type: 'cd_buy', deltaCents: -1000 }),
          activity({ id: 6, type: 'cd_redeem', deltaCents: 1100 }),
        ],
      }),
      investments(),
    );
    renderView();
    expect(await screen.findByText('Recent Savings activity')).toBeTruthy();
    expect(screen.queryByText('Start growing your Savings')).toBeNull();
    const rows = screen.getAllByText(
      /^(Deposit from Spendable|Auto-saved from earnings|Withdraw to Spendable|Weekly 1% interest \(2026-W50\)|Opened Time Vault|Time Vault redeemed to Savings)$/,
    );
    expect(rows.map((r) => r.textContent)).toEqual([
      'Deposit from Spendable',
      'Auto-saved from earnings',
      'Withdraw to Spendable',
      'Weekly 1% interest (2026-W50)',
      'Opened Time Vault',
      'Time Vault redeemed to Savings',
    ]);
    for (const amount of ['+$5.00', '+$2.50', '-$3.00', '+$0.12', '-$10.00', '+$11.00']) {
      expect(screen.getByText(amount)).toBeTruthy();
    }
  });

  describe('interest tracker', () => {
    it('promises the projected Monday payout when interest is on its way', async () => {
      serve(savings({ savingsCents: 5000, projectedInterestCents: 50 }), investments());
      renderView();
      expect(await screen.findByText('+$0.50')).toBeTruthy();
      expect(
        screen.getByText(/Keep your \$50\.00 in Savings through Sunday night to unlock \+\$0\.50/),
      ).toBeTruthy();
    });

    it('explains an average under $1.00 when savings exist but nothing is projected', async () => {
      serve(savings({ savingsCents: 50, projectedInterestCents: 0 }), investments());
      renderView();
      expect(await screen.findByText(/Mon–Sun average is still under \$1\.00/)).toBeTruthy();
    });

    it('invites a first deposit when there is nothing saved', async () => {
      serve(savings({ savingsCents: 0, projectedInterestCents: 0 }), investments());
      renderView();
      expect(
        await screen.findByText(/Deposit into Savings anytime — money starts earning 1% per week/),
      ).toBeTruthy();
    });

    it('counts down to the next payout and clamps at zero once it has passed', async () => {
      serve(savings({ nextPayoutAt: NOW + 3 * DAY + 2 * 3600 + 1800 }), investments());
      const { unmount } = renderView();
      await screen.findByText('Next payout window');
      expect(screen.getByText(/^3d 2h \d+m left$/)).toBeTruthy();
      unmount();

      serve(savings({ nextPayoutAt: NOW - 100 }), investments());
      renderView();
      await screen.findByText('Next payout window');
      expect(screen.getByText('Ready to redeem!')).toBeTruthy();
    });

    it('only says savings above the cap earn nothing when the balance is over the cap', async () => {
      serve(savings({ savingsCents: 60_000, interestCapCents: 50_000 }), investments());
      const { unmount } = renderView();
      expect(await screen.findByText(/Interest applies to up to \$500\.00/)).toBeTruthy();
      expect(screen.getByText(/Your full \$600\.00 stays safely saved\./)).toBeTruthy();
      unmount();

      serve(savings({ savingsCents: 50_000, interestCapCents: 50_000 }), investments());
      renderView();
      await screen.findByText('Savings balance');
      expect(screen.queryByText(/Interest applies to up to/)).toBeNull();
    });
  });

  describe('claiming weekly interest', () => {
    const owed = savings({ unclaimedInterestCents: 150, unclaimedWeeksCount: 2 });

    it('shows nothing to claim when no interest is owed', async () => {
      serve(savings({ unclaimedInterestCents: 0 }), investments());
      renderView();
      await screen.findByText('Savings balance');
      expect(pageButtons(/^Redeem/)).toHaveLength(0);
      expect(screen.getByRole('tab', { name: 'Savings' })).toBeTruthy();
    });

    it('puts the owed amount on the tab and on the banner, with the number of weeks', async () => {
      serve(owed, investments());
      renderView();
      expect(await screen.findByRole('tab', { name: 'Savings (+$1.50)' })).toBeTruthy();
      expect(screen.getByText('$1.50 in weekly interest is ready!')).toBeTruthy();
      expect(screen.getByText(/Earned across 2 completed weeks\./)).toBeTruthy();
      expect(pageButton('Redeem $1.50 interest')).toBeTruthy();
    });

    it('says "1 completed week" for a single week', async () => {
      serve(savings({ unclaimedInterestCents: 50, unclaimedWeeksCount: 1 }), investments());
      renderView();
      expect(await screen.findByText(/Earned across 1 completed week\./)).toBeTruthy();
    });

    it('redeems, plays a celebration, confirms in dollars and weeks, and reloads', async () => {
      const u = user();
      serve(owed, investments());
      mocks.redeemSavingsInterest.mockResolvedValue({
        ok: true,
        redeemedCents: 150,
        weeksCount: 2,
        weekKeys: ['a', 'b'],
        savingsCents: 5150,
      });
      const { onChanged } = renderView();
      await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));

      expect(
        await screen.findByText(
          'Redeemed $1.50 in weekly interest (2 weeks) straight into your Savings!',
        ),
      ).toBeTruthy();
      expect(mocks.redeemSavingsInterest).toHaveBeenCalledWith(undefined);
      expect(mocks.playSound).toHaveBeenCalledWith('random');
      expect(onChanged).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(mocks.getKidSavings).toHaveBeenCalledTimes(2));
    });

    it('uses the singular for one week', async () => {
      const u = user();
      serve(savings({ unclaimedInterestCents: 50, unclaimedWeeksCount: 1 }), investments());
      mocks.redeemSavingsInterest.mockResolvedValue({
        ok: true,
        redeemedCents: 50,
        weeksCount: 1,
        weekKeys: ['a'],
        savingsCents: 5050,
      });
      renderView();
      await u.click(await screen.findByRole('button', { name: 'Redeem $0.50 interest' }));
      expect(await screen.findByText(/\(1 week\) straight into your Savings!/)).toBeTruthy();
    });

    it('redeems for the previewed kid when a parent is looking', async () => {
      const u = user();
      serve(owed, investments());
      mocks.redeemSavingsInterest.mockResolvedValue({
        ok: true,
        redeemedCents: 150,
        weeksCount: 2,
        weekKeys: [],
        savingsCents: 0,
      });
      renderView({ preview: { id: 9, displayName: 'Maya', avatarVersion: null } });
      await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));
      await waitFor(() => expect(mocks.redeemSavingsInterest).toHaveBeenCalledWith(9));
    });

    it('shows "Redeeming..." and disables the button while the request is on its way', async () => {
      const u = user();
      serve(owed, investments());
      let finish: () => void = () => undefined;
      mocks.redeemSavingsInterest.mockReturnValue(
        new Promise((r) => (finish = () => r({ redeemedCents: 150, weeksCount: 2 }))),
      );
      renderView();
      await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));
      const busy = await screen.findByRole('button', { name: 'Redeeming...' });
      expect((busy as HTMLButtonElement).disabled).toBe(true);
      finish();
      await screen.findByText(/Redeemed \$1\.50 in weekly interest/);
    });

    it('tells the kid when it was already redeemed, and does not report a change', async () => {
      const u = user();
      serveFirstLoadOnly(owed, investments());
      mocks.redeemSavingsInterest.mockRejectedValue(new ApiError(409, 'nothing_to_redeem'));
      const { onChanged } = renderView();
      await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));
      expect(await screen.findByText('Your weekly interest was already redeemed.')).toBeTruthy();
      expect(onChanged).not.toHaveBeenCalled();
      expect(mocks.playSound).not.toHaveBeenCalled();
    });

    it('reloads after a failed redeem so the card shows the true state', async () => {
      const u = user();
      serve(owed, investments());
      mocks.redeemSavingsInterest.mockRejectedValue(new ApiError(409, 'nothing_to_redeem'));
      renderView();
      await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));
      await waitFor(() => expect(mocks.getKidSavings).toHaveBeenCalledTimes(2));
    });

    it('keeps the "already redeemed" message after the reload lands', async () => {
      const u = user();
      serve(owed, investments());
      mocks.redeemSavingsInterest.mockRejectedValue(new ApiError(409, 'nothing_to_redeem'));
      renderView();
      await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));
      await waitFor(() => expect(mocks.getKidSavings).toHaveBeenCalledTimes(2));
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByText('Your weekly interest was already redeemed.')).toBeTruthy();
    });

    it('shows a generic message for any other failure', async () => {
      const u = user();
      serveFirstLoadOnly(owed, investments());
      mocks.redeemSavingsInterest.mockRejectedValue(new TypeError('offline'));
      renderView();
      await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));
      expect(
        await screen.findByText('Could not redeem your interest right now. Try again.'),
      ).toBeTruthy();
    });
  });

  describe('auto-save', () => {
    it('says it is off and offers to set it up', async () => {
      serve(savings({ autoSave: { mode: 'off', value: 0 } }), investments());
      renderView();
      expect(await screen.findByText('Off')).toBeTruthy();
      expect(
        screen.getByText(/^Off — move money from Spendable into Savings manually/),
      ).toBeTruthy();
      expect(pageButton('Set up auto-save')).toBeTruthy();
    });

    it('treats a missing setting as off', async () => {
      serve(savings({ autoSave: undefined }), investments());
      renderView();
      expect(await screen.findByText('Off')).toBeTruthy();
    });

    it('describes a percent rule', async () => {
      serve(savings({ autoSave: { mode: 'percent', value: 25 } }), investments());
      renderView();
      expect(await screen.findByText('25% of earnings')).toBeTruthy();
      expect(
        screen.getByText(
          'Automatically moves 25% of approved chore and bonus earnings straight into Savings.',
        ),
      ).toBeTruthy();
      expect(pageButton('Edit auto-save')).toBeTruthy();
    });

    it('describes a keep-spendable rule in dollars', async () => {
      serve(savings({ autoSave: { mode: 'keep_spendable', value: 500 } }), investments());
      renderView();
      expect(await screen.findByText('Keep $5.00')).toBeTruthy();
      expect(
        screen.getByText('Keeps up to $5.00 in Spendable and sweeps extra earnings into Savings.'),
      ).toBeTruthy();
    });

    it('describes keeping nothing as sweeping everything', async () => {
      serve(savings({ autoSave: { mode: 'keep_spendable', value: 0 } }), investments());
      renderView();
      expect(
        await screen.findByText(
          'Automatically sweeps all approved chore and bonus earnings straight into Savings.',
        ),
      ).toBeTruthy();
    });

    it.each([
      ['finish percent', 'Auto-save active: 40% of approved earnings will move to Savings.'],
      [
        'finish keep',
        'Auto-save active: extra earnings above $5.00 Spendable will move to Savings.',
      ],
      ['finish off', 'Auto-save turned off.'],
    ])('confirms a saved rule (%s), reloads and tells the screen above', async (button, banner) => {
      const u = user();
      serve(savings({ autoSave: { mode: 'percent', value: 25 } }), investments());
      const { onChanged } = renderView({
        preview: { id: 9, displayName: 'Maya', avatarVersion: null },
      });
      await u.click(await screen.findByRole('button', { name: 'Edit auto-save' }));
      expect(
        screen.getByText('auto-save {"mode":"percent","value":25} spendable 2000 preview 9'),
      ).toBeTruthy();
      await u.click(screen.getByRole('button', { name: button }));
      expect(await screen.findByText(banner)).toBeTruthy();
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('auto-save-modal')).toBeNull();
    });

    it('closes without a banner when the dialog is dismissed', async () => {
      const u = user();
      serve(savings(), investments());
      const { onChanged } = renderView();
      await u.click(await screen.findByRole('button', { name: 'Set up auto-save' }));
      await u.click(screen.getByRole('button', { name: 'close auto-save' }));
      expect(screen.queryByTestId('auto-save-modal')).toBeNull();
      expect(onChanged).not.toHaveBeenCalled();
    });
  });

  describe('assistant link', () => {
    it('asks the assistant the Savings question', async () => {
      const u = user();
      const onAskAssistant = vi.fn();
      serve(savings(), investments());
      renderView({ onAskAssistant });
      await u.click(await screen.findByText('Questions about how Savings works?'));
      expect(onAskAssistant).toHaveBeenCalledWith(SAVINGS_EXPLAINER_PROMPT);
    });

    it('has no link when there is no assistant to ask', async () => {
      serve(savings(), investments());
      renderView();
      await screen.findByText('Savings balance');
      expect(screen.queryByText('Questions about how Savings works?')).toBeNull();
    });
  });
});

describe('Investments Time Vaults pane', () => {
  it('shows the empty state and opens the buy dialog from it', async () => {
    const u = user();
    serve(savings(), investments({ active: [] }));
    renderView();
    await openVaults(u);
    expect(await screen.findByText('No active Time Vaults yet')).toBeTruthy();
    // With no vaults the header button is not shown, only the one in the empty state.
    await u.click(pageButton('Open a Time Vault'));
    expect(
      screen.getByText(
        'buy spendable 2000 savings 5000 active 0 preset undefined/undefined/undefined',
      ),
    ).toBeTruthy();
  });

  it('shows what is invested and the bonus earned so far, in dollars', async () => {
    const u = user();
    serve(
      savings(),
      investments({
        investingCents: 3000,
        lifetimeBonusCents: 275,
        maxActive: 10,
        active: [vault({ id: 1 }), vault({ id: 2 })],
      }),
    );
    renderView();
    await openVaults(u);
    expect(await screen.findByText('Currently investing')).toBeTruthy();
    expect(screen.getByText('$30.00')).toBeTruthy();
    expect(screen.getByText('$2.75')).toBeTruthy();
    expect(screen.getByText('2 of 10 active Time Vaults')).toBeTruthy();
  });

  it('shows each vault with principal, maturity, bonus and a countdown', async () => {
    const u = user();
    serve(savings(), investments({ active: [vault()] }));
    renderView();
    await openVaults(u);
    expect(await screen.findByText('$10.00 → $11.00')).toBeTruthy();
    expect(screen.getByText('30-day Time Vault')).toBeTruthy();
    expect(screen.getByText('+$1.00 (+10%)')).toBeTruthy();
    expect(screen.getByText(/^3d 2h \d+m left$/)).toBeTruthy();
    expect(screen.getByText('Invested')).toBeTruthy();
    expect(screen.getByText('At maturity')).toBeTruthy();
    expect(screen.queryByText('From Savings')).toBeNull();
    expect(screen.queryByText('Ready to redeem!')).toBeNull();
  });

  it('marks a vault funded from Savings', async () => {
    const u = user();
    serve(savings(), investments({ active: [vault({ fundingSource: 'savings' })] }));
    renderView();
    await openVaults(u);
    expect(await screen.findByText('From Savings')).toBeTruthy();
  });

  it('marks a parent-gifted vault with a Gift tag and the message, and offers no early cancel', async () => {
    const u = user();
    serve(
      savings(),
      investments({ active: [vault({ isGift: true, giftNote: 'Great week of chores!' })] }),
    );
    renderView();
    await openVaults(u);
    expect(await screen.findByText('Gift')).toBeTruthy();
    expect(screen.getByText('“Great week of chores!”')).toBeTruthy();
    expect(screen.getByText('Gifted')).toBeTruthy();
    expect(screen.queryByText('Invested')).toBeNull();
    expect(pageButton('Redeem').disabled).toBe(true);
    expect(pageButtons('Cancel')).toHaveLength(0);
  });

  it('omits the quote block when a gift has no message, and enables Redeem once matured', async () => {
    const u = user();
    serve(
      savings(),
      investments({
        active: [
          vault({
            isGift: true,
            giftNote: null,
            matured: true,
            maturesAt: NOW - 60,
          }),
        ],
      }),
    );
    renderView();
    await openVaults(u);
    expect(await screen.findByText('Gift')).toBeTruthy();
    expect(screen.queryByText('“”')).toBeNull();
    expect(screen.getByText('Gifted')).toBeTruthy();
    expect(pageButton('Redeem $11.00').disabled).toBe(false);
    expect(pageButtons('Cancel')).toHaveLength(0);
  });

  it('allows early cancel but not redeem before maturity', async () => {
    const u = user();
    serve(savings(), investments({ active: [vault()] }));
    renderView();
    await openVaults(u);
    await screen.findByText('$10.00 → $11.00');
    expect(pageButton('Redeem').disabled).toBe(true);
    expect(pageButton('Cancel').disabled).toBe(false);
  });

  it('lets a matured vault be redeemed, names the payout, and has no early cancel', async () => {
    const u = user();
    serve(savings(), investments({ active: [vault({ matured: true, maturesAt: NOW - 60 })] }));
    renderView();
    await openVaults(u);
    expect(await screen.findByText('Ready to redeem!')).toBeTruthy();
    expect(pageButton('Redeem $11.00').disabled).toBe(false);
    expect(pageButtons('Cancel')).toHaveLength(0);
    expect(screen.getByRole('tab', { name: 'Time vaults (1)' })).toBeTruthy();
  });

  it('treats a vault whose time has passed as matured even if the Worker has not flagged it', async () => {
    const u = user();
    serve(savings(), investments({ active: [vault({ matured: false, maturesAt: NOW - 1 })] }));
    renderView();
    await openVaults(u);
    expect(await screen.findByText('Ready to redeem!')).toBeTruthy();
    expect(pageButton('Redeem $11.00').disabled).toBe(false);
  });

  it('counts only matured vaults on the tab', async () => {
    serve(
      savings(),
      investments({
        active: [
          vault({ id: 1, matured: true, maturesAt: NOW - 60 }),
          vault({ id: 2 }),
          vault({ id: 3, matured: true, maturesAt: NOW - 5 }),
        ],
      }),
    );
    renderView();
    expect(await screen.findByRole('tab', { name: 'Time vaults (2)' })).toBeTruthy();
  });

  it('has no count on the tab when nothing is ready', async () => {
    serve(savings(), investments({ active: [vault()] }));
    renderView();
    expect(await screen.findByRole('tab', { name: 'Time vaults' })).toBeTruthy();
  });

  it('stops offering new vaults at the limit', async () => {
    const u = user();
    serve(savings(), investments({ maxActive: 2, active: [vault({ id: 1 }), vault({ id: 2 })] }));
    renderView();
    await openVaults(u);
    await screen.findByText('2 of 2 active Time Vaults');
    expect(pageButton('Open a Time Vault').disabled).toBe(true);
  });

  it('offers a new vault while there is room, and refreshes when one is opened', async () => {
    const u = user();
    serve(savings(), investments({ active: [vault()] }));
    const { onChanged } = renderView();
    await openVaults(u);
    await u.click(await screen.findByRole('button', { name: 'Open a Time Vault' }));
    expect(screen.getByText(/buy spendable 2000 savings 5000 active 1/)).toBeTruthy();
    await u.click(screen.getByRole('button', { name: 'finish buy' }));
    expect(screen.queryByTestId('buy-modal')).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.getKidInvestments).toHaveBeenCalledTimes(2));
  });

  it('asks the assistant the Time Vault question', async () => {
    const u = user();
    const onAskAssistant = vi.fn();
    serve(savings(), investments());
    renderView({ onAskAssistant });
    await openVaults(u);
    await u.click(await screen.findByText('Questions about how Time Vaults work?'));
    expect(onAskAssistant).toHaveBeenCalledWith(INVESTMENT_EXPLAINER_PROMPT);
  });

  describe('redeeming', () => {
    const ready = investments({
      active: [vault({ id: 4, matured: true, maturesAt: NOW - 60 })],
    });

    it('opens the redeem dialog for that vault', async () => {
      const u = user();
      serve(savings(), ready);
      renderView();
      await openVaults(u);
      await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
      expect(screen.getByText('redeem 4')).toBeTruthy();
      await u.click(screen.getByRole('button', { name: 'close redeem' }));
      expect(screen.queryByTestId('redeem-modal')).toBeNull();
    });

    it('celebrates, names the destination and the bonus in dollars, and refreshes', async () => {
      const u = user();
      serve(savings(), ready);
      const { onChanged } = renderView();
      await openVaults(u);
      await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
      await u.click(screen.getByRole('button', { name: 'finish redeem to savings' }));
      expect(await screen.findByText('Redeemed $11.00 to Savings!')).toBeTruthy();
      expect(screen.getByText(/You got your \$10\.00 back plus a\s+\$1\.00 bonus\./)).toBeTruthy();
      expect(mocks.playSound).toHaveBeenCalledWith('random');
      expect(onChanged).toHaveBeenCalledTimes(1);
    });

    it('says Spendable when the money went there', async () => {
      const u = user();
      serve(savings(), ready);
      renderView();
      await openVaults(u);
      await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
      await u.click(screen.getByRole('button', { name: 'finish redeem to spendable' }));
      expect(await screen.findByText('Redeemed $11.00 to Spendable!')).toBeTruthy();
    });

    it('offers to re-invest the principal only when the bucket it went to can cover it', async () => {
      const u = user();
      // Savings has $50, so a re-invest of $10 from Savings is possible.
      serve(savings({ savingsCents: 5000 }), investments({ ...ready, savingsCents: 5000 }));
      const { unmount } = renderView();
      await openVaults(u);
      await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
      await u.click(screen.getByRole('button', { name: 'finish redeem to savings' }));
      await screen.findByText('Redeemed $11.00 to Savings!');
      expect(pageButton('Re-invest $10.00').disabled).toBe(false);
      unmount();

      // Savings holds only $9.99 after the redeem, so $10.00 cannot be re-invested from it.
      serve(
        savings({ savingsCents: 999, availableCents: 5000 }),
        investments({ ...ready, savingsCents: 999, availableCents: 5000 }),
      );
      renderView();
      await openVaults(u);
      await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
      await u.click(screen.getByRole('button', { name: 'finish redeem to savings' }));
      await screen.findByText('Redeemed $11.00 to Savings!');
      expect(pageButton('Re-invest $10.00').disabled).toBe(true);
    });

    it('re-invest opens the buy dialog preset with the same amount, term and source', async () => {
      const u = user();
      serve(savings({ savingsCents: 5000 }), investments({ ...ready, savingsCents: 5000 }));
      renderView();
      await openVaults(u);
      await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
      await u.click(screen.getByRole('button', { name: 'finish redeem to savings' }));
      await u.click(await screen.findByRole('button', { name: 'Re-invest $10.00' }));
      expect(screen.getByText(/preset 1000\/30\/savings/)).toBeTruthy();
    });

    it('lets the kid dismiss the banner', async () => {
      const u = user();
      serve(savings(), ready);
      renderView();
      await openVaults(u);
      await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
      await u.click(screen.getByRole('button', { name: 'finish redeem to spendable' }));
      await screen.findByText('Redeemed $11.00 to Spendable!');
      await u.click(pageButton('Dismiss'));
      expect(screen.queryByText('Redeemed $11.00 to Spendable!')).toBeNull();
    });
  });

  describe('cancelling early', () => {
    const open = investments({ active: [vault({ id: 8 })] });

    async function startCancel(u: User) {
      await openVaults(u);
      await u.click(await screen.findByRole('button', { name: 'Cancel' }));
      const modal = document.querySelector<HTMLElement>('.cds--modal.is-visible');
      expect(modal).not.toBeNull();
      return modal as HTMLElement;
    }

    it('warns what will be lost, in dollars, and starts disabled', async () => {
      const u = user();
      serve(savings(), open);
      renderView();
      const modal = await startCancel(u);
      expect(within(modal).getByText('Cancel this Time Vault early?')).toBeTruthy();
      expect(within(modal).getByText(/\+\$1\.00/)).toBeTruthy();
      expect(within(modal).getByText(/you will lose/)).toBeTruthy();
      const confirm = within(modal).getByRole('button', { name: 'Cancel Time Vault' });
      expect((confirm as HTMLButtonElement).disabled).toBe(true);
    });

    it('reports the progress toward the bonus', async () => {
      const u = user();
      // Created 10 days ago, matures in ~3.1 days: about 76% of the way.
      serve(savings(), open);
      renderView();
      const modal = await startCancel(u);
      expect(within(modal).getByText(/^\d+%$/)).toBeTruthy();
    });

    it.each(['CANCEL', 'cancel', '  Cancel  '])(
      'accepts %j as the confirmation phrase',
      async (phrase) => {
        const u = user();
        serve(savings(), open);
        renderView();
        const modal = await startCancel(u);
        await u.type(within(modal).getByLabelText('Type CANCEL to confirm'), phrase);
        const confirm = within(modal).getByRole('button', { name: 'Cancel Time Vault' });
        expect((confirm as HTMLButtonElement).disabled).toBe(false);
      },
    );

    it.each(['CANCE', 'cancel it', 'no'])(
      'rejects %j as the confirmation phrase',
      async (phrase) => {
        const u = user();
        serve(savings(), open);
        renderView();
        const modal = await startCancel(u);
        await u.type(within(modal).getByLabelText('Type CANCEL to confirm'), phrase);
        const confirm = within(modal).getByRole('button', { name: 'Cancel Time Vault' });
        expect((confirm as HTMLButtonElement).disabled).toBe(true);
      },
    );

    it('cancels, tells the kid what came back in dollars, and refreshes', async () => {
      const u = user();
      serve(savings(), open);
      mocks.cancelInvestment.mockResolvedValue({
        ok: true,
        id: 8,
        principalCents: 1000,
        balanceCents: 3000,
        savingsCents: 5000,
        investingCents: 0,
      });
      const { onChanged } = renderView({
        preview: { id: 9, displayName: 'Maya', avatarVersion: null },
      });
      const modal = await startCancel(u);
      await u.type(within(modal).getByLabelText('Type CANCEL to confirm'), 'CANCEL');
      await u.click(within(modal).getByRole('button', { name: 'Cancel Time Vault' }));

      expect(
        await screen.findByText('Time Vault cancelled. $10.00 returned to your Spendable balance.'),
      ).toBeTruthy();
      expect(mocks.cancelInvestment).toHaveBeenCalledWith(8, 9);
      expect(onChanged).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(document.querySelector('.cds--modal.is-visible')).toBeNull());
    });

    it('keeps the vault when the kid chooses "Keep investing"', async () => {
      const u = user();
      serve(savings(), open);
      renderView();
      const modal = await startCancel(u);
      await u.click(within(modal).getByRole('button', { name: 'Keep investing' }));
      expect(mocks.cancelInvestment).not.toHaveBeenCalled();
      await waitFor(() => expect(document.querySelector('.cds--modal.is-visible')).toBeNull());
    });

    it('asks for the phrase again each time the dialog opens', async () => {
      const u = user();
      serve(savings(), open);
      renderView();
      let modal = await startCancel(u);
      await u.type(within(modal).getByLabelText('Type CANCEL to confirm'), 'CANCEL');
      await u.click(within(modal).getByRole('button', { name: 'Keep investing' }));
      await waitFor(() => expect(document.querySelector('.cds--modal.is-visible')).toBeNull());
      modal = await startCancel(u);
      expect(
        (within(modal).getByLabelText('Type CANCEL to confirm') as HTMLInputElement).value,
      ).toBe('');
    });

    it.each([
      [
        'already_matured',
        'Good news — this Time Vault already matured! Tap Redeem to collect your bonus.',
      ],
      ['not_active', 'This Time Vault is no longer active.'],
      [
        'gift_locked',
        'A gifted Time Vault stays locked until it matures. Come back then to redeem it.',
      ],
      ['anything_else', 'Could not cancel this Time Vault. Try again.'],
    ])('explains a %s refusal', async (code, message) => {
      const u = user();
      serveFirstLoadOnly(savings(), open);
      mocks.cancelInvestment.mockRejectedValue(new ApiError(409, code));
      const { onChanged } = renderView();
      const modal = await startCancel(u);
      await u.type(within(modal).getByLabelText('Type CANCEL to confirm'), 'CANCEL');
      await u.click(within(modal).getByRole('button', { name: 'Cancel Time Vault' }));
      expect(await screen.findByText(message)).toBeTruthy();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it('keeps the refusal message after the reload lands', async () => {
      const u = user();
      serve(savings(), open);
      mocks.cancelInvestment.mockRejectedValue(new ApiError(409, 'not_active'));
      renderView();
      const modal = await startCancel(u);
      await u.type(within(modal).getByLabelText('Type CANCEL to confirm'), 'CANCEL');
      await u.click(within(modal).getByRole('button', { name: 'Cancel Time Vault' }));
      await waitFor(() => expect(mocks.getKidInvestments).toHaveBeenCalledTimes(2));
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByText('This Time Vault is no longer active.')).toBeTruthy();
    });

    it('shows the generic message when the network fails', async () => {
      const u = user();
      serveFirstLoadOnly(savings(), open);
      mocks.cancelInvestment.mockRejectedValue(new TypeError('offline'));
      renderView();
      const modal = await startCancel(u);
      await u.type(within(modal).getByLabelText('Type CANCEL to confirm'), 'CANCEL');
      await u.click(within(modal).getByRole('button', { name: 'Cancel Time Vault' }));
      expect(await screen.findByText('Could not cancel this Time Vault. Try again.')).toBeTruthy();
    });
  });
});

// The countdown timer. The view reads the clock through `window.setInterval`, so these tests stand
// in for it: they record which timers are running, at what pace, and let a test fire one by hand
// with the clock set to what it wants. Timers at any other pace are left alone, because Testing
// Library polls with its own.
function trackIntervals() {
  const realSet = window.setInterval.bind(window);
  const realClear = window.clearInterval.bind(window);
  const running = new Map<number, { ms: number; tick: () => void }>();
  const started: number[] = [];
  let nextId = 9000;
  vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
    if (ms !== 1000 && ms !== 15_000) return realSet(fn, ms);
    const id = nextId++;
    running.set(id, { ms, tick: fn });
    started.push(ms);
    return id;
  }) as typeof window.setInterval);
  vi.spyOn(window, 'clearInterval').mockImplementation(((id?: number) => {
    if (id !== undefined && running.has(id)) running.delete(id);
    else realClear(id);
  }) as typeof window.clearInterval);
  return { running, started, paces: () => [...running.values()].map((t) => t.ms) };
}

describe('Investments countdown timer', () => {
  afterEach(() => vi.restoreAllMocks());

  async function loaded(sav: KidSavingsResponse, inv: KidInvestmentsResponse) {
    serve(sav, inv);
    renderView();
    await screen.findByText('Savings balance');
  }

  it('runs no timer when there is nothing to count down to', async () => {
    const t = trackIntervals();
    await loaded(savings({ projectedInterestCents: 0 }), investments({ active: [] }));
    expect(t.started).toEqual([]);
  });

  it('runs no timer for a payout that is soon but projects no interest', async () => {
    const t = trackIntervals();
    await loaded(
      savings({ projectedInterestCents: 0, nextPayoutAt: NOW + 600 }),
      investments({ active: [] }),
    );
    expect(t.started).toEqual([]);
  });

  it('ticks every 15 seconds when everything is more than an hour away', async () => {
    const t = trackIntervals();
    await loaded(savings(), investments({ active: [vault()] }));
    expect(t.paces()).toEqual([15_000]);
  });

  it('ticks every 15 seconds for projected interest that is far off', async () => {
    const t = trackIntervals();
    await loaded(
      savings({ projectedInterestCents: 50, nextPayoutAt: NOW + 3 * DAY }),
      investments({ active: [] }),
    );
    expect(t.paces()).toEqual([15_000]);
  });

  it.each([
    ['a vault 1 second away', 1, true],
    ['a vault exactly an hour away', 3600, true],
    ['a vault 3601 seconds away', 3601, false],
    ['a vault that is due this second', 0, false],
    ['a vault already overdue', -5, false],
  ])('picks the pace for %s', async (_name, rem, fast) => {
    const t = trackIntervals();
    await loaded(savings(), investments({ active: [vault({ maturesAt: NOW + rem })] }));
    expect(t.paces()).toEqual([fast ? 1000 : 15_000]);
  });

  it.each([
    ['1 second away', 1, true],
    ['exactly an hour away', 3600, true],
    ['3601 seconds away', 3601, false],
    ['due this second', 0, false],
    ['overdue', -5, false],
  ])('picks the pace for a payout that is %s', async (_name, rem, fast) => {
    const t = trackIntervals();
    await loaded(
      savings({ projectedInterestCents: 50, nextPayoutAt: NOW + rem }),
      investments({ active: [] }),
    );
    expect(t.paces()).toEqual([fast ? 1000 : 15_000]);
  });

  it('goes fast when any one vault is near, not only when all of them are', async () => {
    const t = trackIntervals();
    await loaded(
      savings(),
      investments({
        active: [vault({ id: 1 }), vault({ id: 2, maturesAt: NOW + 600 }), vault({ id: 3 })],
      }),
    );
    expect(t.paces()).toEqual([1000]);
  });

  it('stays slow when the payout is near but a far vault is the only vault and no interest is due', async () => {
    const t = trackIntervals();
    await loaded(
      savings({ projectedInterestCents: 0, nextPayoutAt: NOW + 600 }),
      investments({ active: [vault()] }),
    );
    expect(t.paces()).toEqual([15_000]);
  });

  it('keeps exactly one timer through a reload, and none after leaving', async () => {
    const t = trackIntervals();
    serve(savings(), investments({ active: [vault()] }));
    const onChanged = vi.fn();
    const { rerender, unmount } = render(<Investments refresh={0} onChanged={onChanged} />);
    await screen.findByText('Savings balance');
    expect(t.running.size).toBe(1);
    serve(savings({ savingsCents: 7777 }), investments({ active: [vault()] }));
    rerender(<Investments refresh={1} onChanged={onChanged} />);
    await screen.findByText('$77.77');
    expect(t.running.size).toBe(1);
    expect(t.started.length).toBe(2);
    unmount();
    expect(t.running.size).toBe(0);
  });

  it('speeds up when a tick brings a vault inside the last hour', async () => {
    const t = trackIntervals();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    const u = user();
    serve(savings(), investments({ active: [vault({ maturesAt: NOW + 7200 })] }));
    renderView();
    await openVaults(u);
    expect(await screen.findByText('2h 0m 0s left')).toBeTruthy();
    expect(t.paces()).toEqual([15_000]);
    clock.mockReturnValue((NOW + 4000) * 1000);
    act(() => [...t.running.values()][0]?.tick());
    expect(await screen.findByText('53m 20s left')).toBeTruthy();
    expect(t.paces()).toEqual([1000]);
  });

  it('counts by the server clock, not the device clock, from the first look and on every tick', async () => {
    const t = trackIntervals();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    const u = user();
    const ahead = NOW + 7200;
    serve(
      savings({ serverNow: ahead }),
      investments({ serverNow: ahead, active: [vault({ maturesAt: ahead + 1800 })] }),
    );
    renderView();
    await openVaults(u);
    expect(await screen.findByText('30m 0s left')).toBeTruthy();
    clock.mockReturnValue((NOW + 600) * 1000);
    act(() => [...t.running.values()][0]?.tick());
    expect(await screen.findByText('20m 0s left')).toBeTruthy();
  });
});

describe('Investments reloads that overlap', () => {
  const LOAD_ERROR = 'Could not load your investments. Try again.';

  it('clears the load error when a later read succeeds', async () => {
    mocks.getKidSavings
      .mockRejectedValueOnce(new ApiError(500, 'server_error'))
      .mockResolvedValue(savings());
    mocks.getKidInvestments.mockResolvedValue(investments());
    const onChanged = vi.fn();
    const { rerender } = render(<Investments refresh={0} onChanged={onChanged} />);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    rerender(<Investments refresh={1} onChanged={onChanged} />);
    expect(await screen.findByText('Savings balance')).toBeTruthy();
    expect(screen.queryByText(LOAD_ERROR)).toBeNull();
  });

  it('ignores a slow read that finishes after a newer one has landed', async () => {
    let late: (s: KidSavingsResponse) => void = () => undefined;
    mocks.getKidSavings
      .mockReturnValueOnce(new Promise((r) => (late = r)))
      .mockResolvedValue(savings({ savingsCents: 7777 }));
    mocks.getKidInvestments.mockResolvedValue(investments());
    const onChanged = vi.fn();
    const { rerender } = render(<Investments refresh={0} onChanged={onChanged} />);
    rerender(<Investments refresh={1} onChanged={onChanged} />);
    expect(await screen.findByText('$77.77')).toBeTruthy();
    await act(async () => late(savings({ savingsCents: 1111 })));
    expect(screen.getByText('$77.77')).toBeTruthy();
    expect(screen.queryByText('$11.11')).toBeNull();
  });

  it('ignores a slow read that fails after a newer one has landed', async () => {
    let late: (e: unknown) => void = () => undefined;
    mocks.getKidSavings
      .mockReturnValueOnce(new Promise((_r, rej) => (late = rej)))
      .mockResolvedValue(savings());
    mocks.getKidInvestments.mockResolvedValue(investments());
    const onChanged = vi.fn();
    const { rerender } = render(<Investments refresh={0} onChanged={onChanged} />);
    rerender(<Investments refresh={1} onChanged={onChanged} />);
    await screen.findByText('Savings balance');
    await act(async () => late(new ApiError(500, 'server_error')));
    expect(screen.queryByText(LOAD_ERROR)).toBeNull();
    expect(screen.getByText('Savings balance')).toBeTruthy();
  });
});

describe('Investments redeeming interest again', () => {
  const owed = savings({ unclaimedInterestCents: 150, unclaimedWeeksCount: 2 });
  const paid = { ok: true, redeemedCents: 150, weeksCount: 2, weekKeys: [], savingsCents: 5150 };

  it('clears the last failure as soon as the kid tries again', async () => {
    const u = user();
    serve(owed, investments());
    mocks.redeemSavingsInterest
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValue(paid);
    renderView();
    await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));
    expect(
      await screen.findByText('Could not redeem your interest right now. Try again.'),
    ).toBeTruthy();
    await u.click(screen.getByRole('button', { name: 'Redeem $1.50 interest' }));
    expect(await screen.findByText(/Redeemed \$1\.50 in weekly interest/)).toBeTruthy();
    expect(screen.queryByText('Could not redeem your interest right now. Try again.')).toBeNull();
  });

  it('lets the kid press the button again after a failure', async () => {
    const u = user();
    serve(owed, investments());
    mocks.redeemSavingsInterest.mockRejectedValue(new TypeError('offline'));
    renderView();
    await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));
    await screen.findByText('Could not redeem your interest right now. Try again.');
    await waitFor(() => expect(pageButton('Redeem $1.50 interest').disabled).toBe(false));
  });

  it('gives the generic message for an API refusal with another code', async () => {
    const u = user();
    serveFirstLoadOnly(owed, investments());
    mocks.redeemSavingsInterest.mockRejectedValue(new ApiError(500, 'server_error'));
    renderView();
    await u.click(await screen.findByRole('button', { name: 'Redeem $1.50 interest' }));
    expect(
      await screen.findByText('Could not redeem your interest right now. Try again.'),
    ).toBeTruthy();
    expect(screen.queryByText('Your weekly interest was already redeemed.')).toBeNull();
  });
});

describe('Investments cancelling early, the details', () => {
  const two = investments({ active: [vault({ id: 8 }), vault({ id: 9 })] });
  const refund = {
    ok: true,
    id: 8,
    principalCents: 1000,
    balanceCents: 3000,
    savingsCents: 5000,
    investingCents: 0,
  };
  const visibleModal = () => document.querySelector<HTMLElement>('.cds--modal.is-visible');

  async function startCancel(u: User, index = 0) {
    await openVaults(u);
    const buttons = await screen.findAllByRole('button', { name: 'Cancel' });
    await u.click(buttons[index] as HTMLElement);
    const modal = visibleModal();
    expect(modal).not.toBeNull();
    return modal as HTMLElement;
  }

  async function confirm(u: User, modal: HTMLElement) {
    await u.type(within(modal).getByLabelText('Type CANCEL to confirm'), 'CANCEL');
    await u.click(within(modal).getByRole('button', { name: 'Cancel Time Vault' }));
  }

  it('shows the cancel as under way, locks only that vault and will not be dismissed', async () => {
    const u = user();
    serve(savings(), two);
    let finish: () => void = () => undefined;
    mocks.cancelInvestment.mockReturnValue(new Promise((r) => (finish = () => r(refund))));
    renderView();
    const modal = await startCancel(u);
    await confirm(u, modal);

    const busy = within(modal).getByRole('button', { name: 'Cancelling...' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(within(modal).queryByRole('button', { name: 'Cancel Time Vault' })).toBeNull();
    await u.click(within(modal).getByRole('button', { name: 'Keep investing' }));
    expect(visibleModal()).not.toBeNull();
    expect(pageButtons('Cancel').map((b) => (b as HTMLButtonElement).disabled)).toEqual([
      true,
      false,
    ]);
    expect(mocks.cancelInvestment).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    expect(await screen.findByText(/Time Vault cancelled/)).toBeTruthy();
    await waitFor(() => expect(visibleModal()).toBeNull());
    expect(pageButtons('Cancel').map((b) => (b as HTMLButtonElement).disabled)).toEqual([
      false,
      false,
    ]);
  });

  it('closes the dialog and forgets the phrase after a refusal', async () => {
    const u = user();
    serve(savings(), two);
    mocks.cancelInvestment.mockRejectedValue(new ApiError(409, 'not_active'));
    renderView();
    const modal = await startCancel(u);
    await confirm(u, modal);
    await screen.findByText('This Time Vault is no longer active.');
    await waitFor(() => expect(visibleModal()).toBeNull());
    const again = await startCancel(u);
    expect((within(again).getByLabelText('Type CANCEL to confirm') as HTMLInputElement).value).toBe(
      '',
    );
  });

  it('clears an earlier refusal when the next cancel goes through', async () => {
    const u = user();
    serve(savings(), two);
    mocks.cancelInvestment
      .mockRejectedValueOnce(new ApiError(409, 'not_active'))
      .mockResolvedValue(refund);
    renderView();
    await confirm(u, await startCancel(u));
    await screen.findByText('This Time Vault is no longer active.');
    await waitFor(() => expect(visibleModal()).toBeNull());
    await confirm(u, await startCancel(u));
    expect(await screen.findByText(/Time Vault cancelled/)).toBeTruthy();
    expect(screen.queryByText('This Time Vault is no longer active.')).toBeNull();
  });

  it('takes the Redeemed banner away when a vault is cancelled', async () => {
    const u = user();
    serve(
      savings(),
      investments({
        active: [vault({ id: 4, matured: true, maturesAt: NOW - 60 }), vault({ id: 8 })],
      }),
    );
    mocks.cancelInvestment.mockResolvedValue(refund);
    renderView();
    await openVaults(u);
    await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
    await u.click(screen.getByRole('button', { name: 'finish redeem to spendable' }));
    await screen.findByText('Redeemed $11.00 to Spendable!');
    await confirm(u, await startCancel(u));
    expect(await screen.findByText(/Time Vault cancelled/)).toBeTruthy();
    expect(screen.queryByText('Redeemed $11.00 to Spendable!')).toBeNull();
  });

  it('gives the generic message for a plain error that only carries a code', async () => {
    const u = user();
    serveFirstLoadOnly(savings(), two);
    mocks.cancelInvestment.mockRejectedValue(
      Object.assign(new Error('boom'), { code: 'already_matured' }),
    );
    renderView();
    await confirm(u, await startCancel(u));
    expect(await screen.findByText('Could not cancel this Time Vault. Try again.')).toBeTruthy();
  });

  it('lets the kid close the cancelled banner', async () => {
    const u = user();
    serve(savings(), two);
    mocks.cancelInvestment.mockResolvedValue(refund);
    renderView();
    await confirm(u, await startCancel(u));
    await screen.findByText(/Time Vault cancelled/);
    await u.click(screen.getByRole('button', { name: 'close notification' }));
    expect(screen.queryByText(/Time Vault cancelled/)).toBeNull();
  });

  describe('clearing the way when a vault is redeemed', () => {
    const mixed = investments({
      active: [vault({ id: 4, matured: true, maturesAt: NOW - 60 }), vault({ id: 8 })],
    });

    it('takes the cancelled banner away when Redeem is pressed', async () => {
      const u = user();
      serve(savings(), mixed);
      mocks.cancelInvestment.mockResolvedValue(refund);
      renderView();
      await confirm(u, await startCancel(u));
      await screen.findByText(/Time Vault cancelled/);
      await u.click(screen.getByRole('button', { name: 'Redeem $11.00' }));
      expect(screen.queryByText(/Time Vault cancelled/)).toBeNull();
    });

    it('takes an earlier error away when Redeem is pressed', async () => {
      const u = user();
      serve(savings(), mixed);
      mocks.cancelInvestment.mockRejectedValue(new ApiError(409, 'not_active'));
      renderView();
      await confirm(u, await startCancel(u));
      await screen.findByText('This Time Vault is no longer active.');
      await u.click(screen.getByRole('button', { name: 'Redeem $11.00' }));
      expect(screen.queryByText('This Time Vault is no longer active.')).toBeNull();
    });
  });
});

describe('Investments Goal pane', () => {
  const withGoal = {
    ...noGoal,
    goal: { id: 5 },
    countedCents: 1234,
    plannerInputs: { weekly: 100 },
  };
  const visibleModal = () => document.querySelector<HTMLElement>('.cds--modal.is-visible');
  const kid = { id: 9, displayName: 'Maya', avatarVersion: null };

  async function openGoal(u: User) {
    await u.click(await screen.findByRole('tab', { name: 'Goal' }));
  }

  it('shows the goal pane only on its own tab, with the goal and the theme', async () => {
    const u = user();
    serve(savings(), investments());
    mocks.getKidGoal.mockResolvedValue(withGoal);
    renderView({ theme: 'g10' });
    await screen.findByText('Savings balance');
    expect(screen.queryByTestId('goal-pane')).toBeNull();
    await openGoal(u);
    expect(screen.getByText('Goal pane stub goal 5 theme g10')).toBeTruthy();
    expect(screen.queryByText('Savings balance')).toBeNull();
    await openVaults(u);
    expect(screen.queryByTestId('goal-pane')).toBeNull();
  });

  it('uses the dark theme unless told otherwise', async () => {
    const u = user();
    serve(savings(), investments());
    renderView();
    await openGoal(u);
    expect(screen.getByText('Goal pane stub goal none theme g100')).toBeTruthy();
  });

  it.each([
    ['goal', 'Goal pane stub goal none'],
    ['vaults', 'Currently investing'],
    ['savings', 'Savings balance'],
  ] as const)('opens on the %s tab when asked to', async (initialPane, text) => {
    serve(savings(), investments());
    renderView({ initialPane });
    expect(await screen.findByText(new RegExp(text))).toBeTruthy();
  });

  it('opens the set-goal dialog for a new goal with nothing to edit', async () => {
    const u = user();
    serve(savings(), investments());
    mocks.getKidGoal.mockResolvedValue({ ...noGoal, countedCents: 40, plannerInputs: null });
    renderView();
    expect(screen.queryByTestId('goal-set-dialog')).toBeNull();
    await openGoal(u);
    await u.click(screen.getByRole('button', { name: 'set goal' }));
    expect(
      screen.getByText('goal dialog new counted 40 planner none preview undefined'),
    ).toBeTruthy();
  });

  it('opens the set-goal dialog on the current goal, the counted money and the previewed kid', async () => {
    const u = user();
    serve(savings(), investments());
    mocks.getKidGoal.mockResolvedValue(withGoal);
    renderView({ preview: kid });
    await openGoal(u);
    await u.click(screen.getByRole('button', { name: 'set goal' }));
    expect(screen.getByText('goal dialog edit 5 counted 1234 planner some preview 9')).toBeTruthy();
  });

  it('closes the set-goal dialog without reading again', async () => {
    const u = user();
    serve(savings(), investments());
    renderView();
    await openGoal(u);
    await u.click(screen.getByRole('button', { name: 'set goal' }));
    await u.click(screen.getByRole('button', { name: 'close goal dialog' }));
    expect(screen.queryByTestId('goal-set-dialog')).toBeNull();
    expect(mocks.getKidGoal).toHaveBeenCalledTimes(1);
  });

  it('closes the set-goal dialog and reads the goal again when it is saved', async () => {
    const u = user();
    serve(savings(), investments());
    renderView();
    await openGoal(u);
    await u.click(screen.getByRole('button', { name: 'set goal' }));
    await u.click(screen.getByRole('button', { name: 'finish goal dialog' }));
    expect(screen.queryByTestId('goal-set-dialog')).toBeNull();
    await waitFor(() => expect(mocks.getKidGoal).toHaveBeenCalledTimes(2));
  });

  describe('completing the goal', () => {
    it('completes it for the previewed kid, celebrates, reads again and tells the screen above', async () => {
      const u = user();
      serve(savings(), investments());
      mocks.getKidGoal.mockResolvedValue(withGoal);
      mocks.completeGoal.mockResolvedValue({ ok: true });
      const { onChanged } = renderView({ preview: kid });
      await openGoal(u);
      await u.click(screen.getByRole('button', { name: 'complete goal' }));
      expect(await screen.findByText('Goal completed! 🎉')).toBeTruthy();
      expect(mocks.completeGoal).toHaveBeenCalledWith(5, 9);
      expect(mocks.playSound).toHaveBeenCalledWith('random');
      expect(onChanged).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(mocks.getKidGoal).toHaveBeenCalledTimes(2));
    });

    it('says so when it fails, and does not celebrate', async () => {
      const u = user();
      serve(savings(), investments());
      mocks.getKidGoal.mockResolvedValue(withGoal);
      mocks.completeGoal.mockRejectedValue(new ApiError(500, 'server_error'));
      const { onChanged } = renderView();
      await openGoal(u);
      await u.click(screen.getByRole('button', { name: 'complete goal' }));
      expect(await screen.findByText('Could not complete the goal. Try again.')).toBeTruthy();
      expect(screen.queryByText('Goal completed! 🎉')).toBeNull();
      expect(mocks.playSound).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
      expect(mocks.getKidGoal).toHaveBeenCalledTimes(1);
    });

    it('does nothing when there is no goal to complete', async () => {
      const u = user();
      serve(savings(), investments());
      renderView();
      await openGoal(u);
      await u.click(screen.getByRole('button', { name: 'complete goal' }));
      expect(mocks.completeGoal).not.toHaveBeenCalled();
      expect(screen.queryByText('Goal completed! 🎉')).toBeNull();
    });

    it('lets the kid close the banner', async () => {
      const u = user();
      serve(savings(), investments());
      mocks.getKidGoal.mockResolvedValue(withGoal);
      mocks.completeGoal.mockResolvedValue({ ok: true });
      renderView();
      await openGoal(u);
      await u.click(screen.getByRole('button', { name: 'complete goal' }));
      await screen.findByText('Goal completed! 🎉');
      await u.click(screen.getByRole('button', { name: 'close notification' }));
      expect(screen.queryByText('Goal completed! 🎉')).toBeNull();
    });
  });

  describe('cancelling the goal', () => {
    async function askToCancel(u: User) {
      await openGoal(u);
      expect(visibleModal()).toBeNull();
      await u.click(screen.getByRole('button', { name: 'cancel goal' }));
      const modal = visibleModal();
      expect(modal).not.toBeNull();
      return modal as HTMLElement;
    }

    it('asks first, and keeps the goal when the kid says keep going', async () => {
      const u = user();
      serve(savings(), investments());
      mocks.getKidGoal.mockResolvedValue(withGoal);
      renderView();
      const modal = await askToCancel(u);
      expect(within(modal).getByText('Cancel your savings goal?')).toBeTruthy();
      await u.click(within(modal).getByRole('button', { name: 'Keep going' }));
      await waitFor(() => expect(visibleModal()).toBeNull());
      expect(mocks.cancelGoal).not.toHaveBeenCalled();
    });

    it('cancels for the previewed kid, confirms, reads again and tells the screen above', async () => {
      const u = user();
      serve(savings(), investments());
      mocks.getKidGoal.mockResolvedValue(withGoal);
      mocks.cancelGoal.mockResolvedValue({ ok: true });
      const { onChanged } = renderView({ preview: kid });
      const modal = await askToCancel(u);
      await u.click(within(modal).getByRole('button', { name: 'Yes, cancel goal' }));
      expect(await screen.findByText('Goal cancelled.')).toBeTruthy();
      expect(mocks.cancelGoal).toHaveBeenCalledWith(5, 9);
      expect(onChanged).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(visibleModal()).toBeNull());
      await waitFor(() => expect(mocks.getKidGoal).toHaveBeenCalledTimes(2));
    });

    it('closes the question and says so when it fails', async () => {
      const u = user();
      serve(savings(), investments());
      mocks.getKidGoal.mockResolvedValue(withGoal);
      mocks.cancelGoal.mockRejectedValue(new ApiError(500, 'server_error'));
      const { onChanged } = renderView();
      const modal = await askToCancel(u);
      await u.click(within(modal).getByRole('button', { name: 'Yes, cancel goal' }));
      expect(await screen.findByText('Could not cancel the goal. Try again.')).toBeTruthy();
      await waitFor(() => expect(visibleModal()).toBeNull());
      expect(screen.queryByText('Goal cancelled.')).toBeNull();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it('does nothing when there is no goal to cancel', async () => {
      const u = user();
      serve(savings(), investments());
      renderView();
      const modal = await askToCancel(u);
      await u.click(within(modal).getByRole('button', { name: 'Yes, cancel goal' }));
      expect(mocks.cancelGoal).not.toHaveBeenCalled();
      expect(screen.queryByText('Goal cancelled.')).toBeNull();
    });
  });
});

describe('Investments banners and dialogs that close', () => {
  it('lets the kid close the savings banner', async () => {
    const u = user();
    serve(savings(), investments());
    renderView();
    await u.click(await screen.findByRole('button', { name: 'Deposit' }));
    await u.click(screen.getByRole('button', { name: 'finish transfer' }));
    await screen.findByText('Deposited $12.50 into Savings.');
    await u.click(screen.getByRole('button', { name: 'close notification' }));
    expect(screen.queryByText('Deposited $12.50 into Savings.')).toBeNull();
  });

  it('closes the transfer dialog once a deposit is done', async () => {
    const u = user();
    serve(savings(), investments());
    renderView();
    await u.click(await screen.findByRole('button', { name: 'Deposit' }));
    await u.click(screen.getByRole('button', { name: 'finish transfer' }));
    expect(screen.queryByTestId('transfer-modal')).toBeNull();
  });

  it('closes the redeem dialog once a vault is redeemed', async () => {
    const u = user();
    serve(
      savings(),
      investments({ active: [vault({ id: 4, matured: true, maturesAt: NOW - 60 })] }),
    );
    renderView();
    await openVaults(u);
    await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
    await u.click(screen.getByRole('button', { name: 'finish redeem to savings' }));
    expect(screen.queryByTestId('redeem-modal')).toBeNull();
  });

  it('closes the buy dialog when dismissed, and when a vault is opened', async () => {
    const u = user();
    serve(savings(), investments({ active: [vault()] }));
    renderView();
    await openVaults(u);
    await u.click(await screen.findByRole('button', { name: 'Open a Time Vault' }));
    await u.click(screen.getByRole('button', { name: 'close buy' }));
    expect(screen.queryByTestId('buy-modal')).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Open a Time Vault' }));
    await u.click(screen.getByRole('button', { name: 'finish buy' }));
    expect(screen.queryByTestId('buy-modal')).toBeNull();
  });

  it('takes the Redeemed banner away once a new vault is opened', async () => {
    const u = user();
    serve(
      savings({ savingsCents: 5000 }),
      investments({
        savingsCents: 5000,
        active: [vault({ id: 4, matured: true, maturesAt: NOW - 60 })],
      }),
    );
    renderView();
    await openVaults(u);
    await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
    await u.click(screen.getByRole('button', { name: 'finish redeem to savings' }));
    await screen.findByText('Redeemed $11.00 to Savings!');
    await u.click(screen.getByRole('button', { name: 'Re-invest $10.00' }));
    await u.click(screen.getByRole('button', { name: 'finish buy' }));
    expect(screen.queryByText('Redeemed $11.00 to Savings!')).toBeNull();
  });

  it('starts with no banners, dialogs or notices on either pane', async () => {
    const u = user();
    serve(savings(), investments({ active: [vault()] }));
    renderView();
    await screen.findByText('Savings balance');
    expect(document.querySelector('.cds--inline-notification')).toBeNull();
    for (const id of ['auto-save-modal', 'transfer-modal', 'buy-modal', 'redeem-modal']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.queryByTestId('goal-set-dialog')).toBeNull();
    await openVaults(u);
    await screen.findByText('Currently investing');
    expect(document.querySelector('.cds--inline-notification')).toBeNull();
    expect(screen.queryByText(/Time Vault cancelled/)).toBeNull();
    expect(screen.queryByText(/^Redeemed /)).toBeNull();
  });
});

describe('Investments re-invest after a redeem', () => {
  const matured = [vault({ id: 4, matured: true, maturesAt: NOW - 60 })];

  it.each([
    ['savings', 1000, 0, false],
    ['savings', 999, 5000, true],
    ['spendable', 0, 1000, false],
    ['spendable', 5000, 999, true],
  ] as const)(
    'redeemed to %s with $%s in Savings and %s spendable: disabled is %s',
    async (destination, savingsCents, availableCents, disabled) => {
      const u = user();
      // The two reads disagree on purpose: the view must use the Savings read.
      serve(
        savings({ savingsCents, availableCents }),
        investments({ active: matured, savingsCents: 0, availableCents: 0 }),
      );
      renderView();
      await openVaults(u);
      await u.click(await screen.findByRole('button', { name: 'Redeem $11.00' }));
      await u.click(screen.getByRole('button', { name: `finish redeem to ${destination}` }));
      await screen.findByText(/^Redeemed \$11\.00 to /);
      expect(pageButton('Re-invest $10.00').disabled).toBe(disabled);
    },
  );
});

describe('Investments what each dialog is given', () => {
  it('gives the buy dialog the Savings read’s balances', async () => {
    const u = user();
    serve(
      savings({ availableCents: 2000, savingsCents: 5000 }),
      investments({ availableCents: 111, savingsCents: 222, active: [] }),
    );
    renderView();
    await openVaults(u);
    await u.click(await screen.findByRole('button', { name: 'Open a Time Vault' }));
    expect(screen.getByText(/^buy spendable 2000 savings 5000 /)).toBeTruthy();
  });

  it.each([
    ['a vault the Worker flagged ready, with time still on the clock', true, NOW + 600, true],
    ['a vault whose time is exactly now', false, NOW, true],
    ['a vault one second from ready', false, NOW + 1, false],
  ])('treats %s correctly', async (_name, matured, maturesAt, ready) => {
    const u = user();
    serve(savings(), investments({ active: [vault({ matured, maturesAt })] }));
    renderView();
    await openVaults(u);
    await screen.findByText('At maturity');
    expect(pageButton(ready ? 'Redeem $11.00' : 'Redeem').disabled).toBe(!ready);
    expect(screen.queryAllByText('Ready to redeem!').length).toBe(ready ? 1 : 0);
    if (ready) expect(screen.getByRole('tab', { name: 'Time vaults (1)' })).toBeTruthy();
    else expect(screen.getByRole('tab', { name: 'Time vaults' })).toBeTruthy();
  });
});

describe('Investments auto-save tile and activity tags', () => {
  const tagOf = (text: string) => screen.getByText(text).closest('.cds--tag');

  it.each([
    ['savings', 'off', 0, 'Off', 'cds--tag--gray', 'Set up auto-save'],
    ['savings', 'percent', 25, '25% of earnings', 'cds--tag--green', 'Edit auto-save'],
    ['vaults', 'off', 0, 'Off', 'cds--tag--gray', 'Set up auto-save'],
    ['vaults', 'percent', 25, '25% of earnings', 'cds--tag--green', 'Edit auto-save'],
    ['vaults', 'keep_spendable', 500, 'Keep $5.00', 'cds--tag--green', 'Edit auto-save'],
  ] as const)(
    'on the %s pane, %s %s shows %j in %s with a %j button',
    async (pane, mode, value, label, colour, button) => {
      const u = user();
      serve(savings({ autoSave: { mode, value } }), investments());
      renderView();
      if (pane === 'vaults') await openVaults(u);
      await screen.findByText(label);
      expect(tagOf(label)?.classList.contains(colour)).toBe(true);
      await u.click(pageButton(button));
      expect(screen.getByTestId('auto-save-modal')).toBeTruthy();
    },
  );

  it('describes the rule on the vaults pane too', async () => {
    const u = user();
    serve(savings({ autoSave: { mode: 'percent', value: 25 } }), investments());
    renderView();
    await openVaults(u);
    expect(
      await screen.findByText(
        'Automatically moves 25% of approved chore and bonus earnings straight into Savings.',
      ),
    ).toBeTruthy();
  });

  it('colours a zero change green and a withdrawal grey', async () => {
    serve(
      savings({
        recentActivity: [
          activity({ id: 1, deltaCents: 500 }),
          activity({ id: 2, deltaCents: 0 }),
          activity({ id: 3, type: 'withdraw', deltaCents: -300 }),
        ],
      }),
      investments(),
    );
    renderView();
    await screen.findByText('Recent Savings activity');
    const tags = Array.from(document.querySelectorAll('.invest-insight-row .cds--tag'));
    expect(tags.map((t) => t.textContent)).toEqual(['+$5.00', '+$0.00', '-$3.00']);
    expect(tags.map((t) => t.classList.contains('cds--tag--green'))).toEqual([true, true, false]);
    expect(tags.map((t) => t.classList.contains('cds--tag--gray'))).toEqual([false, false, true]);
  });

  it('opens the first deposit from the invitation when there is spendable money', async () => {
    const u = user();
    serve(savings({ recentActivity: [], availableCents: 1 }), investments());
    renderView();
    await screen.findByText('Start growing your Savings');
    expect(pageButton('Make your first deposit').disabled).toBe(false);
    await u.click(pageButton('Make your first deposit'));
    expect(screen.getByText('deposit spendable 1 savings 5000')).toBeTruthy();
  });

  it('keeps the page where it is when an assistant link is followed', async () => {
    const u = user();
    serve(savings(), investments());
    renderView({ onAskAssistant: vi.fn() });
    expect(fireEvent.click(await screen.findByText('Questions about how Savings works?'))).toBe(
      false,
    );
    await openVaults(u);
    expect(fireEvent.click(await screen.findByText('Questions about how Time Vaults work?'))).toBe(
      false,
    );
  });
});
