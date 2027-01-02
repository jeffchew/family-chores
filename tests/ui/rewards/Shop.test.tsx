// Tests for the kid Shop view (src/web/views/Shop.tsx), rendered in happy-dom (ADR 0039).
// The network is the only thing replaced: `api` is a mock that answers by URL, so the view runs
// for real. What these tests protect is money and who is allowed to do what: prices shown as
// dollars, Buy disabled when the kid cannot afford it, one clientId per attempt, and the
// parent-only routes used in a "View as kid" preview.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KidReward, KidShopResponse } from '../../../src/web/api';
import { householdToday } from '../../../src/web/lib/format';
import { callsTo, openDialog, pageButton, pageButtons } from '../helpers';

const { apiMock, getKidGoalMock, playSoundMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  getKidGoalMock: vi.fn(),
  playSoundMock: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: apiMock,
  // api.ts calls its own api(), so the goal read is replaced here. It fails unless a test serves it.
  getKidGoal: getKidGoalMock,
}));
vi.mock('../../../src/web/lib/sounds', () => ({
  playSound: playSoundMock,
  RANDOM_SOUND: 'random',
}));
// The Time Vault dialog has its own screen. Here it only needs to report back what it was given.
vi.mock('../../../src/web/views/investments/BuyInvestmentModal', () => ({
  BuyInvestmentModal: (props: {
    availableCents: number;
    savingsCents: number;
    onDone: (res: { principalCents: number; maturityCents: number; maturesAt: number }) => void;
  }) => (
    <div role="dialog" aria-label="Time Vault dialog">
      <span>{`spendable ${props.availableCents} savings ${props.savingsCents}`}</span>
      <button
        onClick={() => props.onDone({ principalCents: 1000, maturityCents: 1100, maturesAt: 0 })}
      >
        finish vault
      </button>
    </div>
  ),
}));
// The Set-goal dialog has its own tests (GoalSetDialog.test.tsx). Here it only reports what the Shop
// gave it.
vi.mock('../../../src/web/views/goals/GoalSetDialog', () => ({
  GoalSetDialog: (props: {
    initialRewardId?: number;
    countedCents: number;
    preview?: { id: number };
    onClose: () => void;
    onDone: () => void;
  }) => (
    <div role="dialog" aria-label="Goal dialog">
      <span>{`reward ${props.initialRewardId} counted ${props.countedCents} kid ${props.preview?.id ?? 'me'}`}</span>
      <button onClick={props.onDone}>finish goal</button>
      <button onClick={props.onClose}>close goal</button>
    </div>
  ),
}));

import { ApiError } from '../../../src/web/api';
import { Shop } from '../../../src/web/views/rewards/Shop';

function reward(over: Partial<KidReward> = {}): KidReward {
  return {
    id: 1,
    title: 'Ice cream',
    description: '',
    priceCents: 250,
    dailyLimit: 1,
    icon: null,
    sound: null,
    ...over,
  };
}

function shop(over: Partial<KidShopResponse> = {}): KidShopResponse {
  return {
    rewards: [reward()],
    shopEnabled: true,
    availableCents: 1000,
    reservedCents: 0,
    pending: [],
    bought: [],
    ...over,
  };
}

/** Answers GET with the current shop and every write with `{}`. `set` changes what GET says next. */
function serve(initial: KidShopResponse) {
  let current = initial;
  apiMock.mockImplementation((method: string) =>
    method === 'GET' ? Promise.resolve(current) : Promise.resolve({}),
  );
  return {
    set(next: KidShopResponse) {
      current = next;
    },
  };
}

/**
 * Like `serve`, but every write fails with `error` and the list read that follows a write never
 * comes back. That freezes the screen at the moment right after the failure, which is where the
 * message the kid is meant to read is on screen. `answered` is how many reads are answered first.
 */
function serveFailingWrites(initial: KidShopResponse, error: () => unknown, answered = 1) {
  let reads = 0;
  apiMock.mockImplementation((method: string) => {
    if (method !== 'GET') return Promise.reject(error());
    reads += 1;
    return reads <= answered ? Promise.resolve(initial) : new Promise(() => undefined);
  });
}

const user = () => userEvent.setup();
type User = ReturnType<typeof user>;

beforeEach(() => {
  apiMock.mockReset();
  getKidGoalMock.mockReset();
  getKidGoalMock.mockRejectedValue(new Error('no goal read'));
  playSoundMock.mockReset();
});

