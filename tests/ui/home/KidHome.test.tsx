// Tests for the kid's Home history (KidHome in src/web/views/KidHome.tsx), rendered in happy-dom
// (ADR 0039). Only the network is replaced: `api` answers by URL and the habits banner, which has
// its own calls and its own tests, is a stand-in. What these tests protect: the order a kid reads
// their history in, that money is shown as signed dollars, that a kid can only cancel their own
// waiting requests (and a parent previewing uses the parent-only routes), and that a bad network
// never blanks a list that was already on screen.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HomeAdjustment,
  HomeBonusRequest,
  HomeGiftedVault,
  HomeItem,
  HomePurchase,
  HomeTransfer,
} from '../../../src/web/api';
import { callsTo, cardOf, cardOrder, pageButtons } from '../helpers';

const { apiMock, dismissGiftMock, banner, interestTile } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  dismissGiftMock: vi.fn(),
  banner: { last: null as null | { previewId?: number; refresh: number; onClaimed: () => void } },
  interestTile: {
    last: null as null | {
      previewId?: number;
      unclaimedInterestCents: number;
      unclaimedWeeksCount: number;
      onClaimed?: () => void;
    },
  },
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: apiMock,
  dismissGiftedInvestment: dismissGiftMock,
}));
vi.mock('../../../src/web/views/home/KidHomeHabitsBanner', () => ({
  KidHomeHabitsBanner: (props: { previewId?: number; refresh: number; onClaimed: () => void }) => {
    banner.last = props;
    return <button onClick={props.onClaimed}>claim habit bonus</button>;
  },
}));
vi.mock('../../../src/web/views/home/KidHomeInterestTile', () => ({
  KidHomeInterestTile: (props: {
    previewId?: number;
    unclaimedInterestCents: number;
    unclaimedWeeksCount: number;
    onClaimed?: () => void;
  }) => {
    interestTile.last = props;
    return props.unclaimedInterestCents > 0 ? (
      <button onClick={props.onClaimed}>claim weekly interest</button>
    ) : null;
  },
}));

import { ApiError } from '../../../src/web/api';
import { KidHome } from '../../../src/web/views/home/KidHome';
import { triggerAppRefresh } from '../../../src/web/hooks/useStaleRefresh';

interface HomePayload {
  items: HomeItem[];
  purchases: HomePurchase[];
  adjustments: HomeAdjustment[];
  transfers: HomeTransfer[];
  bonusRequests?: HomeBonusRequest[];
  giftedVaults?: HomeGiftedVault[];
}

const empty: HomePayload = {
  items: [],
  purchases: [],
  adjustments: [],
  transfers: [],
  bonusRequests: [],
  giftedVaults: [],
};

function chore(over: Partial<HomeItem> = {}): HomeItem {
  return {
    id: 1,
    status: 'approved',
    choreTitle: 'Dishes',
    valueCents: 75,
    icon: null,
    periodKey: '2026-11-26',
    dueOn: null,
    reviewComment: null,
    kidComment: null,
    reviewerName: null,
    at: 1000,
    ...over,
  };
}

function purchase(over: Partial<HomePurchase> = {}): HomePurchase {
  return {
    id: 1,
    status: 'approved',
    rewardTitle: 'Ice cream',
    icon: null,
    costCents: 250,
    reviewComment: null,
    kidComment: null,
    reviewerName: null,
    at: 1000,
    ...over,
  };
}

function adjustment(over: Partial<HomeAdjustment> = {}): HomeAdjustment {
  return { id: 1, deltaCents: 500, reason: 'Found a coin', note: null, at: 1000, ...over };
}

function transfer(over: Partial<HomeTransfer> = {}): HomeTransfer {
  return {
    id: 1,
    direction: 'sent',
    status: 'approved',
    otherName: 'Sam',
    amountCents: 250,
    comment: null,
    reviewComment: null,
    reviewerName: null,
    at: 1000,
    ...over,
  };
}

function bonus(over: Partial<HomeBonusRequest> = {}): HomeBonusRequest {
  return {
    id: 1,
    status: 'pending',
    amountCents: 200,
    comment: 'Washed the car',
    reviewComment: null,
    reviewerName: null,
    at: 1000,
    ...over,
  };
}

