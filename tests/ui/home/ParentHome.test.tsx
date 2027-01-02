// Tests for the parent's Home (ParentHome in src/web/views/ParentHome.tsx and the money dialog it opens,
// AdjustMoneyModal), rendered in happy-dom (ADR 0039). Only the network is replaced: `api` answers by
// URL. What these tests protect: that a parent's decision goes to the right route with the right
// money (an adjusted amount is the amount that is paid), that a refusal is explained and the list
// is read again, that batch approval sends exactly what was selected, and that a parent's manual
// Add or Deduct sends one change per attempt.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BatchApproveResponse,
  HomeKid,
  PendingBonusRequest,
  PendingRedemption,
  PendingSubmission,
  PendingTransfer,
} from '../../../src/web/api';
import { callsTo, cardOf, cardOrder, openDialog, pageButtons } from '../helpers';

const { apiMock, batchMock, giftMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  batchMock: vi.fn(),
  giftMock: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: apiMock,
  batchApproveReview: batchMock,
  giftInvestment: giftMock,
}));

import { ApiError } from '../../../src/web/api';
import { ParentHome } from '../../../src/web/views/home/ParentHome';
import { triggerAppRefresh } from '../../../src/web/hooks/useStaleRefresh';

function chore(over: Partial<PendingSubmission> = {}): PendingSubmission {
  return {
    id: 7,
    kidId: 1,
    kidName: 'Maya',
    choreTitle: 'Dishes',
    valueCents: 75,
    icon: null,
    kidComment: null,
    submittedAt: 1000,
    submittedByName: null,
    periodKey: '2026-11-26',
    dueOn: null,
    ...over,
  };
}

function reward(over: Partial<PendingRedemption> = {}): PendingRedemption {
  return {
    id: 3,
    kidId: 1,
    kidName: 'Maya',
    rewardTitle: 'Ice cream',
    icon: null,
    costCents: 250,
    kidComment: null,
    requestedAt: 1100,
    requestedByName: null,
    ...over,
  };
}

function transfer(over: Partial<PendingTransfer> = {}): PendingTransfer {
  return {
    id: 5,
    kidId: 1,
    kidName: 'Maya',
    toKidName: 'Sam',
    amountCents: 100,
    comment: null,
    requestedAt: 1200,
    ...over,
  };
}

function bonus(over: Partial<PendingBonusRequest> = {}): PendingBonusRequest {
  return {
    id: 9,
    kidId: 1,
    kidName: 'Maya',
    amountCents: 200,
    comment: 'Washed the car',
    requestedAt: 1300,
    requestedByName: null,
    ...over,
  };
}

// The it.each tables below are s const, which makes their lists readonly.
type KidOverrides = {
  [K in keyof HomeKid]?: HomeKid[K] extends (infer U)[] | undefined ? readonly U[] : HomeKid[K];
};

function kid(over: KidOverrides = {}): HomeKid {
  return {
    id: 1,
    displayName: 'Maya',
    avatarVersion: null,
    balanceCents: 1250,
    pending: [],
    pendingRedemptions: [],
    pendingTransfers: [],
    pendingBonusRequests: [],
    ...over,
  } as HomeKid;
}

/** Answers GET with the current kids and every write with ok. `set` changes what GET says next. */
function serve(initial: HomeKid[]) {
  let current = initial;
  apiMock.mockImplementation((method: string) =>
    method === 'GET' ? Promise.resolve({ kids: current }) : Promise.resolve({ ok: true }),
  );
  return {
    set(next: HomeKid[]) {
      current = next;
    },
  };
}

/** Like `serve`, but every write fails with `error`. */
function serveFailingWrites(initial: HomeKid[], error: () => unknown) {
  apiMock.mockImplementation((method: string) =>
    method === 'GET' ? Promise.resolve({ kids: initial }) : Promise.reject(error()),
  );
}

const batchOk: BatchApproveResponse = {
  ok: true,
  approvedCount: 2,
  skippedCount: 0,
  earnedCents: 125,
  spentCents: 0,
  autoSavedCents: 0,
  results: [],
};

const user = () => userEvent.setup();
type User = ReturnType<typeof user>;

const posts = () => callsTo(apiMock, 'POST');
const reads = () => callsTo(apiMock, 'GET');

async function refreshFromOutside() {
  await act(async () => triggerAppRefresh());
}

beforeEach(() => {
  apiMock.mockReset();
  batchMock.mockReset();
  giftMock.mockReset();
});

