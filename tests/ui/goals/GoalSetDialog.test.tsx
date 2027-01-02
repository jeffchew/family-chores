// Tests for the goal dialog (src/web/views/GoalSetDialog.tsx), ADR 0041 section 5. Rendered in
// happy-dom. Only the network calls are replaced. This protects what the kid can and cannot send:
// an amount goal needs $1.00 to $10,000.00 and sends whole cents with the optional name, a reward
// goal sends the reward id and needs a pick, the reward list is the kid's own shop (most expensive
// first, nothing over the cap), editing sends only what changed (and a reward goal cannot change
// its reward), a refusal is explained and the dialog stays open, and a parent's preview sends the
// kid's id.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KidGoal, KidReward } from '../../../src/web/api';
import { openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({
  createGoal: vi.fn(),
  updateGoal: vi.fn(),
  getKidRewards: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  createGoal: mocks.createGoal,
  updateGoal: mocks.updateGoal,
  getKidRewards: mocks.getKidRewards,
}));

import { ApiError } from '../../../src/web/api';
import type { PreviewKid } from '../../../src/web/views/people/ViewAsKid';
import { householdToday, toPickerDate } from '../../../src/web/lib/format';
import { GoalSetDialog, type GoalSetDialogProps } from '../../../src/web/views/goals/GoalSetDialog';

const PREVIEW_KID: PreviewKid = { id: 9, displayName: 'Ava', avatarVersion: 0 };

const onClose = vi.fn();
const onDone = vi.fn();

function reward(id: number, title: string, priceCents: number): KidReward {
  return {
    id,
    title,
    description: '',
    priceCents,
    dailyLimit: 1,
    icon: null,
    sound: null,
  };
}

const shop = [
  reward(1, 'Ice cream', 500),
  reward(2, 'Lego set', 6000),
  reward(3, 'Dream trip', 2_000_000),
];

function shopAnswer(rewards: KidReward[]) {
  return {
    rewards,
    shopEnabled: true,
    availableCents: 0,
    reservedCents: 0,
    pending: [],
    bought: [],
  };
}

function show(over: Partial<GoalSetDialogProps> = {}) {
  return render(<GoalSetDialog countedCents={0} onClose={onClose} onDone={onDone} {...over} />);
}

const dialog = (): HTMLElement => {
  const open = openDialog();
  if (!open) throw new Error('No dialog is open');
  return open;
};

/** The primary button of the open dialog ("Set goal" or "Save changes"). */
const submit = (name: string): HTMLButtonElement =>
  within(dialog()).getByRole('button', { name }) as HTMLButtonElement;

const amountGoal: KidGoal = {
  id: 7,
  kind: 'amount',
  title: 'New bike',
  targetCents: 20_000,
  targetDate: householdToday(60),
  createdAt: 0,
  createdBy: 3,
  reached: false,
  readyToBuy: false,
  purchase: 'none',
  reward: null,
};

const rewardGoal: KidGoal = {
  ...amountGoal,
  id: 8,
  kind: 'reward',
  title: 'Lego set',
  targetCents: 6000,
  reward: { id: 2, title: 'Lego set', priceCents: 6000, icon: null, offered: true },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getKidRewards.mockResolvedValue(shopAnswer(shop));
  mocks.createGoal.mockResolvedValue({ id: 1, replay: false });
  mocks.updateGoal.mockResolvedValue({ ok: true });
});