/** Answers GET with the current history and every cancel with ok. `set` changes the next GET. */
function serve(initial: Partial<HomePayload>) {
  let current: HomePayload = { ...empty, ...initial };
  apiMock.mockImplementation((method: string) =>
    method === 'GET' ? Promise.resolve(current) : Promise.resolve({ ok: true }),
  );
  return {
    set(next: Partial<HomePayload>) {
      current = { ...empty, ...next };
    },
  };
}

const user = () => userEvent.setup();

async function refreshFromOutside() {
  await act(async () => triggerAppRefresh());
}

beforeEach(() => {
  apiMock.mockReset();
  dismissGiftMock.mockReset();
  banner.last = null;
  interestTile.last = null;
});

describe('KidHome loading, empty and error states', () => {
  it('shows a loading indicator until the history arrives', async () => {
    let release: (v: HomePayload) => void = () => undefined;
    apiMock.mockReturnValue(new Promise<HomePayload>((r) => (release = r)));
    render(<KidHome kidName="Maya" />);
    expect(screen.getByText('Loading')).toBeTruthy();
    expect(screen.queryByText('Dishes')).toBeNull();

    release({ ...empty, items: [chore()] });
    expect(await screen.findByText('Dishes')).toBeTruthy();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('says so, instead of an endless spinner, when the first load fails', async () => {
    apiMock.mockRejectedValue(new TypeError('offline'));
    render(<KidHome kidName="Maya" />);
    expect(await screen.findByText('Could not load Home. Try again.')).toBeTruthy();
    expect(screen.queryByText('Loading')).toBeNull();
    expect(screen.queryByText('All caught up. Nothing new right now.')).toBeNull();
  });

  it('tells a kid with nothing to show that they are caught up', async () => {
    serve({});
    render(<KidHome kidName="Maya" />);
    expect(await screen.findByText('All caught up. Nothing new right now.')).toBeTruthy();
    expect(document.querySelectorAll('.cds--card')).toHaveLength(0);
    // No page controls for nothing to page through.
    expect(screen.queryByText(/Items per page/)).toBeNull();
  });

  it('still shows the habits banner above an empty history', async () => {
    serve({});
    render(<KidHome kidName="Maya" />);
    await screen.findByText('All caught up. Nothing new right now.');
    expect(screen.getByRole('button', { name: 'claim habit bonus' })).toBeTruthy();
  });

  it('copes with a server that leaves bonusRequests out', async () => {
    apiMock.mockResolvedValue({ items: [chore()], purchases: [], adjustments: [], transfers: [] });
    render(<KidHome kidName="Maya" />);
    expect(await screen.findByText('Dishes')).toBeTruthy();
  });
});

describe('KidHome which history it reads', () => {
  it('reads the signed-in kid’s own history', async () => {
    serve({});
    render(<KidHome kidName="Maya" />);
    await screen.findByText('All caught up. Nothing new right now.');
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/me/home');
  });

  it('reads the parent-only copy when a parent previews a kid', async () => {
    serve({});
    render(
      <KidHome kidName="Maya" preview={{ id: 9, displayName: 'Maya', avatarVersion: null }} />,
    );
    await screen.findByText('All caught up. Nothing new right now.');
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/admin/kids/9/home');
    expect(apiMock).not.toHaveBeenCalledWith('GET', '/api/me/home');
  });

  it('reads again when the screen above asks for it', async () => {
    serve({});
    const { rerender } = render(<KidHome kidName="Maya" refresh={0} />);
    await screen.findByText('All caught up. Nothing new right now.');
    rerender(<KidHome kidName="Maya" refresh={1} />);
    await waitFor(() => expect(callsTo(apiMock, 'GET')).toHaveLength(2));
  });

  it('reads again when the app comes back online or the tab is resumed', async () => {
    const server = serve({});
    render(<KidHome kidName="Maya" />);
    await screen.findByText('All caught up. Nothing new right now.');
    server.set({ items: [chore({ choreTitle: 'Laundry' })] });
    await refreshFromOutside();
    expect(await screen.findByText('Laundry')).toBeTruthy();
  });

  it('shows the new kid’s history after a parent switches preview, never the old one’s', async () => {
    let releaseFirst: (v: HomePayload) => void = () => undefined;
    apiMock.mockImplementation((_m: string, path: string) =>
      path === '/api/admin/kids/1/home'
        ? new Promise<HomePayload>((r) => (releaseFirst = r))
        : Promise.resolve({ ...empty, items: [chore({ choreTitle: 'Second kid chore' })] }),
    );
    const { rerender } = render(
      <KidHome kidName="Maya" preview={{ id: 1, displayName: 'Maya', avatarVersion: null }} />,
    );
    rerender(
      <KidHome kidName="Sam" preview={{ id: 2, displayName: 'Sam', avatarVersion: null }} />,
    );
    expect(await screen.findByText('Second kid chore')).toBeTruthy();

    // The slow answer for the first kid arrives last and must be dropped.
    await act(async () =>
      releaseFirst({ ...empty, items: [chore({ choreTitle: 'First kid chore' })] }),
    );
    expect(screen.queryByText('First kid chore')).toBeNull();
    expect(screen.getByText('Second kid chore')).toBeTruthy();
  });

  it('passes the previewed kid and a refresh counter to the habits banner', async () => {
    serve({});
    render(
      <KidHome
        kidName="Maya"
        refresh={3}
        preview={{ id: 9, displayName: 'Maya', avatarVersion: null }}
      />,
    );
    await screen.findByText('All caught up. Nothing new right now.');
    expect(banner.last?.previewId).toBe(9);
    expect(banner.last?.refresh).toBeGreaterThanOrEqual(3);
  });

  it('reloads the history and reports a change when a habit bonus is claimed', async () => {
    const u = user();
    serve({});
    const onChanged = vi.fn();
    render(<KidHome kidName="Maya" onChanged={onChanged} />);
    await u.click(await screen.findByRole('button', { name: 'claim habit bonus' }));
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(callsTo(apiMock, 'GET')).toHaveLength(2));
  });

  it('forwards ready weekly interest and reloads when interest is claimed', async () => {
    const u = user();
    serve({});
    const onChanged = vi.fn();
    render(
      <KidHome
        kidName="Maya"
        preview={{ id: 9, displayName: 'Maya', avatarVersion: null }}
        interestReady={{ cents: 250, weeksCount: 2 }}
        onChanged={onChanged}
      />,
    );
    await u.click(await screen.findByRole('button', { name: 'claim weekly interest' }));
    expect(interestTile.last?.previewId).toBe(9);
    expect(interestTile.last?.unclaimedInterestCents).toBe(250);
    expect(interestTile.last?.unclaimedWeeksCount).toBe(2);
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(callsTo(apiMock, 'GET')).toHaveLength(2));
  });
});