describe('ParentHome loading, empty and error states', () => {
  it('shows a loading indicator until the kids arrive', async () => {
    let release: (v: { kids: HomeKid[] }) => void = () => undefined;
    apiMock.mockReturnValue(new Promise((r) => (release = r)));
    render(<ParentHome />);
    expect(screen.getByText('Loading')).toBeTruthy();
    release({ kids: [kid()] });
    expect(await screen.findByText('Nothing waiting for Maya.')).toBeTruthy();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('says so, instead of an endless spinner, when the first load fails', async () => {
    apiMock.mockRejectedValue(new TypeError('offline'));
    render(<ParentHome />);
    expect(await screen.findByText('Could not load Home. Try again.')).toBeTruthy();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('invites the parent to add a kid when there are none', async () => {
    serve([]);
    render(<ParentHome />);
    expect(await screen.findByText('No kids yet. Add one in Manage people.')).toBeTruthy();
    expect(screen.queryByLabelText('Add money')).toBeNull();
  });

  it('says nothing is waiting for the chosen kid', async () => {
    serve([kid()]);
    render(<ParentHome />);
    expect(await screen.findByText('Nothing waiting for Maya.')).toBeTruthy();
    expect(pageButtons('Approve')).toHaveLength(0);
  });

  it('reads the household’s kids from the admin route', async () => {
    serve([kid()]);
    render(<ParentHome />);
    await screen.findByText('Nothing waiting for Maya.');
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/admin/home');
  });
});

describe('ParentHome the kid’s money and the kid switcher', () => {
  it('shows the chosen kid’s balance in dollars', async () => {
    serve([kid({ balanceCents: 1250 })]);
    render(<ParentHome />);
    await screen.findByText('Nothing waiting for Maya.');
    expect(screen.getByText('Balance ($)')).toBeTruthy();
    expect(screen.getByText(/12\.50/)).toBeTruthy();
  });

  it('shows savings and Time Vault money only when the kid has some', async () => {
    serve([kid({ savingsCents: 500, investingCents: 300 })]);
    const { unmount } = render(<ParentHome />);
    await screen.findByText('Nothing waiting for Maya.');
    expect(screen.getByText('$5.00')).toBeTruthy();
    expect(screen.getByText('$3.00')).toBeTruthy();
    expect(screen.getByText(/Savings:/)).toBeTruthy();
    expect(screen.getByText(/Time Vaults:/)).toBeTruthy();
    unmount();

    serve([kid({ savingsCents: 500, investingCents: 0 })]);
    render(<ParentHome />);
    await screen.findByText('Nothing waiting for Maya.');
    expect(screen.getByText(/Savings:/)).toBeTruthy();
    expect(screen.queryByText(/Time Vaults:/)).toBeNull();
  });

  it('shows neither line for a kid with no savings or Time Vaults', async () => {
    serve([kid({ savingsCents: 0, investingCents: 0 })]);
    render(<ParentHome />);
    await screen.findByText('Nothing waiting for Maya.');
    expect(screen.queryByText(/Savings:/)).toBeNull();
    expect(screen.queryByText(/Time Vaults:/)).toBeNull();
  });

  it('switches between kids and shows each kid’s own money and waiting items', async () => {
    const u = user();
    serve([
      kid({
        id: 1,
        displayName: 'Maya',
        balanceCents: 1250,
        pending: [chore({ choreTitle: 'Maya dishes' })],
      }),
      kid({
        id: 2,
        displayName: 'Sam',
        balanceCents: 480,
        pendingRedemptions: [reward({ kidId: 2, kidName: 'Sam', rewardTitle: 'Sam treat' })],
      }),
    ]);
    render(<ParentHome />);
    await screen.findByText('Maya dishes');
    expect(screen.queryByText('Sam treat')).toBeNull();

    await u.click(screen.getByRole('tab', { name: 'Sam' }));
    expect(await screen.findByText('Sam treat')).toBeTruthy();
    expect(screen.queryByText('Maya dishes')).toBeNull();
    expect(screen.getByText(/4\.80/)).toBeTruthy();
  });

  it('keeps the chosen kid when a refresh brings the kids back in a different order', async () => {
    const u = user();
    const maya = kid({ id: 1, displayName: 'Maya' });
    const sam = kid({
      id: 2,
      displayName: 'Sam',
      pending: [chore({ id: 20, kidId: 2, kidName: 'Sam', choreTitle: 'Sam chore' })],
    });
    const server = serve([maya, sam]);
    render(<ParentHome />);
    await u.click(await screen.findByRole('tab', { name: 'Sam' }));
    await screen.findByText('Sam chore');

    server.set([sam, maya]);
    await refreshFromOutside();
    await waitFor(() => expect(reads()).toHaveLength(2));
    expect(screen.getByText('Sam chore')).toBeTruthy();
  });

  it('offers an All tab only when two or more kids have something waiting', async () => {
    serve([
      kid({ id: 1, displayName: 'Maya', pending: [chore()] }),
      kid({ id: 2, displayName: 'Sam' }),
    ]);
    const { unmount } = render(<ParentHome />);
    await screen.findByText('Dishes');
    expect(screen.queryByRole('tab', { name: /^All \(/ })).toBeNull();
    unmount();

    serve([
      kid({
        id: 1,
        displayName: 'Maya',
        pending: [chore(), chore({ id: 8, choreTitle: 'Trash' })],
      }),
      kid({
        id: 2,
        displayName: 'Sam',
        pendingRedemptions: [reward({ kidId: 2, kidName: 'Sam' })],
      }),
    ]);
    render(<ParentHome />);
    expect(await screen.findByRole('tab', { name: 'All (3)' })).toBeTruthy();
  });

  it('counts every kind of waiting item in the All tab', async () => {
    serve([
      kid({
        id: 1,
        pending: [chore()],
        pendingRedemptions: [reward()],
        pendingTransfers: [transfer()],
        pendingBonusRequests: [bonus()],
      }),
      kid({
        id: 2,
        displayName: 'Sam',
        pendingBonusRequests: [bonus({ id: 10, kidId: 2, kidName: 'Sam' })],
      }),
    ]);
    render(<ParentHome />);
    expect(await screen.findByRole('tab', { name: 'All (5)' })).toBeTruthy();
  });

  it('shows everyone’s waiting items with a kid label in All, and no balance to adjust', async () => {
    const u = user();
    serve([
      kid({ id: 1, displayName: 'Maya', pending: [chore({ choreTitle: 'Maya dishes' })] }),
      kid({
        id: 2,
        displayName: 'Sam',
        pending: [chore({ id: 8, kidId: 2, kidName: 'Sam', choreTitle: 'Sam trash' })],
      }),
    ]);
    render(<ParentHome onViewHistory={vi.fn()} />);
    await u.click(await screen.findByRole('tab', { name: 'All (2)' }));
    expect(screen.getByText('Maya dishes')).toBeTruthy();
    expect(screen.getByText('Sam trash')).toBeTruthy();
    expect(within(cardOf('Maya dishes')).getByText('Maya')).toBeTruthy();
    expect(within(cardOf('Sam trash')).getByText('Sam')).toBeTruthy();
    expect(screen.queryByText('Balance ($)')).toBeNull();
    expect(screen.queryByLabelText('Add money')).toBeNull();
    expect(screen.queryByRole('button', { name: /View history/ })).toBeNull();
  });

  it('shows no kid label on a single kid’s cards', async () => {
    serve([kid({ pending: [chore()] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    expect(within(cardOf('Dishes')).queryByText('Maya')).toBeNull();
  });

  it('lists waiting items oldest first, whatever kind they are', async () => {
    serve([
      kid({
        pending: [chore({ choreTitle: 'Chore item', submittedAt: 2000 })],
        pendingRedemptions: [reward({ rewardTitle: 'Reward item', requestedAt: 1500 })],
        pendingTransfers: [transfer({ toKidName: 'Sam', requestedAt: 1000 })],
        pendingBonusRequests: [bonus({ requestedAt: 3000 })],
      }),
    ]);
    render(<ParentHome />);
    await screen.findByText('Chore item');
    expect(cardOrder(['Chore item', 'Reward item', 'Send to Sam', 'Bonus request'])).toEqual([
      'Send to Sam',
      'Reward item',
      'Chore item',
      'Bonus request',
    ]);
  });

  it('offers View history for the chosen kid only when the screen above provides it', async () => {
    const u = user();
    const onViewHistory = vi.fn();
    serve([kid({ id: 1, displayName: 'Maya' }), kid({ id: 2, displayName: 'Sam' })]);
    const { unmount } = render(<ParentHome />);
    await screen.findByText('Nothing waiting for Maya.');
    expect(screen.queryByRole('button', { name: /View history/ })).toBeNull();
    unmount();

    render(<ParentHome onViewHistory={onViewHistory} />);
    await screen.findByText('Nothing waiting for Maya.');
    await u.click(screen.getByRole('tab', { name: 'Sam' }));
    await u.click(screen.getByRole('button', { name: 'View history for Sam' }));
    expect(onViewHistory).toHaveBeenCalledWith(2);
  });
});

describe('ParentHome what each waiting card shows', () => {
  it('shows a chore’s pay in dollars, its tier and the kid’s comment', async () => {
    serve([
      kid({
        pending: [chore({ valueCents: 1275, tierLabel: 'Big job', kidComment: 'Did it twice' })],
      }),
    ]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    const card = cardOf('Dishes');
    expect(within(card).getByText('$12.75')).toBeTruthy();
    expect(within(card).getByText('Big job')).toBeTruthy();
    expect(within(card).getByText('Awaiting approval')).toBeTruthy();
    expect(within(card).getByText('Maya comments: Did it twice')).toBeTruthy();
  });

  it('shows a reward as its price, tagged Reward', async () => {
    serve([kid({ pendingRedemptions: [reward({ costCents: 250 })] })]);
    render(<ParentHome />);
    await screen.findByText('Ice cream');
    const card = cardOf('Ice cream');
    expect(within(card).getByText('$2.50')).toBeTruthy();
    expect(within(card).getByText('Reward')).toBeTruthy();
  });

  it('shows a transfer as money leaving the sender', async () => {
    serve([kid({ pendingTransfers: [transfer({ amountCents: 100, comment: 'For the movie' })] })]);
    render(<ParentHome />);
    await screen.findByText('Send to Sam');
    const card = cardOf('Send to Sam');
    expect(within(card).getByText('-$1.00')).toBeTruthy();
    expect(within(card).getByText('Transfer')).toBeTruthy();
    expect(within(card).getByText('Maya comments: For the movie')).toBeTruthy();
  });

  it('shows a bonus request as money coming in, with its category and reason', async () => {
    serve([kid({ pendingBonusRequests: [bonus({ amountCents: 200, category: 'extra_help' })] })]);
    render(<ParentHome />);
    await screen.findByText('Bonus request');
    const card = cardOf('Bonus request');
    expect(within(card).getByText('+$2.00')).toBeTruthy();
    expect(within(card).getByText('Bonus')).toBeTruthy();
    expect(within(card).getByText('Extra help')).toBeTruthy();
    expect(within(card).getByText('Maya comments: Washed the car')).toBeTruthy();
  });

  it('offers Adjust only on chores and bonus requests', async () => {
    serve([
      kid({
        pending: [chore()],
        pendingRedemptions: [reward()],
        pendingTransfers: [transfer()],
        pendingBonusRequests: [bonus()],
      }),
    ]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    expect(within(cardOf('Dishes')).getByRole('button', { name: 'Adjust' })).toBeTruthy();
    expect(within(cardOf('Bonus request')).getByRole('button', { name: 'Adjust' })).toBeTruthy();
    expect(within(cardOf('Ice cream')).queryByRole('button', { name: 'Adjust' })).toBeNull();
    expect(within(cardOf('Send to Sam')).queryByRole('button', { name: 'Adjust' })).toBeNull();
    // Every kind can still be approved or rejected.
    for (const title of ['Dishes', 'Ice cream', 'Send to Sam', 'Bonus request']) {
      expect(within(cardOf(title)).getByRole('button', { name: 'Approve' })).toBeTruthy();
      expect(within(cardOf(title)).getByRole('button', { name: 'Reject' })).toBeTruthy();
    }
  });
});

describe('ParentHome approving', () => {
  it.each([
    ['chore', 'submissions', 7, 'Dishes', { pending: [chore({ id: 7 })] }],
    ['reward', 'redemptions', 3, 'Ice cream', { pendingRedemptions: [reward({ id: 3 })] }],
    ['transfer', 'transfers', 5, 'Send to Sam', { pendingTransfers: [transfer({ id: 5 })] }],
    ['bonus', 'bonus-requests', 9, 'Bonus request', { pendingBonusRequests: [bonus({ id: 9 })] }],
  ] as const)(
    'approves a %s through its own route, then reads the list again',
    async (_k, route, id, title, items) => {
      const u = user();
      const server = serve([kid(items)]);
      render(<ParentHome />);
      await screen.findByText(title);
      server.set([kid()]);
      await u.click(within(cardOf(title)).getByRole('button', { name: 'Approve' }));

      expect(posts()).toEqual([['POST', `/api/admin/${route}/${id}/approve`, {}]]);
      expect(await screen.findByText('Nothing waiting for Maya.')).toBeTruthy();
      expect(reads()).toHaveLength(2);
    },
  );

  it('disables a card’s buttons while its decision is in flight, so a double tap sends one', async () => {
    const u = user();
    let finish: () => void = () => undefined;
    apiMock.mockImplementation((method: string) =>
      method === 'GET'
        ? Promise.resolve({ kids: [kid({ pending: [chore()] })] })
        : new Promise<void>((r) => (finish = r)),
    );
    render(<ParentHome />);
    await screen.findByText('Dishes');
    const approve = within(cardOf('Dishes')).getByRole('button', { name: 'Approve' });
    await u.click(approve);
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(true));
    for (const name of ['Adjust', 'Reject']) {
      const b = within(cardOf('Dishes')).getByRole('button', { name });
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }
    await u.click(approve);
    expect(posts()).toHaveLength(1);
    await act(async () => finish());
  });

  it.each([
    ['insufficient', 'The balance no longer covers that. You can still reject the request.'],
    ['not_pending', 'That one was already decided. The list is up to date now.'],
    ['not_found', 'That one was already decided. The list is up to date now.'],
    ['anything_else', 'Could not save that. Try again.'],
  ])(
    'explains a %s refusal, and reads the list again so the card shows the truth',
    async (code, message) => {
      const u = user();
      serveFailingWrites([kid({ pending: [chore()] })], () => new ApiError(409, code));
      render(<ParentHome />);
      await screen.findByText('Dishes');
      await u.click(within(cardOf('Dishes')).getByRole('button', { name: 'Approve' }));
      expect(await screen.findByText(message)).toBeTruthy();
      await waitFor(() => expect(reads()).toHaveLength(2));
      // The message is still there after the reload landed.
      expect(screen.getByText(message)).toBeTruthy();
    },
  );

  it('says to try again when the network is down, and keeps the card so it can be retried', async () => {
    const u = user();
    serveFailingWrites([kid({ pending: [chore()] })], () => new TypeError('offline'));
    render(<ParentHome />);
    await screen.findByText('Dishes');
    await u.click(within(cardOf('Dishes')).getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Could not save that. Try again.')).toBeTruthy();
    await waitFor(() => expect(reads()).toHaveLength(2));
    const approve = within(cardOf('Dishes')).getByRole('button', { name: 'Approve' });
    expect((approve as HTMLButtonElement).disabled).toBe(false);
  });

  it('clears an earlier error when the next decision starts', async () => {
    const u = user();
    let writes = 0;
    apiMock.mockImplementation((method: string) => {
      if (method === 'GET') return Promise.resolve({ kids: [kid({ pending: [chore()] })] });
      writes += 1;
      return writes === 1 ? Promise.reject(new TypeError('offline')) : new Promise(() => undefined);
    });
    render(<ParentHome />);
    await screen.findByText('Dishes');
    await u.click(within(cardOf('Dishes')).getByRole('button', { name: 'Approve' }));
    await screen.findByText('Could not save that. Try again.');
    await u.click(within(cardOf('Dishes')).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.queryByText('Could not save that. Try again.')).toBeNull());
  });
});

describe('ParentHome rejecting', () => {
  it.each([
    [
      'chore',
      'Reject this chore?',
      /Maya is not paid for Dishes and can try again\./,
      { pending: [chore()] },
      'Dishes',
    ],
    [
      'reward',
      'Reject this reward?',
      /Maya is not charged for Ice cream and keeps the money\./,
      { pendingRedemptions: [reward()] },
      'Ice cream',
    ],
    [
      'transfer',
      'Reject this transfer?',
      /Maya keeps the money and nothing is sent\./,
      { pendingTransfers: [transfer()] },
      'Send to Sam',
    ],
    [
      'bonus',
      'Reject this bonus request?',
      /Maya is not paid for this bonus request\./,
      { pendingBonusRequests: [bonus()] },
      'Bonus request',
    ],
  ] as const)(
    'asks what happens when a %s is rejected',
    async (_k, heading, body, items, title) => {
      const u = user();
      serve([kid(items)]);
      render(<ParentHome />);
      await screen.findByText(title);
      await u.click(within(cardOf(title)).getByRole('button', { name: 'Reject' }));
      const dialog = openDialog();
      expect(dialog).not.toBeNull();
      expect(within(dialog as HTMLElement).getByText(heading)).toBeTruthy();
      expect(within(dialog as HTMLElement).getByText(body)).toBeTruthy();
      expect(posts()).toHaveLength(0);
    },
  );

  it('sends the rejection with the parent’s note, trimmed', async () => {
    const u = user();
    serve([kid({ pending: [chore({ id: 7 })] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    await u.click(within(cardOf('Dishes')).getByRole('button', { name: 'Reject' }));
    const dialog = openDialog() as HTMLElement;
    await u.type(within(dialog).getByLabelText('Note for the kid (optional)'), '  Still dirty  ');
    await u.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(posts()).toEqual([
      ['POST', '/api/admin/submissions/7/reject', { comment: 'Still dirty' }],
    ]);
    await waitFor(() => expect(openDialog()).toBeNull());
  });

  it('sends the rejection with no comment when the note is blank', async () => {
    const u = user();
    serve([kid({ pendingBonusRequests: [bonus({ id: 9 })] })]);
    render(<ParentHome />);
    await screen.findByText('Bonus request');
    await u.click(within(cardOf('Bonus request')).getByRole('button', { name: 'Reject' }));
    const dialog = openDialog() as HTMLElement;
    await u.type(within(dialog).getByLabelText('Note for the kid (optional)'), '   ');
    await u.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(posts()).toEqual([['POST', '/api/admin/bonus-requests/9/reject', {}]]);
  });

  it('sends nothing when the parent backs out', async () => {
    const u = user();
    serve([kid({ pending: [chore()] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    await u.click(within(cardOf('Dishes')).getByRole('button', { name: 'Reject' }));
    await u.click(within(openDialog() as HTMLElement).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());
    expect(posts()).toHaveLength(0);
  });

  it('starts every rejection with an empty note', async () => {
    const u = user();
    serve([kid({ pending: [chore()] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    await u.click(within(cardOf('Dishes')).getByRole('button', { name: 'Reject' }));
    await u.type(
      within(openDialog() as HTMLElement).getByLabelText('Note for the kid (optional)'),
      'first note',
    );
    await u.click(within(openDialog() as HTMLElement).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());
    await u.click(within(cardOf('Dishes')).getByRole('button', { name: 'Reject' }));
    const note = within(openDialog() as HTMLElement).getByLabelText('Note for the kid (optional)');
    expect((note as HTMLInputElement).value).toBe('');
  });
});

describe('ParentHome approving a different amount', () => {
  async function openAdjust(u: User, title: string) {
    await u.click(within(cardOf(title)).getByRole('button', { name: 'Adjust' }));
    return openDialog() as HTMLElement;
  }
  const amountBox = (d: HTMLElement) =>
    within(d).getByLabelText('Approved amount ($)') as HTMLInputElement;

  async function typeAmount(u: User, d: HTMLElement, text: string) {
    await u.clear(amountBox(d));
    if (text !== '') await u.type(amountBox(d), text);
  }

  it('starts from the standard pay and says what it is', async () => {
    const u = user();
    serve([kid({ pending: [chore({ valueCents: 75, kidComment: 'Did it twice' })] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    const d = await openAdjust(u, 'Dishes');
    expect(within(d).getByText('Adjust & approve chore')).toBeTruthy();
    expect(amountBox(d).value).toBe('0.75');
    expect(within(d).getByText('Standard pay for Dishes: $0.75.')).toBeTruthy();
    expect(within(d).getByText(/Maya wrote:/)).toBeTruthy();
    expect(within(d).getByText(/Did it twice/)).toBeTruthy();
  });

  it('approves the typed amount, with the parent’s note, in cents', async () => {
    const u = user();
    serve([kid({ pending: [chore({ id: 7 })] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    const d = await openAdjust(u, 'Dishes');
    await typeAmount(u, d, '0.5');
    expect(within(d).getByText('Will pay 50 pts ($0.50)')).toBeTruthy();
    await u.type(within(d).getByLabelText('Note for the kid (optional)'), 'Half done');
    await u.click(within(d).getByRole('button', { name: 'Approve $0.50' }));
    expect(posts()).toEqual([
      ['POST', '/api/admin/submissions/7/approve', { comment: 'Half done', amountCents: 50 }],
    ]);
    await waitFor(() => expect(openDialog()).toBeNull());
  });

  it('can approve a chore for nothing, which a bonus cannot be', async () => {
    const u = user();
    serve([kid({ pending: [chore({ id: 7 })], pendingBonusRequests: [bonus({ id: 9 })] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    let d = await openAdjust(u, 'Dishes');
    await typeAmount(u, d, '0');
    expect(
      (within(d).getByRole('button', { name: 'Approve $0.00' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    await u.click(within(d).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());

    d = await openAdjust(u, 'Bonus request');
    expect(within(d).getByText('Adjust & approve bonus')).toBeTruthy();
    expect(within(d).getByText('Maya requested $2.00.')).toBeTruthy();
    await typeAmount(u, d, '0');
    expect((within(d).getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(within(d).getByText('Enter an amount from $0.01 to $1,000.00.')).toBeTruthy();
  });

  it.each([
    ['1000', true],
    ['1000.00', true],
    ['1000.01', false],
    ['abc', false],
    ['-1', false],
    ['1.234', false],
    ['', false],
  ])('treats %j as %s', async (text, valid) => {
    const u = user();
    serve([kid({ pending: [chore()] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    const d = await openAdjust(u, 'Dishes');
    await typeAmount(u, d, text);
    const primary = within(d)
      .getAllByRole('button')
      .filter((b) => /^Approve/.test(b.textContent ?? ''))[0];
    expect((primary as HTMLButtonElement).disabled).toBe(!valid);
    if (text !== '' && !valid) {
      expect(within(d).getByText('Enter an amount from $0.00 to $1,000.00.')).toBeTruthy();
    }
  });

  it('sends nothing when the amount is not valid', async () => {
    const u = user();
    serve([kid({ pending: [chore()] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    const d = await openAdjust(u, 'Dishes');
    await typeAmount(u, d, '2000');
    await u.click(within(d).getByRole('button', { name: 'Approve' }));
    expect(posts()).toHaveLength(0);
  });

  it('offers to fix a bonus the kid typed in whole dollars instead of cents', async () => {
    const u = user();
    serve([kid({ pendingBonusRequests: [bonus({ amountCents: 1000 })] })]);
    render(<ParentHome />);
    await screen.findByText('Bonus request');
    const d = await openAdjust(u, 'Bonus request');
    expect(amountBox(d).value).toBe('10.00');
    await u.click(within(d).getByRole('button', { name: 'Fix decimal to $0.10 (10¢)' }));
    expect(amountBox(d).value).toBe('0.10');
    expect(within(d).getByRole('button', { name: 'Approve $0.10' })).toBeTruthy();
  });

  it.each([
    ['a bonus under $10', { pendingBonusRequests: [bonus({ amountCents: 900 })] }, 'Bonus request'],
    [
      'a bonus that is not whole dollars',
      { pendingBonusRequests: [bonus({ amountCents: 1050 })] },
      'Bonus request',
    ],
    ['a chore, even a big one', { pending: [chore({ valueCents: 1000 })] }, 'Dishes'],
  ] as const)('does not offer the decimal fix for %s', async (_n, items, title) => {
    const u = user();
    serve([kid(items)]);
    render(<ParentHome />);
    await screen.findByText(title);
    const d = await openAdjust(u, title);
    expect(within(d).queryByRole('button', { name: /Fix decimal/ })).toBeNull();
  });

  it('starts each adjustment from the item’s own pay and an empty note', async () => {
    const u = user();
    serve([
      kid({
        pending: [
          chore({ valueCents: 75 }),
          chore({ id: 8, choreTitle: 'Trash', valueCents: 125, submittedAt: 2000 }),
        ],
      }),
    ]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    let d = await openAdjust(u, 'Dishes');
    await typeAmount(u, d, '0.10');
    await u.type(within(d).getByLabelText('Note for the kid (optional)'), 'stale');
    await u.click(within(d).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());
    d = await openAdjust(u, 'Trash');
    expect(amountBox(d).value).toBe('1.25');
    expect(
      (within(d).getByLabelText('Note for the kid (optional)') as HTMLInputElement).value,
    ).toBe('');
  });
});

describe('ParentHome batch approval', () => {
  const two = () =>
    kid({
      pending: [
        chore({ id: 7, valueCents: 75, submittedAt: 1000 }),
        chore({ id: 8, choreTitle: 'Trash', valueCents: 50, submittedAt: 1001 }),
      ],
    });

  it('offers batch controls only when at least two items are waiting', async () => {
    serve([kid({ pending: [chore()] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    expect(screen.queryByRole('button', { name: /Approve all/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Select items' })).toBeNull();
  });

  it('summarises what Approve all will do, in dollars, before sending anything', async () => {
    const u = user();
    serve([
      kid({
        pending: [
          chore({ id: 7, valueCents: 75 }),
          chore({ id: 8, choreTitle: 'Trash', valueCents: 50 }),
        ],
        pendingBonusRequests: [bonus({ id: 9, amountCents: 200 })],
        pendingRedemptions: [reward({ id: 3, costCents: 250 })],
        pendingTransfers: [transfer({ id: 5, amountCents: 100 })],
      }),
    ]);
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Approve all (5)' }));
    const d = openDialog() as HTMLElement;
    expect(within(d).getByText('Approve 5 items?')).toBeTruthy();
    expect(
      within(d).getByText(
        '2 chores (+$1.25), 1 bonus (+$2.00), 1 reward (-$2.50), 1 transfer ($1.00)',
      ),
    ).toBeTruthy();
    expect(batchMock).not.toHaveBeenCalled();
  });

  it('uses the singular for one of a kind, and for the heading of a single item', async () => {
    const u = user();
    serve([
      kid({ pendingBonusRequests: [bonus({ id: 9, amountCents: 200 })], pending: [chore()] }),
    ]);
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Select items' }));
    await u.click(screen.getByRole('checkbox', { name: 'Select Dishes for Maya' }));
    await u.click(screen.getByRole('button', { name: 'Approve selected (1)' }));
    const d = openDialog() as HTMLElement;
    expect(within(d).getByText('Approve 1 item?')).toBeTruthy();
    expect(within(d).getByText('1 chore (+$0.75)')).toBeTruthy();
  });

  it('sends exactly the items listed, with their kinds, and reports the outcome in dollars', async () => {
    const u = user();
    const server = serve([
      kid({
        pending: [chore({ id: 7, submittedAt: 1000 })],
        pendingBonusRequests: [bonus({ id: 9, requestedAt: 1001 })],
      }),
    ]);
    batchMock.mockResolvedValue({
      ...batchOk,
      approvedCount: 2,
      skippedCount: 1,
      earnedCents: 275,
      spentCents: 250,
      autoSavedCents: 50,
    });
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Approve all (2)' }));
    server.set([kid()]);
    await u.click(
      within(openDialog() as HTMLElement).getByRole('button', { name: 'Approve 2 items' }),
    );

    expect(batchMock).toHaveBeenCalledWith([
      { kind: 'chore', id: 7 },
      { kind: 'bonus', id: 9 },
    ]);
    expect(
      await screen.findByText(
        'Approved 2 items: +$2.75 earned · -$2.50 spent · $0.50 auto-saved (1 skipped).',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(openDialog()).toBeNull());
    expect(await screen.findByText('Nothing waiting for Maya.')).toBeTruthy();
  });

  it('leaves out the parts of the summary that are zero', async () => {
    const u = user();
    serve([two()]);
    batchMock.mockResolvedValue({ ...batchOk, approvedCount: 1, earnedCents: 75 });
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Approve all (2)' }));
    await u.click(
      within(openDialog() as HTMLElement).getByRole('button', { name: 'Approve 2 items' }),
    );
    expect(await screen.findByText('Approved 1 item: +$0.75 earned.')).toBeTruthy();
  });

  it('says the batch failed, closes the dialog and keeps every item waiting', async () => {
    const u = user();
    serve([two()]);
    batchMock.mockRejectedValue(new TypeError('offline'));
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Approve all (2)' }));
    await u.click(
      within(openDialog() as HTMLElement).getByRole('button', { name: 'Approve 2 items' }),
    );
    expect(await screen.findByText('Could not complete batch approval. Try again.')).toBeTruthy();
    await waitFor(() => expect(openDialog()).toBeNull());
    expect(screen.getByText('Dishes')).toBeTruthy();
    expect(screen.getByText('Trash')).toBeTruthy();
  });

  it('sends nothing when the parent cancels the confirmation', async () => {
    const u = user();
    serve([two()]);
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Approve all (2)' }));
    await u.click(within(openDialog() as HTMLElement).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());
    expect(batchMock).not.toHaveBeenCalled();
  });

  it('lets the parent pick items, with a live count, and approve only those', async () => {
    const u = user();
    serve([two()]);
    batchMock.mockResolvedValue({ ...batchOk, approvedCount: 1 });
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Select items' }));
    const approveSelected = () =>
      screen.getByRole('button', { name: /^Approve selected/ }) as HTMLButtonElement;
    expect(approveSelected().textContent).toBe('Approve selected (0)');
    expect(approveSelected().disabled).toBe(true);

    await u.click(screen.getByRole('checkbox', { name: 'Select Trash for Maya' }));
    expect(approveSelected().textContent).toBe('Approve selected (1)');
    expect(approveSelected().disabled).toBe(false);
    await u.click(approveSelected());
    await u.click(
      within(openDialog() as HTMLElement).getByRole('button', { name: 'Approve 1 item' }),
    );
    expect(batchMock).toHaveBeenCalledWith([{ kind: 'chore', id: 8 }]);
    // A finished batch leaves selection mode.
    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
  });

  it('selects and clears everything with one checkbox, and unselects one item', async () => {
    const u = user();
    serve([two()]);
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Select items' }));
    await u.click(screen.getByRole('checkbox', { name: 'Select all (2)' }));
    expect(screen.getByRole('button', { name: 'Approve selected (2)' })).toBeTruthy();
    await u.click(screen.getByRole('checkbox', { name: 'Select Dishes for Maya' }));
    expect(screen.getByRole('button', { name: 'Approve selected (1)' })).toBeTruthy();
    await u.click(screen.getByRole('checkbox', { name: 'Select all (2)' }));
    expect(screen.getByRole('button', { name: 'Approve selected (2)' })).toBeTruthy();
    await u.click(screen.getByRole('checkbox', { name: 'Clear all' }));
    expect(screen.getByRole('button', { name: 'Approve selected (0)' })).toBeTruthy();
  });

  it('leaves selection mode with Done and forgets what was picked', async () => {
    const u = user();
    serve([two()]);
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Select items' }));
    await u.click(screen.getByRole('checkbox', { name: 'Select Dishes for Maya' }));
    await u.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Select items' }));
    expect(screen.getByRole('button', { name: 'Approve selected (0)' })).toBeTruthy();
  });

  it('forgets the selection when the parent switches kid', async () => {
    const u = user();
    serve([two(), kid({ id: 2, displayName: 'Sam' })]);
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Select items' }));
    await u.click(screen.getByRole('checkbox', { name: 'Select Dishes for Maya' }));
    await u.click(screen.getByRole('tab', { name: 'Sam' }));
    await u.click(screen.getByRole('tab', { name: 'Maya' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Select items' }));
    expect(screen.getByRole('button', { name: 'Approve selected (0)' })).toBeTruthy();
  });

  it('clears the approval banner and any error when the parent switches kid', async () => {
    const u = user();
    const server = serve([
      kid({ id: 1, displayName: 'Maya' }),
      kid({
        id: 2,
        displayName: 'Sam',
        pending: [
          chore({ id: 7, kidName: 'Sam', valueCents: 260, submittedAt: 1000 }),
          chore({ id: 8, kidName: 'Sam', choreTitle: 'Trash', valueCents: 200, submittedAt: 1001 }),
        ],
      }),
    ]);
    batchMock.mockResolvedValue({ ...batchOk, approvedCount: 2, earnedCents: 460 });
    render(<ParentHome />);
    await u.click(await screen.findByRole('tab', { name: 'Sam' }));
    await u.click(await screen.findByRole('button', { name: 'Approve all (2)' }));
    server.set([kid({ id: 1, displayName: 'Maya' }), kid({ id: 2, displayName: 'Sam' })]);
    await u.click(
      within(openDialog() as HTMLElement).getByRole('button', { name: 'Approve 2 items' }),
    );
    expect(await screen.findByText('Approved 2 items: +$4.60 earned.')).toBeTruthy();

    await u.click(screen.getByRole('tab', { name: 'Maya' }));
    expect(screen.queryByText('Approved 2 items: +$4.60 earned.')).toBeNull();

    // A batch error on one kid's tab also clears when switching to another kid.
    server.set([
      kid({
        id: 1,
        displayName: 'Maya',
        pending: [
          chore({ id: 9, valueCents: 75, submittedAt: 1000 }),
          chore({ id: 10, choreTitle: 'Trash', valueCents: 50, submittedAt: 1001 }),
        ],
      }),
      kid({ id: 2, displayName: 'Sam' }),
    ]);
    await refreshFromOutside();
    batchMock.mockRejectedValue(new TypeError('offline'));
    await u.click(await screen.findByRole('button', { name: 'Approve all (2)' }));
    await u.click(
      within(openDialog() as HTMLElement).getByRole('button', { name: 'Approve 2 items' }),
    );
    expect(await screen.findByText('Could not complete batch approval. Try again.')).toBeTruthy();

    await u.click(screen.getByRole('tab', { name: 'Sam' }));
    expect(screen.queryByText('Could not complete batch approval. Try again.')).toBeNull();
  });

  it('disables the other buttons while the batch is being sent', async () => {
    const u = user();
    serve([two()]);
    let finish: () => void = () => undefined;
    batchMock.mockReturnValue(new Promise((r) => (finish = () => r(batchOk))));
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Approve all (2)' }));
    await u.click(
      within(openDialog() as HTMLElement).getByRole('button', { name: 'Approve 2 items' }),
    );
    await waitFor(() => {
      const approve = within(cardOf('Dishes')).getByRole('button', { name: 'Approve' });
      expect((approve as HTMLButtonElement).disabled).toBe(true);
    });
    expect(
      (screen.getByRole('button', { name: 'Select items' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await act(async () => finish());
  });
});

describe('ParentHome chores sent more than once', () => {
  const twice = () =>
    kid({
      pending: [
        chore({ id: 7, occurrenceId: 1, submittedAt: 1000 }),
        chore({ id: 8, occurrenceId: 1, submittedAt: 1030 }),
        chore({ id: 9, occurrenceId: 2, choreTitle: 'Trash', submittedAt: 90_000 }),
      ],
    });

  it('warns about the chore submitted twice and tags both cards', async () => {
    serve([twice()]);
    render(<ParentHome />);
    expect(await screen.findByText('1 chore submitted more than once')).toBeTruthy();
    expect(screen.getByText('Duplicate · 1 of 2')).toBeTruthy();
    expect(screen.getByText('Duplicate · 2 of 2')).toBeTruthy();
    expect(within(cardOf('Trash')).queryByText(/Duplicate|Repeat/)).toBeNull();
  });

  it('says how many chores were sent more than once when it is more than one', async () => {
    serve([
      kid({
        pending: [
          chore({ id: 7, occurrenceId: 1 }),
          chore({ id: 8, occurrenceId: 1 }),
          chore({ id: 9, occurrenceId: 2, choreTitle: 'Trash' }),
          chore({ id: 10, occurrenceId: 2, choreTitle: 'Trash' }),
        ],
      }),
    ]);
    render(<ParentHome />);
    expect(await screen.findByText('2 chores submitted more than once')).toBeTruthy();
  });

  it('leaves flagged chores out of Approve all', async () => {
    const u = user();
    serve([twice()]);
    render(<ParentHome />);
    await screen.findByText('Trash');
    // Only one chore is not flagged, so there is nothing to approve in bulk.
    expect(screen.queryByRole('button', { name: /Approve all/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Select items' })).toBeTruthy();
    await u.click(screen.getByRole('button', { name: 'Select items' }));
  });

  it('filters the queue to just the flagged chores and back', async () => {
    const u = user();
    serve([twice()]);
    render(<ParentHome />);
    await screen.findByText('Trash');
    await u.click(screen.getByRole('tab', { name: 'Flagged (2)' }));
    expect(screen.queryByText('Trash')).toBeNull();
    expect(document.querySelectorAll('.cds--card')).toHaveLength(2);
    await u.click(screen.getByRole('tab', { name: 'All (3)' }));
    expect(screen.getByText('Trash')).toBeTruthy();
  });

  it('does not offer the filter when everything or nothing is flagged', async () => {
    serve([
      kid({ pending: [chore({ id: 7, occurrenceId: 1 }), chore({ id: 8, occurrenceId: 1 })] }),
    ]);
    render(<ParentHome />);
    await screen.findByText('1 chore submitted more than once');
    expect(screen.queryByRole('tab', { name: /^Flagged/ })).toBeNull();
  });

  it('warns in the confirmation when a flagged chore is included', async () => {
    const u = user();
    serve([twice()]);
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Select items' }));
    await u.click(
      screen.getAllByRole('checkbox', { name: 'Select Dishes for Maya' })[0] as HTMLElement,
    );
    await u.click(screen.getByRole('button', { name: 'Approve selected (1)' }));
    expect(
      within(openDialog() as HTMLElement).getByText('Includes duplicate-flagged chore(s)'),
    ).toBeTruthy();
  });

  it('does not warn when none of the chosen chores is flagged', async () => {
    const u = user();
    serve([
      kid({
        pending: [
          chore({ id: 7, occurrenceId: 1 }),
          chore({ id: 8, occurrenceId: 2, choreTitle: 'Trash' }),
        ],
      }),
    ]);
    render(<ParentHome />);
    await u.click(await screen.findByRole('button', { name: 'Approve all (2)' }));
    expect(within(openDialog() as HTMLElement).queryByText(/duplicate-flagged/)).toBeNull();
  });
});

describe('ParentHome staying up to date', () => {
  it('shows a kid’s new request when the app refreshes', async () => {
    const server = serve([kid()]);
    render(<ParentHome />);
    await screen.findByText('Nothing waiting for Maya.');
    server.set([kid({ pendingBonusRequests: [bonus()] })]);
    await refreshFromOutside();
    expect(await screen.findByText('Bonus request')).toBeTruthy();
  });

  it('ignores a refresh that fails, so a blip does not put an error over a good list', async () => {
    serve([kid({ pending: [chore()] })]);
    render(<ParentHome />);
    await screen.findByText('Dishes');
    apiMock.mockImplementation(() => Promise.reject(new TypeError('offline')));
    await refreshFromOutside();
    await waitFor(() => expect(reads()).toHaveLength(2));
    expect(screen.queryByText('Could not load Home. Try again.')).toBeNull();
    expect(screen.getByText('Dishes')).toBeTruthy();
  });

  it('never lets a slow, older read bring back an item that was just decided', async () => {
    const releases: ((v: { kids: HomeKid[] }) => void)[] = [];
    apiMock.mockImplementationOnce(() => Promise.resolve({ kids: [kid({ pending: [chore()] })] }));
    render(<ParentHome />);
    await screen.findByText('Dishes');

    // Two refreshes in a row: the first one is slow, the second one is fast and already shows the
    // chore decided. The slow one then lands with the old picture.
    apiMock.mockImplementation(() => new Promise<{ kids: HomeKid[] }>((r) => releases.push(r)));
    await refreshFromOutside();
    await refreshFromOutside();
    await waitFor(() => expect(releases).toHaveLength(2));
    await act(async () => releases[1]?.({ kids: [kid()] }));
    expect(await screen.findByText('Nothing waiting for Maya.')).toBeTruthy();
    await act(async () => releases[0]?.({ kids: [kid({ pending: [chore()] })] }));
    expect(screen.queryByText('Dishes')).toBeNull();
    expect(screen.getByText('Nothing waiting for Maya.')).toBeTruthy();
  });
});

describe('ParentHome gifting a Time Vault', () => {
  it('opens the gift dialog for the chosen kid, then confirms and reads the balance again', async () => {
    const u = user();
    const server = serve([kid({ id: 1, displayName: 'Maya' }), kid({ id: 2, displayName: 'Sam' })]);
    giftMock.mockResolvedValue({
      id: 5,
      replay: false,
      principalCents: 1000,
      durationDays: 30,
      bonusCents: 100,
      maturityCents: 1100,
      maturesAt: 2_000_000_000,
      giftNote: null,
    });
    render(<ParentHome />);
    await u.click(await screen.findByRole('tab', { name: 'Sam' }));
    await u.click(await screen.findByLabelText('Gift Time Vault'));
    const d = openDialog() as HTMLElement;
    expect(within(d).getByText('Gift a Time Vault to Sam')).toBeTruthy();

    server.set([kid({ id: 1, displayName: 'Maya' }), kid({ id: 2, displayName: 'Sam' })]);
    const readsBefore = reads().length;
    await u.click(within(d).getByRole('button', { name: 'Gift $10.00' }));
    expect(giftMock).toHaveBeenCalledWith(
      2,
      expect.objectContaining({ principalCents: 1000, durationDays: 30 }),
    );
    await waitFor(() => expect(openDialog()).toBeNull());
    expect(await screen.findByText('Gifted $10.00 30-day Time Vault to Sam.')).toBeTruthy();
    await waitFor(() => expect(reads().length).toBeGreaterThan(readsBefore));
    await u.click(screen.getByRole('button', { name: /close notification/i }));
    expect(screen.queryByText('Gifted $10.00 30-day Time Vault to Sam.')).toBeNull();
  });

  it('closes the gift dialog cleanly when cancelled without sending', async () => {
    const u = user();
    serve([kid({ id: 1, displayName: 'Maya' })]);
    render(<ParentHome />);
    await u.click(await screen.findByLabelText('Gift Time Vault'));
    const d = openDialog() as HTMLElement;
    await u.click(within(d).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());
    expect(giftMock).not.toHaveBeenCalled();
  });

  it('hides the Gift Time Vault button when viewing All pending across kids', async () => {
    const u = user();
    serve([
      kid({ id: 1, displayName: 'Maya', pending: [chore({ id: 1 })] }),
      kid({ id: 2, displayName: 'Sam', pending: [chore({ id: 2 })] }),
    ]);
    render(<ParentHome />);
    expect(await screen.findByLabelText('Gift Time Vault')).toBeTruthy();
    await u.click(screen.getByRole('tab', { name: 'All (2)' }));
    expect(screen.queryByLabelText('Gift Time Vault')).toBeNull();
  });
});

describe('ParentHome adding or deducting money', () => {
  async function openMoney(u: User, label: 'Add money' | 'Deduct money') {
    await u.click(await screen.findByLabelText(label));
    return openDialog() as HTMLElement;
  }

  async function fill(
    u: User,
    d: HTMLElement,
    v: { category: string; amount: string; reason: string; note?: string },
  ) {
    await u.click(within(d).getByRole('button', { name: v.category }));
    await u.type(within(d).getByLabelText('Amount ($)'), v.amount);
    await u.type(within(d).getByLabelText('Reason'), v.reason);
    if (v.note) await u.type(within(d).getByLabelText('Note (optional)'), v.note);
  }

  const primary = (d: HTMLElement, name: string) =>
    within(d)
      .getAllByRole('button', { name })
      .find((b) => b.className.includes('cds--btn--primary')) as HTMLButtonElement;

  it('opens the dialog for the chosen kid and direction', async () => {
    const u = user();
    serve([kid({ id: 1, displayName: 'Maya' }), kid({ id: 2, displayName: 'Sam' })]);
    render(<ParentHome />);
    let d = await openMoney(u, 'Add money');
    expect(within(d).getByText('Add money for Maya')).toBeTruthy();
    await u.click(within(d).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());

    await u.click(screen.getByRole('tab', { name: 'Sam' }));
    d = await openMoney(u, 'Deduct money');
    expect(within(d).getByText('Deduct money from Sam')).toBeTruthy();
  });

  it('offers different reasons for adding and for deducting', async () => {
    const u = user();
    serve([kid()]);
    render(<ParentHome />);
    let d = await openMoney(u, 'Add money');
    for (const c of ['Bonus / gift', 'Coins & cash', 'Refund', 'Correction', 'Other']) {
      expect(within(d).getByRole('button', { name: c })).toBeTruthy();
    }
    expect(within(d).queryByRole('button', { name: 'Consequence / fine' })).toBeNull();
    await u.click(within(d).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());

    d = await openMoney(u, 'Deduct money');
    for (const c of ['Consequence / fine', 'Purchase / cash-out', 'Correction', 'Other']) {
      expect(within(d).getByRole('button', { name: c })).toBeTruthy();
    }
    expect(within(d).queryByRole('button', { name: 'Bonus / gift' })).toBeNull();
  });

  it('cannot be saved until there is a category, an amount of at least one cent and a reason', async () => {
    const u = user();
    serve([kid()]);
    render(<ParentHome />);
    const d = await openMoney(u, 'Add money');
    expect(primary(d, 'Add money').disabled).toBe(true);
    await u.click(within(d).getByRole('button', { name: 'Bonus / gift' }));
    expect(primary(d, 'Add money').disabled).toBe(true);
    await u.type(within(d).getByLabelText('Amount ($)'), '0');
    await u.type(within(d).getByLabelText('Reason'), 'Gift');
    expect(primary(d, 'Add money').disabled).toBe(true);
    expect(within(d).getByText('Enter an amount like 5 or 5.50.')).toBeTruthy();
    await u.clear(within(d).getByLabelText('Amount ($)'));
    await u.type(within(d).getByLabelText('Amount ($)'), '0.01');
    expect(primary(d, 'Add money').disabled).toBe(false);
    await u.clear(within(d).getByLabelText('Reason'));
    await u.type(within(d).getByLabelText('Reason'), '   ');
    expect(primary(d, 'Add money').disabled).toBe(true);
  });

  it('adds money: one change in whole cents, then closes and reads the balance again', async () => {
    const u = user();
    const server = serve([kid({ balanceCents: 1250 })]);
    render(<ParentHome />);
    const d = await openMoney(u, 'Add money');
    await fill(u, d, {
      category: 'Bonus / gift',
      amount: '5.50',
      reason: '  Birthday money  ',
      note: 'From Grandma',
    });
    server.set([kid({ balanceCents: 1800 })]);
    await u.click(primary(d, 'Add money'));

    expect(posts()).toHaveLength(1);
    const [, url, body] = posts()[0] as [string, string, Record<string, unknown>];
    expect(url).toBe('/api/admin/kids/1/adjustments');
    expect(body).toMatchObject({
      direction: 'add',
      amountCents: 550,
      category: 'bonus',
      reason: 'Birthday money',
      note: 'From Grandma',
    });
    expect(typeof body.clientId).toBe('string');
    await waitFor(() => expect(openDialog()).toBeNull());
    expect(await screen.findByText(/18\.00/)).toBeTruthy();
  });

  it('deducts money and leaves out a blank note', async () => {
    const u = user();
    serve([kid()]);
    render(<ParentHome />);
    const d = await openMoney(u, 'Deduct money');
    await fill(u, d, { category: 'Consequence / fine', amount: '$2', reason: 'Left a mess' });
    await u.click(primary(d, 'Deduct money'));
    const body = (posts()[0] as [string, string, Record<string, unknown>])[2];
    expect(body).toMatchObject({
      direction: 'deduct',
      amountCents: 200,
      category: 'consequence',
      reason: 'Left a mess',
    });
    expect(body.note).toBeUndefined();
  });

  it('explains when the kid does not have that much available, and stays open to fix it', async () => {
    const u = user();
    serveFailingWrites([kid()], () => new ApiError(409, 'insufficient'));
    render(<ParentHome />);
    const d = await openMoney(u, 'Deduct money');
    await fill(u, d, { category: 'Consequence / fine', amount: '500', reason: 'Fine' });
    await u.click(primary(d, 'Deduct money'));
    expect(
      await within(d).findByText(
        'Maya does not have that much available. Money held for a reward request cannot be taken.',
      ),
    ).toBeTruthy();
    expect(openDialog()).not.toBeNull();
    expect(primary(d, 'Deduct money').disabled).toBe(false);
  });

  it('warns that a change may already have gone through when the server says so', async () => {
    const u = user();
    serveFailingWrites([kid()], () => new ApiError(409, 'client_id_conflict'));
    render(<ParentHome />);
    const d = await openMoney(u, 'Add money');
    await fill(u, d, { category: 'Other', amount: '1', reason: 'x' });
    await u.click(primary(d, 'Add money'));
    expect(
      await within(d).findByText(
        'That change may have already gone through. Close this and check the balance before trying again.',
      ),
    ).toBeTruthy();
  });

  it('keeps the same clientId when the network drops, so a retry cannot apply twice', async () => {
    const u = user();
    let writes = 0;
    apiMock.mockImplementation((method: string) => {
      if (method === 'GET') return Promise.resolve({ kids: [kid()] });
      writes += 1;
      return writes === 1
        ? Promise.reject(new TypeError('offline'))
        : Promise.resolve({ ok: true });
    });
    render(<ParentHome />);
    const d = await openMoney(u, 'Add money');
    await fill(u, d, { category: 'Refund', amount: '3', reason: 'Refund' });
    await u.click(primary(d, 'Add money'));
    expect(await within(d).findByText('Could not save that. Try again.')).toBeTruthy();
    await u.click(primary(d, 'Add money'));
    await waitFor(() => expect(posts()).toHaveLength(2));
    const ids = posts().map((c) => (c[2] as { clientId: string }).clientId);
    expect(ids[0]).toBe(ids[1]);
  });

  it('makes a fresh clientId after a definite refusal, and after the parent changes the amount', async () => {
    const u = user();
    let writes = 0;
    apiMock.mockImplementation((method: string) => {
      if (method === 'GET') return Promise.resolve({ kids: [kid()] });
      writes += 1;
      return writes < 3
        ? Promise.reject(new ApiError(409, 'insufficient'))
        : Promise.resolve({ ok: true });
    });
    render(<ParentHome />);
    const d = await openMoney(u, 'Deduct money');
    await fill(u, d, { category: 'Other', amount: '9', reason: 'Fine' });
    await u.click(primary(d, 'Deduct money'));
    await within(d).findByText(/does not have that much available/);
    await u.click(primary(d, 'Deduct money'));
    await waitFor(() => expect(posts()).toHaveLength(2));
    await u.clear(within(d).getByLabelText('Amount ($)'));
    await u.type(within(d).getByLabelText('Amount ($)'), '1');
    await within(d).findByText(/does not have that much available/);
    await u.click(primary(d, 'Deduct money'));
    await waitFor(() => expect(posts()).toHaveLength(3));
    const ids = posts().map((c) => (c[2] as { clientId: string }).clientId);
    expect(new Set(ids).size).toBe(3);
  });

  it('does not send a second change while the first is being saved', async () => {
    const u = user();
    let finish: () => void = () => undefined;
    apiMock.mockImplementation((method: string) =>
      method === 'GET'
        ? Promise.resolve({ kids: [kid()] })
        : new Promise<void>((r) => (finish = r)),
    );
    render(<ParentHome />);
    const d = await openMoney(u, 'Add money');
    await fill(u, d, { category: 'Bonus / gift', amount: '1', reason: 'Gift' });
    await u.click(primary(d, 'Add money'));
    await waitFor(() => expect(primary(d, 'Add money').disabled).toBe(true));
    await u.click(primary(d, 'Add money'));
    expect(posts()).toHaveLength(1);
    await act(async () => finish());
  });

  it('starts every opening empty', async () => {
    const u = user();
    serve([kid()]);
    render(<ParentHome />);
    let d = await openMoney(u, 'Add money');
    await u.type(within(d).getByLabelText('Reason'), 'half typed');
    await u.click(within(d).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(openDialog()).toBeNull());
    d = await openMoney(u, 'Add money');
    expect((within(d).getByLabelText('Reason') as HTMLInputElement).value).toBe('');
  });
});