describe('GoalSetDialog: a money amount', () => {
  it('starts on a money amount with Set goal switched off', () => {
    show();
    expect(within(dialog()).getByRole('heading', { name: 'Set a savings goal' })).toBeTruthy();
    expect(within(dialog()).getByLabelText('Target amount')).toBeTruthy();
    expect(submit('Set goal').disabled).toBe(true);
  });

  it('sends the amount in cents with the name, and the date 90 days out when no pace is known', async () => {
    const user = userEvent.setup();
    show();
    await user.type(within(dialog()).getByLabelText('Target amount'), '20.50');
    await user.type(within(dialog()).getByLabelText('Goal name (optional)'), '  New bike ');
    expect(submit('Set goal').disabled).toBe(false);
    await user.click(submit('Set goal'));

    await waitFor(() => expect(mocks.createGoal).toHaveBeenCalledTimes(1));
    expect(mocks.createGoal).toHaveBeenCalledWith(
      {
        kind: 'amount',
        title: 'New bike',
        targetCents: 2050,
        targetDate: householdToday(90),
        clientId: expect.any(String),
      },
      undefined,
    );
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('leaves the name out when the kid typed none, so the Worker names it "Savings goal"', async () => {
    const user = userEvent.setup();
    show();
    await user.type(within(dialog()).getByLabelText('Target amount'), '5');
    await user.click(submit('Set goal'));
    await waitFor(() => expect(mocks.createGoal).toHaveBeenCalled());
    expect(mocks.createGoal.mock.calls[0]![0]).toMatchObject({
      targetCents: 500,
      title: undefined,
    });
  });

  it('fills the amount from a quick chip', async () => {
    const user = userEvent.setup();
    show();
    await user.click(within(dialog()).getByRole('button', { name: '$50.00' }));
    expect((within(dialog()).getByLabelText('Target amount') as HTMLInputElement).value).toBe('50');
    expect(
      within(dialog()).getByRole('button', { name: '$50.00' }).getAttribute('aria-pressed'),
    ).toBe('true');
    await user.click(submit('Set goal'));
    await waitFor(() => expect(mocks.createGoal).toHaveBeenCalled());
    expect(mocks.createGoal.mock.calls[0]![0]).toMatchObject({ targetCents: 5000 });
  });

  it.each([
    ['abc', 'Enter a valid dollar amount'],
    ['0.50', 'Minimum is $1.00'],
    ['10000.01', 'Maximum is $10000.00'],
  ])('refuses "%s" before anything is sent', async (text, message) => {
    const user = userEvent.setup();
    show();
    await user.type(within(dialog()).getByLabelText('Target amount'), text);
    expect(within(dialog()).getByText(new RegExp(message.replace('$', '\\$')))).toBeTruthy();
    expect(submit('Set goal').disabled).toBe(true);
    expect(mocks.createGoal).not.toHaveBeenCalled();
  });

  it('accepts the two edges, $1.00 and $10,000.00', async () => {
    const user = userEvent.setup();
    show();
    const field = within(dialog()).getByLabelText('Target amount');
    await user.type(field, '1');
    expect(submit('Set goal').disabled).toBe(false);
    await user.clear(field);
    await user.type(field, '10000');
    expect(submit('Set goal').disabled).toBe(false);
  });

  it('shows the suggested date in the date field', () => {
    show();
    const date = within(dialog()).getByLabelText('Target date') as HTMLInputElement;
    expect(date.value).toBe(toPickerDate(householdToday(90)));
  });

  it('closes without sending anything on Cancel', async () => {
    const user = userEvent.setup();
    show();
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.createGoal).not.toHaveBeenCalled();
  });

  it('sends the kid id from a parent preview', async () => {
    const user = userEvent.setup();
    show({ preview: PREVIEW_KID });
    await user.type(within(dialog()).getByLabelText('Target amount'), '5');
    await user.click(submit('Set goal'));
    await waitFor(() => expect(mocks.createGoal).toHaveBeenCalled());
    expect(mocks.createGoal.mock.calls[0]![1]).toBe(9);
    expect(mocks.getKidRewards).toHaveBeenCalledWith(9);
  });
});

describe('GoalSetDialog: a reward from the shop', () => {
  async function openRewards() {
    const user = userEvent.setup();
    show({ countedCents: 1500 });
    await user.click(within(dialog()).getByRole('tab', { name: 'A reward from the shop' }));
    return user;
  }

  it('lists the kid’s own rewards, most expensive first, without one over $10,000.00', async () => {
    await openRewards();
    await screen.findByText('Lego set');
    const titles = Array.from(dialog().querySelectorAll('.goal-reward-title')).map(
      (el) => el.textContent,
    );
    expect(titles).toEqual(['Lego set', 'Ice cream']);
    expect(screen.queryByText('Dream trip')).toBeNull();
  });

  it('shows how much of each price the kid already has saved', async () => {
    await openRewards();
    await screen.findByText('Lego set');
    expect(within(dialog()).getByText('You have $15.00 saved')).toBeTruthy();
    expect(within(dialog()).getByText('Have it!')).toBeTruthy();
  });

  it('needs a pick before it can be saved, then sends the reward id', async () => {
    const user = await openRewards();
    await screen.findByText('Lego set');
    expect(submit('Set goal').disabled).toBe(true);
    await user.click(within(dialog()).getByRole('button', { name: /Lego set/ }));
    expect(submit('Set goal').disabled).toBe(false);
    await user.click(submit('Set goal'));

    await waitFor(() => expect(mocks.createGoal).toHaveBeenCalledTimes(1));
    expect(mocks.createGoal).toHaveBeenCalledWith(
      {
        kind: 'reward',
        rewardId: 2,
        targetDate: householdToday(90),
        clientId: expect.any(String),
      },
      undefined,
    );
  });

  it('asks a parent to add a reward when the shop is empty', async () => {
    mocks.getKidRewards.mockResolvedValue(shopAnswer([]));
    await openRewards();
    expect(await screen.findByText('Ask a parent to add a reward you want')).toBeTruthy();
    expect(submit('Set goal').disabled).toBe(true);
  });

  it('shows an empty shop when the shop cannot be read', async () => {
    mocks.getKidRewards.mockRejectedValue(new TypeError('offline'));
    await openRewards();
    expect(await screen.findByText('Ask a parent to add a reward you want')).toBeTruthy();
  });

  it('opens on the reward the kid chose in the Shop', async () => {
    show({ initialRewardId: 1 });
    await screen.findByText('Ice cream');
    const picked = within(dialog()).getByRole('button', { name: /Ice cream/ });
    expect(picked.getAttribute('aria-pressed')).toBe('true');
    expect(submit('Set goal').disabled).toBe(false);
  });
});

describe('GoalSetDialog: a refusal', () => {
  async function trySaving() {
    const user = userEvent.setup();
    show();
    await user.type(within(dialog()).getByLabelText('Target amount'), '5');
    await user.click(submit('Set goal'));
    await waitFor(() => expect(mocks.createGoal).toHaveBeenCalled());
    return user;
  }

  it.each([
    ['goal_exists', 'You already have an active goal. Cancel it first.'],
    ['reward_unavailable', 'That reward is no longer in your shop. Pick a different one.'],
    ['client_id_conflict', 'That goal may have already been created.'],
  ])('explains %s and keeps the dialog open', async (code, message) => {
    mocks.createGoal.mockRejectedValue(new ApiError(409, code));
    await trySaving();
    expect(await screen.findByText(new RegExp(message))).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('gives a general message for anything else, and a retry is a new request', async () => {
    mocks.createGoal.mockRejectedValue(new TypeError('offline'));
    const user = await trySaving();
    expect(await screen.findByText('Could not save your goal. Try again.')).toBeTruthy();

    await user.click(submit('Set goal'));
    await waitFor(() => expect(mocks.createGoal).toHaveBeenCalledTimes(2));
    const first = (mocks.createGoal.mock.calls[0]![0] as { clientId: string }).clientId;
    const second = (mocks.createGoal.mock.calls[1]![0] as { clientId: string }).clientId;
    expect(second).not.toBe(first);
  });
});

describe('GoalSetDialog: editing', () => {
  it('opens an amount goal with its values and no kind switch', () => {
    show({ existingGoal: amountGoal });
    expect(within(dialog()).getByRole('heading', { name: 'Edit your goal' })).toBeTruthy();
    expect((within(dialog()).getByLabelText('Target amount') as HTMLInputElement).value).toBe(
      '200',
    );
    expect(
      (within(dialog()).getByLabelText('Goal name (optional)') as HTMLInputElement).value,
    ).toBe('New bike');
    expect(within(dialog()).queryByRole('tab', { name: 'A reward from the shop' })).toBeNull();
    expect((within(dialog()).getByLabelText('Target date') as HTMLInputElement).value).toBe(
      toPickerDate(amountGoal.targetDate),
    );
  });

  it('sends only what changed', async () => {
    const user = userEvent.setup();
    show({ existingGoal: amountGoal });
    const amount = within(dialog()).getByLabelText('Target amount');
    await user.clear(amount);
    await user.type(amount, '250');
    await user.click(submit('Save changes'));

    await waitFor(() => expect(mocks.updateGoal).toHaveBeenCalledTimes(1));
    expect(mocks.updateGoal).toHaveBeenCalledWith(7, { targetCents: 25_000 }, undefined);
    expect(mocks.createGoal).not.toHaveBeenCalled();
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('turns an emptied name back into "Savings goal"', async () => {
    const user = userEvent.setup();
    show({ existingGoal: amountGoal });
    await user.clear(within(dialog()).getByLabelText('Goal name (optional)'));
    await user.click(submit('Save changes'));
    await waitFor(() => expect(mocks.updateGoal).toHaveBeenCalled());
    expect(mocks.updateGoal).toHaveBeenCalledWith(7, { title: 'Savings goal' }, undefined);
  });

  it('sends nothing when nothing changed, and closes the dialog', async () => {
    const user = userEvent.setup();
    show({ existingGoal: amountGoal });
    await user.click(submit('Save changes'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.updateGoal).not.toHaveBeenCalled();
  });

  it('keeps a reward goal on its reward: the list is locked and only the date can change', async () => {
    show({ existingGoal: rewardGoal });
    await screen.findByText('Lego set');
    expect(within(dialog()).queryByRole('tab', { name: 'A reward from the shop' })).toBeNull();
    for (const button of within(dialog()).getAllByRole('button', { name: /\$/ })) {
      if (button.classList.contains('goal-reward-item')) {
        expect((button as HTMLButtonElement).disabled).toBe(true);
      }
    }
    expect(submit('Save changes').disabled).toBe(false);
  });

  it('uses the stored price for a reward that has left the shop', async () => {
    mocks.getKidRewards.mockResolvedValue(shopAnswer([reward(1, 'Ice cream', 500)]));
    show({ existingGoal: { ...rewardGoal, reward: { ...rewardGoal.reward!, offered: false } } });
    await waitFor(() => expect(mocks.getKidRewards).toHaveBeenCalled());
    expect(submit('Save changes').disabled).toBe(false);
  });

  it('sends the kid id from a parent preview', async () => {
    const user = userEvent.setup();
    show({
      existingGoal: amountGoal,
      preview: PREVIEW_KID,
    });
    const amount = within(dialog()).getByLabelText('Target amount');
    await user.clear(amount);
    await user.type(amount, '300');
    await user.click(submit('Save changes'));
    await waitFor(() => expect(mocks.updateGoal).toHaveBeenCalled());
    expect(mocks.updateGoal).toHaveBeenCalledWith(7, { targetCents: 30_000 }, 9);
  });

  it('explains a refusal and keeps the dialog open', async () => {
    mocks.updateGoal.mockRejectedValue(new ApiError(409, 'goal_not_active'));
    const user = userEvent.setup();
    show({ existingGoal: amountGoal });
    const amount = within(dialog()).getByLabelText('Target amount');
    await user.clear(amount);
    await user.type(amount, '300');
    await user.click(submit('Save changes'));
    expect(await screen.findByText('Could not save your goal. Try again.')).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('shows One-time tag and photo for available one-time rewards and excludes already-claimed ones', async () => {
    const user = userEvent.setup();
    const availableOneTime: KidReward = {
      ...reward(10, 'Nintendo Switch', 30_000),
      oneTime: true,
      imageVersion: 555,
    };
    const boughtOneTime: KidReward = {
      ...reward(11, 'Already Bought Bike', 15_000),
      oneTime: true,
    };
    mocks.getKidRewards.mockResolvedValue({
      ...shopAnswer([availableOneTime, boughtOneTime]),
      bought: [{ rewardId: 11, count: 1, notes: [] }],
    });
    show();
    await user.click(within(dialog()).getByRole('tab', { name: 'A reward from the shop' }));
    expect(await within(dialog()).findByText('Nintendo Switch')).toBeTruthy();
    expect(within(dialog()).getByText('One-time')).toBeTruthy();
    expect(within(dialog()).queryByText('Already Bought Bike')).toBeNull();
    const img = dialog().querySelector('img.reward-media-img') as HTMLImageElement | null;
    expect(img?.getAttribute('src')).toBe('/api/me/rewards/10/image?v=555');
  });
});
