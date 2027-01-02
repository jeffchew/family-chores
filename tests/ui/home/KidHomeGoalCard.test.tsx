// Tests for the weekly goal card on kid Home (src/web/views/KidHomeGoalCard.tsx), ADR 0041
// section 5a. Rendered in happy-dom. Only the network calls and the sound are replaced. The Worker
// picks the state and does the arithmetic, so these tests protect the words and the buttons for
// each of the nine states, that a button opens the right dialog with the right amount filled in,
// that "Dismiss" hides the card for the rest of the day for that kid only, that there is no card
// when there is no goal or when the read fails, and that a parent's preview reads the kid's data.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoalNudge, GoalNudgeState, KidSavingsResponse } from '../../../src/web/api';
import { openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({
  getGoalNudge: vi.fn(),
  getKidGoal: vi.fn(),
  getKidSavings: vi.fn(),
  completeGoal: vi.fn(),
  playSound: vi.fn(),
  depositToSavings: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getGoalNudge: mocks.getGoalNudge,
  getKidGoal: mocks.getKidGoal,
  getKidSavings: mocks.getKidSavings,
  completeGoal: mocks.completeGoal,
  depositToSavings: mocks.depositToSavings,
}));
vi.mock('../../../src/web/lib/sounds', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/lib/sounds')>()),
  playSound: mocks.playSound,
}));
// The Set a savings goal dialog has its own tests (GoalSetDialog.test.tsx). Here it only reports
// what the card gave it.
vi.mock('../../../src/web/views/goals/GoalSetDialog', () => ({
  GoalSetDialog: (props: {
    countedCents: number;
    existingGoal?: unknown;
    preview?: { id: number };
    onClose: () => void;
    onDone: () => void;
  }) => (
    <div role="dialog" aria-label="Goal dialog">
      <span>{`counted ${props.countedCents} kid ${props.preview?.id ?? 'me'} ${props.existingGoal ? 'editing' : 'new'}`}</span>
      <button onClick={props.onDone}>finish goal</button>
      <button onClick={props.onClose}>close goal</button>
    </div>
  ),
}));

import { householdToday } from '../../../src/web/lib/format';
import { KidHomeGoalCard } from '../../../src/web/views/home/KidHomeGoalCard';

const savings = {
  availableCents: 5000,
  savingsCents: 3000,
  currentWeekAvgCents: 3000,
  currentWeekStart: 0,
  nextPayoutAt: 604_800,
  serverNow: 0,
} as KidSavingsResponse;

function nudge(state: GoalNudgeState, over: Partial<GoalNudge> = {}): GoalNudge {
  return {
    state,
    goalId: 7,
    goalKind: 'amount',
    goalTitle: 'New bike',
    targetCents: 20_000,
    targetDate: '2099-06-01',
    weeklyNeededCents: 800,
    addedThisWeekCents: 0,
    leftToSaveCents: 800,
    availableCents: 5000,
    suggestedDepositCents: 800,
    suggestedWithdrawCents: 0,
    vaultMaturesOn: null,
    extra: null,
    earlyEstimate: false,
    ...over,
  };
}

const onChanged = vi.fn();
const onSeeGoal = vi.fn();
const onOpenChores = vi.fn();
const onOpenRewards = vi.fn();

function show(over: Partial<React.ComponentProps<typeof KidHomeGoalCard>> = {}) {
  return render(
    <KidHomeGoalCard
      kidKey="3"
      refresh={0}
      onChanged={onChanged}
      onSeeGoal={onSeeGoal}
      onOpenChores={onOpenChores}
      onOpenRewards={onOpenRewards}
      {...over}
    />,
  );
}

/** Shows the card for a state and waits until it has loaded. */
async function showState(state: GoalNudgeState, over: Partial<GoalNudge> = {}) {
  mocks.getGoalNudge.mockResolvedValue(nudge(state, over));
  show();
  await screen.findByText('This week\u2019s goal');
}

const button = (name: string | RegExp): HTMLButtonElement =>
  screen.getByRole('button', { name }) as HTMLButtonElement;

// Node can define its own localStorage that hides the one happy-dom provides, so this test brings a
// plain in-memory one.
function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('localStorage', memoryStorage());
  mocks.getKidSavings.mockResolvedValue(savings);
  mocks.getKidGoal.mockResolvedValue({ goal: null, countedCents: 1234, plannerInputs: null });
  mocks.completeGoal.mockResolvedValue({ ok: true });
});