describe('Shop loading, empty and error states', () => {
  it('shows a loading indicator until the shop arrives, then the rewards', async () => {
    let release: (v: KidShopResponse) => void = () => undefined;
    apiMock.mockReturnValue(new Promise<KidShopResponse>((r) => (release = r)));
    render(<Shop />);
    expect(screen.getByText('Loading shop')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Available' })).toBeNull();

    release(shop());
    expect(await screen.findByText('Ice cream')).toBeTruthy();
    expect(screen.queryByText('Loading shop')).toBeNull();
  });

  it('asks for the signed-in kid’s own shop, with no date for today', async () => {
    serve(shop());
    render(<Shop />);
    await screen.findByText('Ice cream');
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/me/rewards');
  });

  it('says so, instead of an endless spinner, when the shop cannot be loaded', async () => {
    apiMock.mockRejectedValue(new ApiError(500, 'server_error'));
    render(<Shop />);
    expect(await screen.findByText('Could not load the shop. Try again.')).toBeTruthy();
    expect(screen.queryByText('Loading shop')).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Available' })).toBeNull();
  });

  it('shows a friendly line when the parent has no rewards, but still offers the Time Vault', async () => {
    serve(shop({ rewards: [] }));
    render(<Shop />);
    expect(await screen.findByText('No rewards yet. Check back later.')).toBeTruthy();
    expect(screen.getByText('Time Vault (CD)')).toBeTruthy();
  });

  it('tells the kid when every reward is already bought or waiting for today', async () => {
    serve(shop({ pending: [{ id: 9, rewardId: 1, kidComment: null }] }));
    render(<Shop />);
    expect(await screen.findByText('Nothing left to buy for this day.')).toBeTruthy();
  });

  it('has an empty Pending and Received tab with their own wording', async () => {
    const u = user();
    serve(shop());
    render(<Shop />);
    await screen.findByText('Ice cream');
    await u.click(screen.getByRole('tab', { name: 'Pending' }));
    expect(await screen.findByText('Nothing is waiting for a parent.')).toBeTruthy();
    await u.click(screen.getByRole('tab', { name: 'Received' }));
    expect(await screen.findByText('No rewards received yet.')).toBeTruthy();
  });
});

describe('Shop money', () => {
  it('shows each price in dollars and cents', async () => {
    serve(
      shop({
        rewards: [
          reward({ id: 1, title: 'Ice cream', priceCents: 250 }),
          reward({ id: 2, title: 'Movie night', priceCents: 1000 }),
        ],
      }),
    );
    render(<Shop />);
    await screen.findByText('Ice cream');
    expect(screen.getByText('$2.50')).toBeTruthy();
    expect(screen.getByText('$10.00')).toBeTruthy();
  });

  it('lists rewards in the order the Worker sent them', async () => {
    serve(
      shop({
        rewards: [
          reward({ id: 2, title: 'Apple' }),
          reward({ id: 3, title: 'Zebra toy' }),
          reward({ id: 1, title: 'Marble' }),
        ],
      }),
    );
    render(<Shop />);
    await screen.findByText('Apple');
    const titles = screen.getAllByText(/^(Apple|Zebra toy|Marble)$/).map((e) => e.textContent);
    expect(titles).toEqual(['Apple', 'Zebra toy', 'Marble']);
  });

  it('disables Buy and explains why when the reward costs more than the kid can spend', async () => {
    serve(shop({ availableCents: 249, rewards: [reward({ priceCents: 250 })] }));
    render(<Shop />);
    await screen.findByText('Ice cream');
    expect(pageButton('Buy').disabled).toBe(true);
    expect(screen.getByText('Not enough money yet.')).toBeTruthy();
  });

  it('lets the kid buy at exactly the price', async () => {
    serve(shop({ availableCents: 250, rewards: [reward({ priceCents: 250 })] }));
    render(<Shop />);
    await screen.findByText('Ice cream');
    expect(pageButton('Buy').disabled).toBe(false);
    expect(screen.queryByText('Not enough money yet.')).toBeNull();
  });

  it('explains the held money only when something is reserved', async () => {
    serve(shop({ availableCents: 700, reservedCents: 300 }));
    const { unmount } = render(<Shop />);
    await screen.findByText('Ice cream');
    expect(screen.getByText(/You can spend \$7\.00 now/)).toBeTruthy();
    unmount();

    serve(shop({ availableCents: 1000, reservedCents: 0 }));
    render(<Shop />);
    await screen.findByText('Ice cream');
    expect(screen.queryByText(/You can spend/)).toBeNull();
  });

  it('needs $5.00 in Spendable or Savings to open a Time Vault, and hands the dialog both balances', async () => {
    const u = user();
    serve(shop({ availableCents: 499 }));
    const { unmount } = render(<Shop savingsCents={0} />);
    await screen.findByText('Ice cream');
    expect(screen.getByText('Save up to $5.00 to open a Time Vault.')).toBeTruthy();
    expect(pageButton('Invest now').disabled).toBe(true);
    unmount();

    // Savings alone is enough.
    serve(shop({ availableCents: 499 }));
    render(<Shop savingsCents={500} />);
    await screen.findByText('Ice cream');
    expect(screen.queryByText('Save up to $5.00 to open a Time Vault.')).toBeNull();
    await u.click(pageButton('Invest now'));
    expect(await screen.findByText('spendable 499 savings 500')).toBeTruthy();
  });

  it('confirms a new Time Vault with its dollar amounts, reloads and tells the screen above', async () => {
    const u = user();
    const onChanged = vi.fn();
    serve(shop());
    render(<Shop savingsCents={0} onChanged={onChanged} />);
    await screen.findByText('Ice cream');
    await u.click(pageButton('Invest now'));
    const reads = callsTo(apiMock, 'GET').length;
    await u.click(screen.getByRole('button', { name: 'finish vault' }));

    expect(await screen.findByText(/Opened a \$10\.00 Time Vault/)).toBeTruthy();
    expect(screen.getByText(/for \$11\.00\./)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Time Vault dialog' })).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(callsTo(apiMock, 'GET').length).toBe(reads + 1));
  });
});

describe('Shop closed', () => {
  it('still lists the rewards but offers no Buy button', async () => {
    serve(shop({ shopEnabled: false }));
    render(<Shop />);
    expect(await screen.findByText('The shop is closed right now')).toBeTruthy();
    expect(screen.getByText('Ice cream')).toBeTruthy();
    expect(pageButtons('Buy')).toHaveLength(0);
    // The Time Vault is "always open", even with the shop closed.
    expect(pageButton('Invest now').disabled).toBe(false);
  });
});

describe('Shop limits and tabs', () => {
  it('shows the daily limit wording', async () => {
    serve(
      shop({
        rewards: [
          reward({ id: 1, title: 'Ice cream', dailyLimit: 1 }),
          reward({ id: 2, title: 'Cookie', dailyLimit: 3 }),
        ],
      }),
    );
    render(<Shop />);
    await screen.findByText('Ice cream');
    expect(screen.getByText('Once a day')).toBeTruthy();
    expect(screen.getByText('Up to 3 a day')).toBeTruthy();
  });

  it('keeps a reward on Available while its limit has room, with counts on the tags', async () => {
    serve(
      shop({
        rewards: [reward({ id: 1, title: 'Cookie', dailyLimit: 3 })],
        pending: [
          { id: 11, rewardId: 1, kidComment: null },
          { id: 12, rewardId: 1, kidComment: null },
        ],
      }),
    );
    render(<Shop />);
    await screen.findByText('Cookie');
    expect(screen.getByText('Awaiting approval x2')).toBeTruthy();
    expect(pageButton('Buy').disabled).toBe(false);
  });

  it('moves a reward off Available once waiting plus bought reach the limit', async () => {
    const u = user();
    serve(
      shop({
        rewards: [reward({ id: 1, title: 'Cookie', dailyLimit: 3 })],
        pending: [{ id: 11, rewardId: 1, kidComment: 'please' }],
        bought: [{ rewardId: 1, count: 2, notes: [] }],
      }),
    );
    render(<Shop />);
    expect(await screen.findByText('Nothing left to buy for this day.')).toBeTruthy();
    expect(pageButtons('Buy')).toHaveLength(0);

    await u.click(screen.getByRole('tab', { name: 'Pending' }));
    expect(await screen.findByText('Awaiting approval x1')).toBeTruthy();
    expect(screen.getByText('Your note: please')).toBeTruthy();
  });

  it('shows Received purchases read-only with both notes', async () => {
    const u = user();
    serve(
      shop({
        bought: [
          {
            rewardId: 1,
            count: 1,
            notes: [{ kidComment: 'for my birthday', reviewComment: 'Enjoy!' }],
          },
        ],
      }),
    );
    render(<Shop />);
    await screen.findByText('Nothing left to buy for this day.');
    await u.click(screen.getByRole('tab', { name: 'Received' }));
    expect(await screen.findByText('Bought')).toBeTruthy();
    expect(screen.getByText('Your note: for my birthday')).toBeTruthy();
    expect(screen.getByText('Parent comments: Enjoy!')).toBeTruthy();
    expect(pageButtons('Buy')).toHaveLength(0);
    expect(pageButtons('Cancel')).toHaveLength(0);
  });
});

describe('Shop buying', () => {
  async function openBuyDialog(u: User) {
    await screen.findByText('Ice cream');
    await u.click(pageButton('Buy'));
    const dialog = openDialog();
    expect(dialog?.getAttribute('aria-label')).toBe('Buy "Ice cream" for $2.50?');
    return dialog as HTMLElement;
  }

  it('asks for confirmation with the price, then sends the request with the kid’s trimmed note', async () => {
    const u = user();
    serve(shop({ rewards: [reward({ sound: 'coin' })] }));
    render(<Shop />);
    const dialog = await openBuyDialog(u);
    expect(within(dialog).getByText('The price is held until a parent decides.')).toBeTruthy();

    await u.type(within(dialog).getByLabelText(/Add a note/), '  my birthday  ');
    await u.click(within(dialog).getByRole('button', { name: 'Send request' }));

    await waitFor(() => expect(callsTo(apiMock, 'POST')).toHaveLength(1));
    const [, url, body] = callsTo(apiMock, 'POST')[0] as [string, string, Record<string, unknown>];
    expect(url).toBe('/api/me/rewards/1/request');
    expect(body.comment).toBe('my birthday');
    expect(body.date).toBeUndefined();
    expect(body.clientId).toMatch(/^[0-9a-f-]{36}$/);
    // The parent's chosen sound plays once the request is accepted.
    await waitFor(() => expect(playSoundMock).toHaveBeenCalledWith('coin'));
  });

  it('leaves the comment out when the note is blank', async () => {
    const u = user();
    serve(shop());
    render(<Shop />);
    const dialog = await openBuyDialog(u);
    await u.type(within(dialog).getByLabelText(/Add a note/), '   ');
    await u.click(within(dialog).getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(callsTo(apiMock, 'POST')).toHaveLength(1));
    const body = (callsTo(apiMock, 'POST')[0] as unknown[])[2] as Record<string, unknown>;
    expect('comment' in body && body.comment !== undefined).toBe(false);
  });

  it('starts every dialog with an empty note', async () => {
    const u = user();
    serve(shop());
    render(<Shop />);
    let dialog = await openBuyDialog(u);
    await u.type(within(dialog).getByLabelText(/Add a note/), 'left over');
    await u.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(openDialog()).toBeNull();
    dialog = await openBuyDialog(u);
    expect((within(dialog).getByLabelText(/Add a note/) as HTMLTextAreaElement).value).toBe('');
  });

  it('sends nothing when the kid closes the dialog', async () => {
    const u = user();
    serve(shop());
    render(<Shop />);
    const dialog = await openBuyDialog(u);
    await u.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(openDialog()).toBeNull();
    expect(callsTo(apiMock, 'POST')).toHaveLength(0);
  });

  it('reloads the list after a buy so the waiting tag and the money match the Worker', async () => {
    const u = user();
    const server = serve(shop());
    render(<Shop />);
    const dialog = await openBuyDialog(u);
    server.set(
      shop({
        availableCents: 750,
        reservedCents: 250,
        pending: [{ id: 5, rewardId: 1, kidComment: null }],
      }),
    );
    await u.click(within(dialog).getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText(/You can spend \$7\.50 now/)).toBeTruthy();
    // The request now waits for a parent, so it has moved from Available to Pending.
    expect(screen.getByText('Nothing left to buy for this day.')).toBeTruthy();
    await u.click(screen.getByRole('tab', { name: 'Pending' }));
    expect(await screen.findByText('Awaiting approval')).toBeTruthy();
  });

  it.each([
    ['insufficient', 409, 'You do not have enough money for that right now.'],
    ['limit_reached', 409, 'You already bought that as many times as allowed today.'],
    ['shop_closed', 409, 'The shop is closed right now.'],
    ['not_found', 404, 'That reward is no longer offered.'],
    ['boom', 400, 'Could not send that. Try again.'],
  ])('explains a %s refusal in plain words', async (code, status, message) => {
    const u = user();
    serveFailingWrites(shop(), () => new ApiError(status, code));
    render(<Shop />);
    const dialog = await openBuyDialog(u);
    await u.click(within(dialog).getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText(message)).toBeTruthy();
  });

  // The list reloads after every buy. That reload must not clear the refusal, or a kid would see
  // it for a blink or not at all.
  it('keeps the refusal message on screen after the list reloads', async () => {
    const u = user();
    apiMock.mockImplementation((method: string) =>
      method === 'GET'
        ? Promise.resolve(shop())
        : Promise.reject(new ApiError(409, 'insufficient')),
    );
    render(<Shop />);
    const dialog = await openBuyDialog(u);
    await u.click(within(dialog).getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(callsTo(apiMock, 'GET').length).toBeGreaterThanOrEqual(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('You do not have enough money for that right now.')).toBeTruthy();
  });

  it('keeps the same clientId when the network drops, so a retry cannot buy twice', async () => {
    const u = user();
    let attempts = 0;
    apiMock.mockImplementation((method: string) => {
      if (method === 'GET') return Promise.resolve(shop());
      attempts += 1;
      return attempts === 1 ? Promise.reject(new TypeError('offline')) : Promise.resolve({});
    });
    render(<Shop />);
    for (const n of [1, 2]) {
      const dialog = await openBuyDialog(u);
      await u.click(within(dialog).getByRole('button', { name: 'Send request' }));
      await waitFor(() => expect(callsTo(apiMock, 'POST')).toHaveLength(n));
      await waitFor(() => expect(openDialog()).toBeNull());
    }
    const ids = callsTo(apiMock, 'POST').map((c) => (c[2] as { clientId: string }).clientId);
    expect(ids[0]).toBe(ids[1]);
  });

  it('keeps the same clientId after a 5xx, but makes a fresh one after a final refusal and after a success', async () => {
    const u = user();
    const outcomes: unknown[] = [
      new ApiError(503, 'unavailable'),
      new ApiError(409, 'insufficient'),
      undefined,
      undefined,
    ];
    apiMock.mockImplementation((method: string) => {
      if (method === 'GET') return Promise.resolve(shop());
      const next = outcomes.shift();
      return next ? Promise.reject(next) : Promise.resolve({});
    });
    render(<Shop />);
    for (let i = 1; i <= 4; i += 1) {
      const dialog = await openBuyDialog(u);
      await u.click(within(dialog).getByRole('button', { name: 'Send request' }));
      await waitFor(() => expect(callsTo(apiMock, 'POST')).toHaveLength(i));
      await waitFor(() => expect(openDialog()).toBeNull());
      // Let the write and the reload that follows it finish before the next tap.
      await waitFor(() => expect(pageButton('Buy').disabled).toBe(false));
    }
    const ids = callsTo(apiMock, 'POST').map((c) => (c[2] as { clientId: string }).clientId);
    expect(ids[1]).toBe(ids[0]); // After a 503 the retry replays the same request.
    expect(ids[2]).not.toBe(ids[1]); // A 409 is final, so the next tap is a new purchase.
    expect(ids[3]).not.toBe(ids[2]); // After a success the next tap is a new purchase too.
  });

  it('disables Buy while the request is on its way, so a double tap cannot send twice', async () => {
    const u = user();
    let finish: () => void = () => undefined;
    apiMock.mockImplementation((method: string) =>
      method === 'GET'
        ? Promise.resolve(shop())
        : new Promise<object>((r) => (finish = () => r({}))),
    );
    render(<Shop />);
    const dialog = await openBuyDialog(u);
    await u.click(within(dialog).getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(callsTo(apiMock, 'POST')).toHaveLength(1));
    expect(pageButton('Buy').disabled).toBe(true);
    finish();
    await waitFor(() => expect(pageButton('Buy').disabled).toBe(false));
    expect(callsTo(apiMock, 'POST')).toHaveLength(1);
  });
});

describe('Shop looking at an earlier day', () => {
  /** Picks a day on the calendar the way a kid does: open it, then tap the day. */
  async function pickDay(u: User, ymd: string) {
    const [y = 0, m = 1, d = 1] = ymd.split('-').map(Number);
    const label = new Intl.DateTimeFormat('en', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(new Date(y, m - 1, d));
    await u.click(screen.getByLabelText('Date'));
    for (let i = 0; i < 2 && !screen.queryByLabelText(label); i += 1) {
      await u.click(screen.getByRole('button', { name: 'Previous month' }));
    }
    await u.click(await screen.findByLabelText(label));
  }

  it('starts on today, with the Today button disabled and no date in the request', async () => {
    serve(shop());
    render(<Shop />);
    await screen.findByText('Ice cream');
    expect(pageButton('Today').disabled).toBe(true);
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/me/rewards');
  });

  it('reads that day by name and sends the date when buying for it', async () => {
    const u = user();
    serve(shop());
    render(<Shop />);
    await screen.findByText('Ice cream');
    const day = householdToday(-2);
    await pickDay(u, day);

    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('GET', `/api/me/rewards?date=${day}`));
    expect(pageButton('Today').disabled).toBe(false);
    await screen.findByText('Ice cream');
    await u.click(pageButton('Buy'));
    await u.click(
      within(openDialog() as HTMLElement).getByRole('button', { name: 'Send request' }),
    );
    await waitFor(() => expect(callsTo(apiMock, 'POST')).toHaveLength(1));
    expect((callsTo(apiMock, 'POST')[0] as unknown[])[2]).toMatchObject({ date: day });
  });

  it('words a limit refusal for an earlier day as "on that day"', async () => {
    const u = user();
    // Two reads are answered: today's, then the picked day's.
    serveFailingWrites(shop(), () => new ApiError(409, 'limit_reached'), 2);
    render(<Shop />);
    await screen.findByText('Ice cream');
    await pickDay(u, householdToday(-1));
    await screen.findByText('Ice cream');
    await u.click(pageButton('Buy'));
    await u.click(
      within(openDialog() as HTMLElement).getByRole('button', { name: 'Send request' }),
    );
    await waitFor(() => expect(callsTo(apiMock, 'POST')).toHaveLength(1));
    expect(
      await screen.findByText('You already bought that as many times as allowed on that day.'),
    ).toBeTruthy();
  });

  it('lets a kid look at a day older than a week but not buy for it', async () => {
    const u = user();
    serve(shop());
    render(<Shop />);
    await screen.findByText('Ice cream');
    await pickDay(u, householdToday(-8));
    expect(
      await screen.findByText(/Days more than 7 days back can only be looked at\./),
    ).toBeTruthy();
    await screen.findByText('Ice cream');
    expect(pageButtons('Buy')).toHaveLength(0);
  });

  it('offers to ask for something forgotten within the last week', async () => {
    const u = user();
    serve(shop());
    render(<Shop />);
    await screen.findByText('Ice cream');
    await pickDay(u, householdToday(-7));
    expect(await screen.findByText(/Bought something and forgot to ask\?/)).toBeTruthy();
    expect(pageButton('Buy')).toBeTruthy();
  });

  it('goes back to today with the Today button', async () => {
    const u = user();
    serve(shop());
    render(<Shop />);
    await screen.findByText('Ice cream');
    await pickDay(u, householdToday(-3));
    await waitFor(() => expect(pageButton('Today').disabled).toBe(false));
    await u.click(pageButton('Today'));
    await waitFor(() => expect(pageButton('Today').disabled).toBe(true));
    await screen.findByText('Ice cream');
    expect(screen.queryByText(/Bought something and forgot to ask/)).toBeNull();
  });
});

describe('Shop cancelling a waiting request', () => {
  const waiting = shop({
    rewards: [reward({ dailyLimit: 2 })],
    pending: [
      { id: 21, rewardId: 1, kidComment: 'first' },
      { id: 22, rewardId: 1, kidComment: 'second' },
    ],
  });

  async function openPending(u: User) {
    await screen.findByRole('tab', { name: 'Pending' });
    await u.click(screen.getByRole('tab', { name: 'Pending' }));
    await screen.findByText('Your note: first');
  }

  it('cancels the oldest request first', async () => {
    const u = user();
    serve(waiting);
    render(<Shop />);
    await openPending(u);
    await u.click(pageButton('Cancel'));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('POST', '/api/me/redemptions/21/cancel'),
    );
  });

  it('says a parent already decided it when the Worker refuses', async () => {
    const u = user();
    serveFailingWrites(waiting, () => new ApiError(409, 'not_pending'));
    render(<Shop />);
    await openPending(u);
    await u.click(pageButton('Cancel'));
    expect(
      await screen.findByText('A parent already decided that one, so it cannot be cancelled.'),
    ).toBeTruthy();
  });

  it('shows a generic message for any other failure', async () => {
    const u = user();
    serveFailingWrites(waiting, () => new TypeError('offline'));
    render(<Shop />);
    await openPending(u);
    await u.click(pageButton('Cancel'));
    expect(await screen.findByText('Could not cancel that. Try again.')).toBeTruthy();
  });
});

describe('Shop in a parent’s "View as kid" preview', () => {
  const preview = { id: 7, displayName: 'Maya', avatarVersion: null };

  it('reads the parent-only copy of that kid’s shop, never the kid route', async () => {
    serve(shop());
    render(<Shop preview={preview} />);
    await screen.findByText('Ice cream');
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/admin/kids/7/rewards');
    expect(apiMock).not.toHaveBeenCalledWith('GET', '/api/me/rewards');
  });

  it('buys through the parent-only route and names the kid in the dialog', async () => {
    const u = user();
    serve(shop());
    render(<Shop preview={preview} />);
    await screen.findByText('Ice cream');
    await u.click(pageButton('Buy'));
    const dialog = openDialog() as HTMLElement;
    expect(
      within(dialog).getByText('Requested for Maya. The price is held until a parent decides.'),
    ).toBeTruthy();
    await u.click(within(dialog).getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(callsTo(apiMock, 'POST')).toHaveLength(1));
    expect((callsTo(apiMock, 'POST')[0] as unknown[])[1]).toBe(
      '/api/admin/kids/7/rewards/1/request',
    );
  });

  it('cancels through the parent-only route', async () => {
    const u = user();
    serve(shop({ pending: [{ id: 31, rewardId: 1, kidComment: 'hi' }] }));
    render(<Shop preview={preview} />);
    await screen.findByRole('tab', { name: 'Pending' });
    await u.click(screen.getByRole('tab', { name: 'Pending' }));
    await screen.findByText('Your note: hi');
    await u.click(pageButton('Cancel'));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('POST', '/api/admin/kids/7/redemptions/31/cancel'),
    );
  });

  it('opens the Time Vault for that kid', async () => {
    const u = user();
    serve(shop());
    render(<Shop preview={preview} savingsCents={900} />);
    await screen.findByText('Ice cream');
    await u.click(pageButton('Invest now'));
    expect(await screen.findByText('spendable 1000 savings 900')).toBeTruthy();
  });
});

describe('Shop "Save for this" (ADR 0041)', () => {
  /** Serves the shop through pi and the goal read through its own mock (or fails it). */
  function serveGoal(initial: KidShopResponse, goal: unknown | 'fail') {
    serve(initial);
    if (goal === 'fail') getKidGoalMock.mockRejectedValue(new ApiError(500, 'server_error'));
    else getKidGoalMock.mockResolvedValue(goal);
  }
  const noGoal = { goal: null, countedCents: 400, plannerInputs: null };
  const activeGoal = { goal: { id: 5, kind: 'amount' }, countedCents: 400, plannerInputs: null };
  const tooPricey = (over: Partial<KidReward> = {}) =>
    shop({ availableCents: 100, rewards: [reward({ priceCents: 5000, ...over })] });

  it('offers it on a reward the kid cannot afford yet when there is no goal', async () => {
    serveGoal(tooPricey(), noGoal);
    render(<Shop />);
    await screen.findByText('Ice cream');
    expect(await screen.findByRole('button', { name: 'Save for this' })).toBeTruthy();
    expect(getKidGoalMock).toHaveBeenCalledWith(undefined);
  });

  it('does not offer it while the kid has an active goal', async () => {
    serveGoal(tooPricey(), activeGoal);
    render(<Shop />);
    await screen.findByText('Ice cream');
    await waitFor(() => expect(getKidGoalMock).toHaveBeenCalledWith(undefined));
    expect(pageButtons('Save for this')).toHaveLength(0);
  });

  it('does not offer it on a reward the kid can already afford', async () => {
    serveGoal(shop({ availableCents: 5000, rewards: [reward({ priceCents: 5000 })] }), noGoal);
    render(<Shop />);
    await screen.findByText('Ice cream');
    await waitFor(() => expect(getKidGoalMock).toHaveBeenCalledWith(undefined));
    expect(pageButtons('Save for this')).toHaveLength(0);
  });

  it('does not offer it on a reward over the $10,000 goal cap', async () => {
    serveGoal(tooPricey({ priceCents: 1_000_001 }), noGoal);
    render(<Shop />);
    await screen.findByText('Ice cream');
    await waitFor(() => expect(getKidGoalMock).toHaveBeenCalledWith(undefined));
    expect(pageButtons('Save for this')).toHaveLength(0);
  });

  it('offers it at exactly the cap', async () => {
    serveGoal(tooPricey({ priceCents: 1_000_000 }), noGoal);
    render(<Shop />);
    await screen.findByText('Ice cream');
    expect(await screen.findByRole('button', { name: 'Save for this' })).toBeTruthy();
  });

  it('hides it, and still shows the shop, when the goal cannot be read', async () => {
    serveGoal(tooPricey(), 'fail');
    render(<Shop />);
    expect(await screen.findByText('Ice cream')).toBeTruthy();
    await waitFor(() => expect(getKidGoalMock).toHaveBeenCalledWith(undefined));
    expect(pageButtons('Save for this')).toHaveLength(0);
    expect(pageButton('Buy').disabled).toBe(true);
  });

  it('opens the goal dialog on that reward, then confirms, reloads and tells the screen above', async () => {
    const u = user();
    const onChanged = vi.fn();
    serveGoal(tooPricey({ id: 9, title: 'Lego set' }), noGoal);
    render(<Shop onChanged={onChanged} />);
    await u.click(await screen.findByRole('button', { name: 'Save for this' }));
    expect(await screen.findByText('reward 9 counted 400 kid me')).toBeTruthy();

    const reads = callsTo(apiMock, 'GET').length;
    await u.click(screen.getByRole('button', { name: 'finish goal' }));
    expect(await screen.findByText('Goal set: saving for Lego set.')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Goal dialog' })).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(callsTo(apiMock, 'GET').length).toBeGreaterThan(reads));
  });

  it('closes the dialog without a message when the kid backs out', async () => {
    const u = user();
    serveGoal(tooPricey(), noGoal);
    render(<Shop />);
    await u.click(await screen.findByRole('button', { name: 'Save for this' }));
    await u.click(await screen.findByRole('button', { name: 'close goal' }));
    expect(screen.queryByRole('dialog', { name: 'Goal dialog' })).toBeNull();
    expect(screen.queryByText(/Goal set:/)).toBeNull();
  });

  it('reads that kid’s goal through the parent-only route in a View as kid preview', async () => {
    const u = user();
    serveGoal(tooPricey(), noGoal);
    render(<Shop preview={{ id: 7, displayName: 'Maya', avatarVersion: null }} />);
    await u.click(await screen.findByRole('button', { name: 'Save for this' }));
    expect(getKidGoalMock).toHaveBeenCalledWith(7);
    expect(getKidGoalMock).not.toHaveBeenCalledWith(undefined);
    expect(await screen.findByText('reward 1 counted 400 kid 7')).toBeTruthy();
  });
});

describe('Shop one-time rewards and photos (ADR 0044)', () => {
  it('displays one-time status, renders attached photo, and moves to Received as Purchased once approved', async () => {
    const u = user();
    const oneTimeReward = reward({
      id: 42,
      title: 'Nintendo Switch',
      priceCents: 30_000,
      oneTime: true,
      icon: 'game-console',
      imageVersion: 1700000123,
    });
    const server = serve(
      shop({
        rewards: [oneTimeReward],
        availableCents: 35_000,
      }),
    );
    const { unmount } = render(<Shop />);

    expect(await screen.findByText('Nintendo Switch')).toBeTruthy();
    expect(screen.getByText('One-time purchase')).toBeTruthy();
    expect(screen.getByText('One-time')).toBeTruthy();
    const img = document.querySelector('img.reward-media-img') as HTMLImageElement | null;
    expect(img?.getAttribute('src')).toBe('/api/me/rewards/42/image?v=1700000123');

    // Once approved, it leaves Available and appears on Received with a "Purchased" tag.
    unmount();
    server.set(
      shop({
        rewards: [oneTimeReward],
        availableCents: 5000,
        bought: [
          { rewardId: 42, count: 1, notes: [{ kidComment: null, reviewComment: 'Enjoy!' }] },
        ],
      }),
    );
    render(<Shop />);
    expect(await screen.findByText('Nothing left to buy for this day.')).toBeTruthy();
    await u.click(screen.getByRole('tab', { name: 'Received' }));
    expect(await screen.findByText('Nintendo Switch')).toBeTruthy();
    expect(screen.getByText('Purchased')).toBeTruthy();
  });

  it('explains a 409 already_purchased refusal clearly', async () => {
    const u = user();
    serveFailingWrites(
      shop({
        rewards: [reward({ id: 42, title: 'Nintendo Switch', priceCents: 500, oneTime: true })],
        availableCents: 1000,
      }),
      () => new ApiError(409, 'already_purchased'),
    );
    render(<Shop />);
    await screen.findByText('Nintendo Switch');
    await u.click(pageButton('Buy'));
    await u.click(within(openDialog()!).getByRole('button', { name: 'Send request' }));
    expect(
      await screen.findByText('You already requested or bought this one-time reward.'),
    ).toBeTruthy();
  });
});