describe('KidHome the order and look of the history', () => {
  it('lists waiting items first, then decided ones, newest first inside each group', async () => {
    serve({
      items: [
        chore({ id: 1, choreTitle: 'Old waiting chore', status: 'pending', at: 100 }),
        chore({ id: 2, choreTitle: 'New decided chore', status: 'approved', at: 900 }),
      ],
      purchases: [
        purchase({ id: 3, rewardTitle: 'Mid decided reward', status: 'rejected', at: 500 }),
      ],
      adjustments: [adjustment({ id: 4, reason: 'Newest adjustment', at: 950 })],
      transfers: [
        transfer({ id: 5, otherName: 'Sam', direction: 'sent', status: 'approved', at: 300 }),
      ],
      bonusRequests: [bonus({ id: 6, comment: 'x', status: 'pending', at: 200 })],
    });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Old waiting chore');
    expect(
      cardOrder([
        'Old waiting chore',
        'Bonus request',
        'Newest adjustment',
        'New decided chore',
        'Mid decided reward',
        'Sent to Sam',
      ]),
    ).toEqual([
      // Waiting, newest first.
      'Bonus request',
      'Old waiting chore',
      // Decided, newest first (an adjustment counts as decided).
      'Newest adjustment',
      'New decided chore',
      'Mid decided reward',
      'Sent to Sam',
    ]);
  });

  it('breaks a tie on time by showing the higher id first', async () => {
    serve({
      items: [
        chore({ id: 1, choreTitle: 'Chore A', at: 500 }),
        chore({ id: 2, choreTitle: 'Chore B', at: 500 }),
      ],
    });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Chore A');
    expect(cardOrder(['Chore A', 'Chore B'])).toEqual(['Chore B', 'Chore A']);
  });

  it('shows what a chore pays in dollars, unsigned, with its tier', async () => {
    serve({ items: [chore({ valueCents: 1275, tierLabel: 'Big job' })] });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Dishes');
    const card = cardOf('Dishes');
    expect(within(card).getByText('$12.75')).toBeTruthy();
    expect(within(card).getByText('Big job')).toBeTruthy();
  });

  it('shows what money a parent added or took away with a sign, and the reason', async () => {
    serve({
      adjustments: [
        adjustment({ id: 1, deltaCents: 500, reason: 'Birthday money', category: 'bonus', at: 20 }),
        adjustment({
          id: 2,
          deltaCents: -100,
          reason: 'Left a mess',
          category: 'consequence',
          at: 10,
        }),
      ],
    });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Birthday money');
    const added = cardOf('Birthday money');
    expect(within(added).getByText('+$5.00')).toBeTruthy();
    expect(within(added).getByText('Adjustment')).toBeTruthy();
    expect(within(added).getByText('Bonus / gift')).toBeTruthy();
    const taken = cardOf('Left a mess');
    expect(within(taken).getByText('-$1.00')).toBeTruthy();
    expect(within(taken).getByText('Consequence / fine')).toBeTruthy();
  });

  it('shows a reward purchase as the price, tagged Reward', async () => {
    serve({ purchases: [purchase({ costCents: 250 })] });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Ice cream');
    const card = cardOf('Ice cream');
    expect(within(card).getByText('$2.50')).toBeTruthy();
    expect(within(card).getByText('Reward')).toBeTruthy();
  });

  it('shows a sent transfer as money out and a received one as money in', async () => {
    serve({
      transfers: [
        transfer({ id: 1, direction: 'sent', otherName: 'Sam', amountCents: 250, at: 20 }),
        transfer({ id: 2, direction: 'received', otherName: 'Alex', amountCents: 175, at: 10 }),
      ],
    });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Sent to Sam');
    const sent = cardOf('Sent to Sam');
    expect(within(sent).getByText('-$2.50')).toBeTruthy();
    expect(within(sent).getByText('Transfer')).toBeTruthy();
    const received = cardOf('Received from Alex');
    expect(within(received).getByText('+$1.75')).toBeTruthy();
  });

  it('shows a bonus request as a positive amount with its category', async () => {
    serve({ bonusRequests: [bonus({ amountCents: 200, category: 'extra_help' })] });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Bonus request');
    const card = cardOf('Bonus request');
    expect(within(card).getByText('+$2.00')).toBeTruthy();
    expect(within(card).getByText('Bonus')).toBeTruthy();
    expect(within(card).getByText('Extra help')).toBeTruthy();
  });

  it.each([
    ['pending', 'Awaiting approval'],
    ['approved', 'Approved'],
    ['rejected', 'Not approved'],
  ] as const)('tags a %s chore as "%s"', async (status, text) => {
    serve({ items: [chore({ status })] });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Dishes');
    expect(within(cardOf('Dishes')).getByText(text)).toBeTruthy();
  });

  it('shows the kid’s comment under their name and the parent’s note under the parent’s', async () => {
    serve({
      items: [
        chore({
          kidComment: 'Did it twice',
          reviewComment: 'Thanks, nice work',
          reviewerName: 'Alex',
        }),
      ],
    });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Dishes');
    const card = cardOf('Dishes');
    expect(within(card).getByText('Maya comments: Did it twice')).toBeTruthy();
    expect(within(card).getByText('Alex comments: Thanks, nice work')).toBeTruthy();
  });

  it('labels a note from an unnamed parent as "Parent" and an adjustment’s note with no label', async () => {
    serve({
      items: [chore({ reviewComment: 'Please redo', reviewerName: null })],
      adjustments: [adjustment({ reason: 'Fix', note: 'Counted wrong last week' })],
    });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Dishes');
    expect(within(cardOf('Dishes')).getByText('Parent comments: Please redo')).toBeTruthy();
    // An adjustment's note is not a comment, so it has no "<parent> comments:" label.
    expect(within(cardOf('Fix')).getByText('Counted wrong last week')).toBeTruthy();
  });

  it('labels a received transfer’s comment with the sender’s name, not the kid’s', async () => {
    serve({
      transfers: [
        transfer({ direction: 'received', otherName: 'Sam', comment: 'For the movie' }),
        transfer({ id: 2, direction: 'sent', otherName: 'Alex', comment: 'Lunch money', at: 5 }),
      ],
    });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Received from Sam');
    expect(
      within(cardOf('Received from Sam')).getByText('Sam comments: For the movie'),
    ).toBeTruthy();
    expect(within(cardOf('Sent to Alex')).getByText('Maya comments: Lunch money')).toBeTruthy();
  });

  it('shows a bonus request’s reason as the kid’s comment', async () => {
    serve({ bonusRequests: [bonus({ comment: 'Washed the car' })] });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Bonus request');
    expect(within(cardOf('Bonus request')).getByText('Maya comments: Washed the car')).toBeTruthy();
  });
});