describe('KidHomeGoalCard states', () => {
  it('asks the kid to set a goal when there is none', async () => {
    mocks.getGoalNudge.mockResolvedValue({ state: 'none' });
    show();
    expect(await screen.findByText('Set a savings goal')).toBeTruthy();
    expect(
      screen.getByText('Pick something you want to save for and see how soon you can get it.'),
    ).toBeTruthy();
    expect(screen.queryByText('This week\u2019s goal')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('no goal: Set a goal opens the Set a savings goal dialog right there, not the Goal pane', async () => {
    const user = userEvent.setup();
    mocks.getGoalNudge.mockResolvedValue({ state: 'none' });
    show({ preview: { id: 9, displayName: 'Maya', avatarVersion: null } });
    await screen.findByText('Set a savings goal');
    await user.click(button('Set a goal'));
    const dialog = within(await screen.findByRole('dialog'));
    // A new goal (not an edit), with what the kid has counted and the preview kid passed along.
    expect(dialog.getByText('counted 1234 kid 9 new')).toBeTruthy();
    expect(mocks.getKidGoal).toHaveBeenCalledWith(9);
    expect(onSeeGoal).not.toHaveBeenCalled();
  });

  it('no goal: closing the dialog keeps the prompt', async () => {
    const user = userEvent.setup();
    mocks.getGoalNudge.mockResolvedValue({ state: 'none' });
    show();
    await screen.findByText('Set a savings goal');
    await user.click(button('Set a goal'));
    await user.click(await screen.findByRole('button', { name: 'close goal' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button('Set a goal')).toBeTruthy();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('no goal: saving a goal turns the prompt into the weekly goal card', async () => {
    const user = userEvent.setup();
    mocks.getGoalNudge.mockResolvedValue({ state: 'none' });
    show();
    await screen.findByText('Set a savings goal');
    await user.click(button('Set a goal'));
    mocks.getGoalNudge.mockResolvedValue(nudge('save_more'));
    await user.click(await screen.findByRole('button', { name: 'finish goal' }));
    expect(await screen.findByText('This week\u2019s goal')).toBeTruthy();
    expect(screen.queryByText('Set a savings goal')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('no goal: a failed read says so, opens no dialog and lets the kid try again', async () => {
    const user = userEvent.setup();
    mocks.getGoalNudge.mockResolvedValue({ state: 'none' });
    mocks.getKidGoal.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    show();
    await screen.findByText('Set a savings goal');
    await user.click(button('Set a goal'));
    expect(await screen.findByText('Could not open that right now. Try again.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(button('Set a goal'));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.queryByText('Could not open that right now. Try again.')).toBeNull();
  });

  it('the set-a-goal prompt can be hidden with Dismiss for the rest of the day, for that kid only', async () => {
    const user = userEvent.setup();
    mocks.getGoalNudge.mockResolvedValue({ state: 'none' });
    const first = show();
    await screen.findByText('Set a savings goal');
    await user.click(button('Dismiss'));
    expect(screen.queryByText('Set a savings goal')).toBeNull();
    first.unmount();

    // Same kid, same day: still hidden. Another kid on the device still sees it.
    const same = show();
    await waitFor(() => expect(mocks.getGoalNudge).toHaveBeenCalledTimes(2));
    expect(same.container.textContent).toBe('');
    same.unmount();
    show({ kidKey: '4' });
    expect(await screen.findByText('Set a savings goal')).toBeTruthy();
  });

  it('shows nothing when the read fails', async () => {
    mocks.getGoalNudge.mockRejectedValue(new TypeError('Failed to fetch'));
    const { container } = show();
    await waitFor(() => expect(mocks.getGoalNudge).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('reached: celebrates and opens the Goal pane', async () => {
    const user = userEvent.setup();
    await showState('reached');
    expect(screen.getByText('You reached New bike!')).toBeTruthy();
    await user.click(button('See your goal'));
    expect(onSeeGoal).toHaveBeenCalledTimes(1);
  });

  it('ready_to_buy with Spendable enough: Get it goes straight to the shop', async () => {
    const user = userEvent.setup();
    await showState('ready_to_buy', { goalKind: 'reward', goalTitle: 'Lego set' });
    expect(screen.getByText('You have enough for Lego set!')).toBeTruthy();
    await user.click(button('Get it'));
    expect(onOpenRewards).toHaveBeenCalledTimes(1);
    expect(mocks.getKidSavings).not.toHaveBeenCalled();
  });

  it('ready_to_buy with Savings needed: Get it withdraws exactly that, then goes to the shop', async () => {
    const user = userEvent.setup();
    await showState('ready_to_buy', {
      goalKind: 'reward',
      goalTitle: 'Lego set',
      suggestedWithdrawCents: 650,
    });
    await user.click(button('Get it'));
    await screen.findByText('Withdraw from Savings');
    const dialog = within(openDialog()!);
    expect(dialog.getByText('Withdraw from Savings')).toBeTruthy();
    expect((dialog.getByLabelText('Custom amount ($)') as HTMLInputElement).value).toBe('6.50');
    expect(onOpenRewards).not.toHaveBeenCalled();
  });

  it('waiting_vault: names the payout date, or says it is ready once the date has passed', async () => {
    await showState('waiting_vault', { vaultMaturesOn: '2099-01-15' });
    expect(
      screen.getByText(
        'Almost there! Your Time Vault pays out on Jan 15, then you can get New bike.',
      ),
    ).toBeTruthy();
  });

  it('waiting_vault: a payout date that has passed reads as ready to redeem', async () => {
    await showState('waiting_vault', { vaultMaturesOn: '2000-01-15' });
    expect(
      screen.getByText(
        'Almost there! Your Time Vault is ready to redeem, then you can get New bike.',
      ),
    ).toBeTruthy();
  });

  it('waiting_parent: says so and offers only Dismiss', async () => {
    await showState('waiting_parent', { goalKind: 'reward', goalTitle: 'Lego set' });
    expect(screen.getByText('Waiting for a parent to say yes to Lego set.')).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Dismiss']);
  });

  it('bought: Done finishes the goal, plays the sound and tells Home to read again', async () => {
    const user = userEvent.setup();
    await showState('bought', { goalKind: 'reward', goalTitle: 'Lego set' });
    expect(screen.getByText('You got Lego set!')).toBeTruthy();
    mocks.getGoalNudge.mockResolvedValue({ state: 'none' });
    await user.click(button('Done'));
    expect(mocks.completeGoal).toHaveBeenCalledWith(7, undefined);
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(mocks.playSound).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText('This week\u2019s goal')).toBeNull());
  });

  it('bought: a failed Done says so and keeps the card', async () => {
    const user = userEvent.setup();
    mocks.completeGoal.mockRejectedValue(new Error('boom'));
    await showState('bought', { goalKind: 'reward', goalTitle: 'Lego set' });
    await user.click(button('Done'));
    expect(await screen.findByText('Could not finish the goal right now. Try again.')).toBeTruthy();
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('too_big: gives the weekly amount, never a guilt word, and opens Deposit', async () => {
    const user = userEvent.setup();
    await showState('too_big', { earlyEstimate: true });
    expect(
      screen.getByText(
        'New bike needs about $8.00 a week, which is more than you usually have left over.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Early estimate')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/behind/i);
    expect(screen.queryByRole('button', { name: 'See my plan' })).toBeNull();
    await user.click(button('Deposit'));
    const dialog = within(await waitFor(() => openDialog()!));
    expect(dialog.getByText('Deposit to Savings')).toBeTruthy();
    expect(onSeeGoal).not.toHaveBeenCalled();
  });

  it('too_big with nothing to spend: points to chores instead of an empty Deposit', async () => {
    const user = userEvent.setup();
    await showState('too_big', { availableCents: 0 });
    expect(screen.queryByRole('button', { name: 'Deposit' })).toBeNull();
    await user.click(button('Open my chores'));
    expect(onOpenChores).toHaveBeenCalledTimes(1);
  });

  it('too_big with no deposit day left: asks for a later date', async () => {
    await showState('too_big', { weeklyNeededCents: null });
    expect(
      screen.getByText(
        'New bike comes up before your next deposit day. Pick a later date to see a plan.',
      ),
    ).toBeTruthy();
  });

  it('save_more: shows progress and opens Deposit with the amount left filled in', async () => {
    const user = userEvent.setup();
    await showState('save_more', { addedThisWeekCents: 300, leftToSaveCents: 500 });
    expect(screen.getByText('This week: save $8.00 for New bike')).toBeTruthy();
    expect(screen.getByText('$3.00 of $8.00 saved this week')).toBeTruthy();
    expect(screen.queryByText(/That is all you have to spend/)).toBeNull();
    expect(screen.queryByText('Early estimate')).toBeNull();
    await user.click(button('Save $8.00'));
    const dialog = within(await waitFor(() => openDialog()!));
    expect(dialog.getByText('Deposit to Savings')).toBeTruthy();
    expect((dialog.getByLabelText('Custom amount ($)') as HTMLInputElement).value).toBe('8.00');
  });

  it('save_more with less Spendable than the pace: says what was filled in and why', async () => {
    await showState('save_more', {
      leftToSaveCents: 800,
      suggestedDepositCents: 300,
      availableCents: 300,
    });
    expect(
      screen.getByText('That is all you have to spend right now, so we filled in $3.00.'),
    ).toBeTruthy();
    expect(button('Save $3.00')).toBeTruthy();
  });

  it('save_more: Cancel on the dialog changes nothing', async () => {
    const user = userEvent.setup();
    await showState('save_more');
    await user.click(button('Save $8.00'));
    await waitFor(() => expect(openDialog()).not.toBeNull());
    await user.click(within(openDialog()!).getByRole('button', { name: 'Cancel' }));
    expect(onChanged).not.toHaveBeenCalled();
    expect(mocks.depositToSavings).not.toHaveBeenCalled();
    expect(mocks.getGoalNudge).toHaveBeenCalledTimes(1);
  });

  it('save_more: a deposit made from the card tells Home and reads the card again', async () => {
    const user = userEvent.setup();
    mocks.depositToSavings.mockResolvedValue({
      id: 1,
      replay: false,
      amountCents: 800,
      balanceCents: 4200,
      savingsCents: 3800,
    });
    await showState('save_more');
    await user.click(button('Save $8.00'));
    await waitFor(() => expect(openDialog()).not.toBeNull());
    mocks.getGoalNudge.mockResolvedValue(nudge('on_pace', { addedThisWeekCents: 800 }));
    await user.click(within(openDialog()!).getByRole('button', { name: 'Deposit $8.00' }));
    expect(mocks.depositToSavings.mock.calls[0]![0]).toMatchObject({ amountCents: 800 });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/You saved your \$8\.00 for the week!/)).toBeTruthy();
  });
  it('save_more: says so when the dialog cannot be opened', async () => {
    const user = userEvent.setup();
    mocks.getKidSavings.mockRejectedValue(new TypeError('Failed to fetch'));
    await showState('save_more');
    await user.click(button('Save $8.00'));
    expect(await screen.findByText('Could not open that right now. Try again.')).toBeTruthy();
    expect(openDialog()).toBeNull();
  });

  it('on_pace without an extra: says no more is needed', async () => {
    await showState('on_pace', { addedThisWeekCents: 800, leftToSaveCents: 0 });
    expect(
      screen.getByText("You saved your $8.00 for the week! You're on track for New bike."),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull();
  });

  it('on_pace with a zero pace: says it needs no more this week', async () => {
    await showState('on_pace', { weeklyNeededCents: 0, leftToSaveCents: 0 });
    expect(
      screen.getByText("You're on track for New bike without saving more this week."),
    ).toBeTruthy();
  });

  it('on_pace with an extra: offers it using only the Worker numbers and opens Deposit on it', async () => {
    const user = userEvent.setup();
    await showState('on_pace', {
      addedThisWeekCents: 800,
      leftToSaveCents: 0,
      extra: { cents: 200, daysSooner: 7, interestCents: 48 },
    });
    const extra = screen.getByText(/Want to save a little extra\?/);
    expect(extra.textContent).toContain('an extra $2.00 now');
    expect(extra.textContent).toContain('7 days sooner');
    expect(extra.textContent).toContain('about $0.48 in interest');
    await user.click(button('Save $2.00'));
    const dialog = within(await waitFor(() => openDialog()!));
    expect(dialog.getByRole('button', { name: 'Deposit $2.00' })).toBeTruthy();
  });

  it('on_pace with a one-day extra and no interest drops the interest sentence', async () => {
    await showState('on_pace', {
      addedThisWeekCents: 800,
      extra: { cents: 100, daysSooner: 1, interestCents: 0 },
    });
    const extra = screen.getByText(/Want to save a little extra\?/);
    expect(extra.textContent).toContain('1 day sooner.');
    expect(extra.textContent).not.toContain('interest');
  });

  it('no_spendable: points to chores', async () => {
    const user = userEvent.setup();
    await showState('no_spendable', { availableCents: 0, suggestedDepositCents: 0 });
    expect(screen.getByText('Earn a little this week to keep going toward New bike.')).toBeTruthy();
    await user.click(button('Open my chores'));
    expect(onOpenChores).toHaveBeenCalledTimes(1);
  });

  it('calls an amount goal with the default name "your savings goal"', async () => {
    await showState('reached', { goalTitle: 'Savings goal' });
    expect(screen.getByText('You reached your savings goal!')).toBeTruthy();
  });

  it('only the pace states carry the Early estimate tag', async () => {
    await showState('reached', { earlyEstimate: true });
    expect(screen.queryByText('Early estimate')).toBeNull();
  });
});

describe('KidHomeGoalCard Dismiss', () => {
  it('hides the card for the rest of the day for that kid only', async () => {
    const user = userEvent.setup();
    await showState('no_spendable');
    await user.click(button('Dismiss'));
    expect(screen.queryByText('This week\u2019s goal')).toBeNull();
    expect(localStorage.getItem('goalNudgeHidden:3')).toBe(householdToday());

    // Back on Home the same day: still hidden. Another kid on the same device: shown.
    const first = show({ kidKey: '3' });
    await waitFor(() => expect(mocks.getGoalNudge).toHaveBeenCalledTimes(2));
    expect(first.container.textContent).toBe('');
    first.unmount();
    show({ kidKey: '4' });
    expect(await screen.findByText('This week\u2019s goal')).toBeTruthy();
  });

  it('shows the card again on a later day', async () => {
    localStorage.setItem('goalNudgeHidden:3', '2000-01-01');
    await showState('no_spendable');
    expect(screen.getByText('This week\u2019s goal')).toBeTruthy();
  });
});

describe('KidHomeGoalCard parent preview', () => {
  it('reads the previewed kid\u2019s card and Savings', async () => {
    const user = userEvent.setup();
    mocks.getGoalNudge.mockResolvedValue(nudge('save_more'));
    show({ preview: { id: 4, displayName: 'Maya', avatarVersion: null }, kidKey: '4' });
    await user.click(await screen.findByRole('button', { name: 'Save $8.00' }));
    expect(mocks.getGoalNudge).toHaveBeenCalledWith(4);
    expect(mocks.getKidSavings).toHaveBeenCalledWith(4);
    const dialog = within(await waitFor(() => openDialog()!));
    expect(dialog.getByText("Deposit to Maya's Savings")).toBeTruthy();
  });

  it('reads the card again when Home asks', async () => {
    mocks.getGoalNudge.mockResolvedValue(nudge('save_more'));
    const view = show();
    await screen.findByText('This week\u2019s goal');
    mocks.getGoalNudge.mockResolvedValue(nudge('reached'));
    view.rerender(
      <KidHomeGoalCard
        kidKey="3"
        refresh={1}
        onChanged={onChanged}
        onSeeGoal={onSeeGoal}
        onOpenChores={onOpenChores}
        onOpenRewards={onOpenRewards}
      />,
    );
    expect(await screen.findByText('You reached New bike!')).toBeTruthy();
  });

  it('shows the reward photo and One-time tag on Home for a one-time reward goal', async () => {
    await showState('save_more', {
      goalKind: 'reward',
      goalTitle: 'Nintendo Switch',
      rewardId: 18,
      rewardIcon: 'game-console',
      rewardImageVersion: 777,
      rewardOneTime: true,
    });
    expect(screen.getByText('One-time')).toBeTruthy();
    const img = document.querySelector('img.reward-media-img') as HTMLImageElement | null;
    expect(img?.getAttribute('src')).toBe('/api/me/rewards/18/image?v=777');
  });
});