describe('KidHome a kid sees no parent controls', () => {
  it('offers no approve, reject, adjust or add-money controls', async () => {
    serve({
      items: [chore({ status: 'pending' })],
      purchases: [purchase({ id: 2, status: 'pending' })],
      transfers: [transfer({ id: 3, status: 'pending' })],
      bonusRequests: [bonus({ id: 4 })],
    });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Dishes');
    for (const name of [/Approve/, /Reject/, /Adjust/, /Add money/, /Deduct money/, /Select/]) {
      expect(screen.queryAllByRole('button', { name })).toHaveLength(0);
    }
  });
});

describe('KidHome cancelling a waiting request', () => {
  it('offers Cancel only on the kid’s own waiting transfers and bonus requests', async () => {
    serve({
      items: [chore({ id: 1, status: 'pending' })],
      purchases: [purchase({ id: 2, status: 'pending' })],
      adjustments: [adjustment({ id: 3 })],
      transfers: [
        transfer({ id: 4, direction: 'sent', status: 'pending', otherName: 'Pending sent' }),
        transfer({ id: 5, direction: 'sent', status: 'approved', otherName: 'Decided sent' }),
        transfer({ id: 6, direction: 'received', status: 'approved', otherName: 'Got it' }),
      ],
      bonusRequests: [
        bonus({ id: 7, status: 'pending' }),
        bonus({ id: 8, status: 'approved', comment: 'Already paid' }),
      ],
    });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Dishes');
    expect(pageButtons('Cancel')).toHaveLength(2);
    expect(
      within(cardOf('Sent to Pending sent')).getByRole('button', { name: 'Cancel' }),
    ).toBeTruthy();
    expect(within(cardOf('Sent to Decided sent')).queryByRole('button')).toBeNull();
    expect(within(cardOf('Dishes')).queryByRole('button')).toBeNull();
  });

  it('cancels a waiting transfer, reads the list again and reports a change', async () => {
    const u = user();
    const server = serve({ transfers: [transfer({ id: 4, status: 'pending' })] });
    const onChanged = vi.fn();
    render(<KidHome kidName="Maya" onChanged={onChanged} />);
    await screen.findByText('Sent to Sam');
    server.set({});
    await u.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(apiMock).toHaveBeenCalledWith('POST', '/api/me/transfers/4/cancel');
    expect(await screen.findByText('All caught up. Nothing new right now.')).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('cancels a waiting bonus request through its own route', async () => {
    const u = user();
    serve({ bonusRequests: [bonus({ id: 6 })] });
    render(<KidHome kidName="Maya" />);
    await u.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(apiMock).toHaveBeenCalledWith('POST', '/api/me/bonus-requests/6/cancel');
  });

  it('uses the parent-only routes when a parent previews the kid', async () => {
    const u = user();
    serve({
      transfers: [transfer({ id: 4, status: 'pending' })],
      bonusRequests: [bonus({ id: 6 })],
    });
    render(
      <KidHome kidName="Maya" preview={{ id: 9, displayName: 'Maya', avatarVersion: null }} />,
    );
    await screen.findByText('Sent to Sam');
    await u.click(within(cardOf('Sent to Sam')).getByRole('button', { name: 'Cancel' }));
    expect(apiMock).toHaveBeenCalledWith('POST', '/api/admin/kids/9/transfers/4/cancel');
    await u.click(within(cardOf('Bonus request')).getByRole('button', { name: 'Cancel' }));
    expect(apiMock).toHaveBeenCalledWith('POST', '/api/admin/kids/9/bonus-requests/6/cancel');
    expect(apiMock).not.toHaveBeenCalledWith('POST', expect.stringContaining('/api/me/'));
  });

  it('disables Cancel while it is in flight, so a double tap sends one request', async () => {
    const u = user();
    let finish: () => void = () => undefined;
    apiMock.mockImplementation((method: string) =>
      method === 'GET'
        ? Promise.resolve({ ...empty, bonusRequests: [bonus({ id: 6 })] })
        : new Promise<void>((r) => (finish = r)),
    );
    render(<KidHome kidName="Maya" />);
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    await u.click(cancel);
    await waitFor(() => expect((cancel as HTMLButtonElement).disabled).toBe(true));
    await u.click(cancel);
    expect(callsTo(apiMock, 'POST')).toHaveLength(1);
    await act(async () => finish());
    await waitFor(() => expect((cancel as HTMLButtonElement).disabled).toBe(false));
  });

  it('explains when a parent decided first, and reads the list again anyway', async () => {
    const u = user();
    const onChanged = vi.fn();
    // The first read still has the request waiting. Every read after the refusal shows it decided.
    apiMock.mockImplementation((method: string) =>
      method === 'GET'
        ? Promise.resolve({
            ...empty,
            bonusRequests: [
              bonus({
                id: 6,
                status: callsTo(apiMock, 'POST').length === 0 ? 'pending' : 'approved',
              }),
            ],
          })
        : Promise.reject(new ApiError(409, 'not_pending')),
    );
    render(<KidHome kidName="Maya" onChanged={onChanged} />);
    await u.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(
      await screen.findByText('A parent already decided that one. The list is up to date now.'),
    ).toBeTruthy();
    // The reload shows what is true now: no Cancel any more, and the message stays readable.
    await waitFor(() => expect(pageButtons('Cancel')).toHaveLength(0));
    expect(screen.getByText('Approved')).toBeTruthy();
    expect(
      screen.getByText('A parent already decided that one. The list is up to date now.'),
    ).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('says to try again when the cancel fails for any other reason, such as being offline', async () => {
    const u = user();
    apiMock.mockImplementation((method: string) =>
      method === 'GET'
        ? Promise.resolve({ ...empty, transfers: [transfer({ id: 4, status: 'pending' })] })
        : Promise.reject(new TypeError('offline')),
    );
    render(<KidHome kidName="Maya" />);
    await u.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Could not cancel that. Try again.')).toBeTruthy();
    // The request is still waiting, so it can be tried again.
    await waitFor(() => expect(pageButtons('Cancel')).toHaveLength(1));
    expect((pageButtons('Cancel')[0] as HTMLButtonElement).disabled).toBe(false);
  });

  it('clears an old cancel message when the next cancel starts', async () => {
    const u = user();
    let attempts = 0;
    apiMock.mockImplementation((method: string) => {
      if (method === 'GET') return Promise.resolve({ ...empty, bonusRequests: [bonus({ id: 6 })] });
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new TypeError('offline'))
        : new Promise(() => undefined);
    });
    render(<KidHome kidName="Maya" />);
    await u.click(await screen.findByRole('button', { name: 'Cancel' }));
    await screen.findByText('Could not cancel that. Try again.');
    await u.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Could not cancel that. Try again.')).toBeNull());
  });
});

describe('KidHome when the connection drops after the history was shown', () => {
  it('keeps the list on screen and says the refresh failed, then recovers', async () => {
    const server = serve({ items: [chore()] });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Dishes');

    apiMock.mockImplementation(() => Promise.reject(new TypeError('offline')));
    await refreshFromOutside();
    expect(await screen.findByText('Could not load Home. Try again.')).toBeTruthy();
    expect(screen.getByText('Dishes')).toBeTruthy();

    server.set({ items: [chore(), chore({ id: 2, choreTitle: 'Laundry' })] });
    apiMock.mockImplementation(() =>
      Promise.resolve({ ...empty, items: [chore(), chore({ id: 2, choreTitle: 'Laundry' })] }),
    );
    await refreshFromOutside();
    expect(await screen.findByText('Laundry')).toBeTruthy();
    expect(screen.queryByText('Could not load Home. Try again.')).toBeNull();
  });

  it('keeps an empty history’s message when the refresh fails, with the error above it', async () => {
    serve({});
    render(<KidHome kidName="Maya" />);
    await screen.findByText('All caught up. Nothing new right now.');
    apiMock.mockImplementation(() => Promise.reject(new TypeError('offline')));
    await refreshFromOutside();
    expect(await screen.findByText('Could not load Home. Try again.')).toBeTruthy();
    expect(screen.getByText('All caught up. Nothing new right now.')).toBeTruthy();
  });
});

describe('KidHome paging', () => {
  function manyChores(n: number): HomeItem[] {
    // Newest first once sorted: "Chore 12" is the newest.
    return Array.from({ length: n }, (_, i) =>
      chore({ id: i + 1, choreTitle: `Chore ${String(i + 1).padStart(2, '0')}`, at: 1000 + i }),
    );
  }
  const titles = (n: number) =>
    Array.from({ length: n }, (_, i) => `Chore ${String(i + 1).padStart(2, '0')}`);

  it('shows ten at a time and moves between pages', async () => {
    const u = user();
    serve({ items: manyChores(12) });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Chore 12');
    expect(document.querySelectorAll('.cds--card')).toHaveLength(10);
    expect(cardOrder(titles(12))[0]).toBe('Chore 12');
    expect(screen.queryByText('Chore 02')).toBeNull();

    await u.click(screen.getByLabelText('Next page'));
    expect(document.querySelectorAll('.cds--card')).toHaveLength(2);
    expect(cardOrder(titles(12))).toEqual(['Chore 02', 'Chore 01']);

    await u.click(screen.getByLabelText('Previous page'));
    expect(document.querySelectorAll('.cds--card')).toHaveLength(10);
  });

  it('shows everything on one page after choosing a bigger page size', async () => {
    const u = user();
    serve({ items: manyChores(12) });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Chore 12');
    await u.selectOptions(screen.getByLabelText(/Items per page/), '20');
    expect(document.querySelectorAll('.cds--card')).toHaveLength(12);
  });

  it('falls back to the last real page when the list shrinks under the kid', async () => {
    const u = user();
    const server = serve({ items: manyChores(12) });
    render(<KidHome kidName="Maya" />);
    await screen.findByText('Chore 12');
    await u.click(screen.getByLabelText('Next page'));
    server.set({ items: manyChores(4) });
    await refreshFromOutside();
    await waitFor(() => expect(document.querySelectorAll('.cds--card')).toHaveLength(4));
  });
});

describe('KidHome gifted Time Vault banners', () => {
  const sampleGift: HomeGiftedVault = {
    id: 42,
    principalCents: 2000,
    durationDays: 90,
    bonusCents: 700,
    maturityCents: 2700,
    giftNote: 'Happy birthday!',
    giftedByName: 'Mom',
    createdAt: 1000,
    maturesAt: 8_000_000,
  };

  it('shows a gifted Time Vault banner even when history is empty, opens Time vaults, and reloads on dismiss', async () => {
    const u = user();
    const onOpenVaults = vi.fn();
    let dismissed = false;
    apiMock.mockImplementation((method: string, path: string) => {
      if (method === 'GET' && path === '/api/me/home') {
        return Promise.resolve({ ...empty, giftedVaults: dismissed ? [] : [sampleGift] });
      }
      return Promise.reject(new Error(`unexpected ${method} ${path}`));
    });
    dismissGiftMock.mockImplementation(() => {
      dismissed = true;
      return Promise.resolve({ ok: true });
    });

    render(<KidHome kidName="Maya" onOpenVaults={onOpenVaults} />);
    expect(await screen.findByText('Mom gifted you a $20.00 Time Vault!')).toBeTruthy();
    expect(screen.getByText('“Happy birthday!”')).toBeTruthy();

    await u.click(screen.getByRole('button', { name: 'View in Time vaults' }));
    expect(onOpenVaults).toHaveBeenCalledTimes(1);

    const readsBefore = callsTo(apiMock, 'GET').length;
    await u.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() =>
      expect(screen.queryByText('Mom gifted you a $20.00 Time Vault!')).toBeNull(),
    );
    expect(dismissGiftMock).toHaveBeenCalledWith(42, undefined);
    await waitFor(() => expect(callsTo(apiMock, 'GET').length).toBeGreaterThan(readsBefore));
  });
});
