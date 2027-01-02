// Tests for the parent "Rewards" list (src/web/views/Rewards.tsx), rendered in happy-dom (ADR 0039).
// Only `api` is replaced, and the side panel (tested in RewardPanel.test.tsx) is a small stand-in
// that shows what the list gave it. They protect what a parent decides here: every price comes from
// cents, which kids get a shop switch and what flipping one sends, the switch only moves after the
// server agrees, archiving asks first and sends nothing when cancelled, a failure always says so,
// and the list is read again after a save or an archive.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KidShop, Person, Reward } from '../../../src/web/api';
import { callsTo, openDialog, pageButton } from '../helpers';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));
vi.mock('../../../src/web/views/rewards/RewardPanel', async () => {
  const { useState } = await import('react');
  return {
    RewardPanel: (p: {
      reward: Reward | null;
      kids: Person[];
      isDemo?: boolean;
      onClose: () => void;
      onArchive: () => void;
      onSaved: () => void;
    }) => {
      // Set once at mount, so a reward switch that does not remount shows up as a stale title.
      const [startedWith] = useState(p.reward?.title ?? 'a new reward');
      return (
        <div data-testid="panel" data-demo={String(p.isDemo)}>
          <p>Panel for {startedWith}</p>
          <p>Kids offered: {p.kids.map((k) => k.displayName).join(', ')}</p>
          <button onClick={p.onClose}>Panel close</button>
          <button onClick={p.onArchive}>Panel archive</button>
          <button onClick={p.onSaved}>Panel saved</button>
        </div>
      );
    },
  };
});

import { Rewards } from '../../../src/web/views/rewards/Rewards';

const LOAD_ERROR = 'Could not load rewards. Try again.';

function reward(over: Partial<Reward> = {}): Reward {
  return {
    id: 1,
    title: 'Movie night',
    description: '',
    priceCents: 1250,
    dailyLimit: 1,
    icon: null,
    sound: null,
    kids: [],
    ...over,
  };
}

function person(over: Partial<Person> = {}): Person {
  return {
    id: 4,
    role: 'kid',
    displayName: 'Maya',
    email: 'maya@example.com',
    active: true,
    avatarVersion: null,
    ...over,
  };
}

const MAYA = person({ id: 4, displayName: 'Maya' });
const LEO = person({ id: 5, displayName: 'Leo', email: 'leo@example.com' });
const PARENT = person({ id: 1, role: 'parent', displayName: 'Dana', email: 'dana@example.com' });
const GONE = person({ id: 6, displayName: 'Old kid', active: false });

/** What the Worker would answer, which a test changes to script a story. */
const server = {
  rewards: [reward()] as Reward[],
  shops: [] as KidShop[],
  people: [MAYA, LEO, PARENT, GONE] as Person[],
  put: async (): Promise<unknown> => ({}),
  post: async (): Promise<unknown> => ({}),
};

const user = () => userEvent.setup();
const reads = () => callsTo(mocks.api, 'GET');
const puts = () => callsTo(mocks.api, 'PUT');
const posts = () => callsTo(mocks.api, 'POST');

async function show(props: { isDemo?: boolean } = {}) {
  const result = render(<Rewards {...props} />);
  await screen.findByRole('heading', { name: 'Rewards' });
  await screen.findByRole('button', { name: 'Add reward' });
  return result;
}

const panel = () => screen.queryByTestId('panel');
const shopSwitch = (name: string) => screen.getByRole('switch', { name }) as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  server.rewards = [reward()];
  server.shops = [];
  server.people = [MAYA, LEO, PARENT, GONE];
  server.put = async () => ({});
  server.post = async () => ({});
  mocks.api.mockImplementation(async (method: string, path: string) => {
    if (method === 'GET') {
      return path === '/api/admin/rewards'
        ? { rewards: server.rewards, shops: server.shops }
        : { people: server.people };
    }
    return method === 'PUT' ? server.put() : server.post();
  });
});

describe('Rewards loading and errors', () => {
  it('shows progress, and no Add button, until the lists arrive', async () => {
    mocks.api.mockReturnValue(new Promise(() => {}));
    render(<Rewards />);
    expect(screen.getByText('Loading rewards')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add reward' })).toBeNull();
  });

  it('reads the rewards and the people together', async () => {
    await show();
    expect(
      reads()
        .map((c) => c[1])
        .sort(),
    ).toEqual(['/api/admin/people', '/api/admin/rewards']);
  });

  it('says it could not load, with no spinner and no Add button, when the rewards fail', async () => {
    mocks.api.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/rewards') throw new Error('boom');
      return { people: [] };
    });
    render(<Rewards />);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.queryByText('Loading rewards')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add reward' })).toBeNull();
  });

  it('says it could not load when only the people fail, rather than showing a list with no kids', async () => {
    mocks.api.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/people') throw new Error('boom');
      return { rewards: [reward()], shops: [] };
    });
    render(<Rewards />);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.queryByText('Movie night')).toBeNull();
  });
});

describe('Rewards list', () => {
  it('says there are none, with the way to add one, when the list is empty', async () => {
    server.rewards = [];
    await show();
    expect(screen.getByText('No rewards yet. Add the first one.')).toBeTruthy();
    expect(screen.queryByText('No rewards match that search.')).toBeNull();
    expect(pageButton('Add reward')).toBeTruthy();
  });

  it('shows each price as dollars from cents', async () => {
    server.rewards = [
      reward({ id: 1, title: 'Movie night', priceCents: 1250 }),
      reward({ id: 2, title: 'Sticker', priceCents: 5 }),
      reward({ id: 3, title: 'Big prize', priceCents: 1_000_000 }),
    ];
    await show();
    expect(screen.getByText('$12.50')).toBeTruthy();
    expect(screen.getByText('$0.05')).toBeTruthy();
    expect(screen.getByText('$10000.00')).toBeTruthy();
  });

  it('describes how often a reward can be bought', async () => {
    server.rewards = [
      reward({ id: 1, title: 'Daily', dailyLimit: 1 }),
      reward({ id: 2, title: 'Triple', dailyLimit: 3 }),
      reward({ id: 3, title: 'Once ever', dailyLimit: 3, oneTime: true }),
    ];
    await show();
    expect(screen.getByText('Once a day')).toBeTruthy();
    expect(screen.getByText('Up to 3 a day')).toBeTruthy();
    // A one-time reward ignores the daily limit.
    expect(screen.getByText('One-time purchase')).toBeTruthy();
    expect(screen.getAllByText('One-time')).toHaveLength(1);
    expect(screen.getAllByText('Once a day')).toHaveLength(1);
  });

  it('lists the kids who can buy it, or says no kids yet', async () => {
    server.rewards = [
      reward({
        id: 1,
        title: 'Both',
        kids: [
          { id: 4, name: 'Maya' },
          { id: 5, name: 'Leo' },
        ],
      }),
      reward({ id: 2, title: 'One', kids: [{ id: 4, name: 'Maya' }] }),
      reward({ id: 3, title: 'Nobody', kids: [] }),
    ];
    await show();
    expect(screen.getByText('Maya and Leo')).toBeTruthy();
    expect(screen.getByText('Maya')).toBeTruthy();
    expect(screen.getByText('No kids yet')).toBeTruthy();
  });

  it('shows who bought or is waiting on a one-time reward, and copes with no such list', async () => {
    server.rewards = [
      reward({
        id: 1,
        title: 'Once',
        oneTime: true,
        purchasedBy: [
          { kidId: 4, name: 'Maya', status: 'approved' },
          { kidId: 5, name: 'Leo', status: 'pending' },
        ],
      }),
      reward({ id: 2, title: 'Plain' }),
    ];
    await show();
    expect(screen.getByText('Purchased by Maya')).toBeTruthy();
    expect(screen.getByText('Pending: Leo')).toBeTruthy();
    // A waiting request is blue and a finished purchase is green, so a parent can tell at a glance.
    expect(screen.getByText('Purchased by Maya').closest('.cds--tag')!.className).toContain(
      'green',
    );
    expect(screen.getByText('Pending: Leo').closest('.cds--tag')!.className).toContain('blue');
    expect(screen.getByText('Plain')).toBeTruthy();
  });

  it('still shows a reward that has a photo, with its price and an Edit button', async () => {
    server.rewards = [reward({ id: 9, title: 'Photo prize', imageVersion: 123, priceCents: 300 })];
    await show();
    expect(screen.getByText('Photo prize')).toBeTruthy();
    expect(screen.getByText('$3.00')).toBeTruthy();
    expect(screen.getByLabelText('Edit Photo prize')).toBeTruthy();
  });
});

describe('Rewards search', () => {
  beforeEach(() => {
    server.rewards = [
      reward({ id: 1, title: 'Movie night' }),
      reward({ id: 2, title: 'Ice cream' }),
      reward({ id: 3, title: 'MOVIE popcorn' }),
    ];
  });

  it('keeps only the rewards whose title contains the text, ignoring case and outer spaces', async () => {
    const u = user();
    await show();
    await u.type(screen.getByRole('searchbox'), '  movie ');
    expect(screen.getByText('Movie night')).toBeTruthy();
    expect(screen.getByText('MOVIE popcorn')).toBeTruthy();
    expect(screen.queryByText('Ice cream')).toBeNull();
  });

  it('says nothing matches, not that there are none, then brings the list back when cleared', async () => {
    const u = user();
    await show();
    await u.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('No rewards match that search.')).toBeTruthy();
    expect(screen.queryByText('No rewards yet. Add the first one.')).toBeNull();
    await u.click(screen.getByRole('button', { name: /clear search/i }));
    expect(screen.queryByText('No rewards match that search.')).toBeNull();
    expect(screen.getByText('Ice cream')).toBeTruthy();
  });
});

describe('Rewards shop switches', () => {
  beforeEach(() => {
    server.shops = [
      { kidId: 4, name: 'Maya', enabled: true },
      { kidId: 5, name: 'Leo', enabled: false },
      { kidId: 8, name: 'Ava', enabled: true },
    ];
  });

  it("has one switch per kid, showing whether that kid's shop is open", async () => {
    await show();
    expect(shopSwitch("Maya's shop").getAttribute('aria-checked')).toBe('true');
    expect(shopSwitch("Leo's shop").getAttribute('aria-checked')).toBe('false');
  });

  it("closes one kid's shop with that kid's id, and leaves the other alone", async () => {
    const u = user();
    await show();
    await u.click(shopSwitch("Maya's shop"));
    await waitFor(() =>
      expect(shopSwitch("Maya's shop").getAttribute('aria-checked')).toBe('false'),
    );
    expect(puts()).toHaveLength(1);
    expect(puts()[0]!.slice(1)).toEqual(['/api/admin/kids/4/shop', { enabled: false }]);
    expect(shopSwitch("Leo's shop").getAttribute('aria-checked')).toBe('false');
    expect(shopSwitch("Ava's shop").getAttribute('aria-checked')).toBe('true');
  });

  it('opens a closed shop by sending enabled true', async () => {
    const u = user();
    await show();
    await u.click(shopSwitch("Leo's shop"));
    await waitFor(() => expect(shopSwitch("Leo's shop").getAttribute('aria-checked')).toBe('true'));
    expect(puts()[0]!.slice(1)).toEqual(['/api/admin/kids/5/shop', { enabled: true }]);
    expect(shopSwitch("Maya's shop").getAttribute('aria-checked')).toBe('true');
  });

  it('does not move the switch until the server has agreed', async () => {
    const u = user();
    let finish: () => void = () => {};
    server.put = () => new Promise((resolve) => (finish = () => resolve({})));
    await show();
    await u.click(shopSwitch("Maya's shop"));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(shopSwitch("Maya's shop").getAttribute('aria-checked')).toBe('true');
    finish();
    await waitFor(() =>
      expect(shopSwitch("Maya's shop").getAttribute('aria-checked')).toBe('false'),
    );
  });

  it("says which kid's shop could not change, and leaves the switch where it was", async () => {
    const u = user();
    server.put = async () => {
      throw new Error('boom');
    };
    await show();
    await u.click(shopSwitch("Maya's shop"));
    expect(await screen.findByText("Could not change Maya's shop. Try again.")).toBeTruthy();
    expect(shopSwitch("Maya's shop").getAttribute('aria-checked')).toBe('true');
  });

  it('clears the shop error when the next change works', async () => {
    const u = user();
    server.put = async () => {
      throw new Error('boom');
    };
    await show();
    await u.click(shopSwitch("Maya's shop"));
    await screen.findByText("Could not change Maya's shop. Try again.");
    server.put = async () => ({});
    await u.click(shopSwitch("Leo's shop"));
    await waitFor(() =>
      expect(screen.queryByText("Could not change Maya's shop. Try again.")).toBeNull(),
    );
    expect(shopSwitch("Leo's shop").getAttribute('aria-checked')).toBe('true');
  });

  it('has no switches when there are no shops', async () => {
    server.shops = [];
    await show();
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
  });
});

describe('Rewards side panel', () => {
  it('opens empty for a new reward, offering only the active kids', async () => {
    const u = user();
    await show();
    expect(panel()).toBeNull();
    await u.click(pageButton('Add reward'));
    expect(within(panel()!).getByText('Panel for a new reward')).toBeTruthy();
    // Not the parent, and not the kid who was turned off.
    expect(within(panel()!).getByText('Kids offered: Maya, Leo')).toBeTruthy();
  });

  it('opens on the reward whose Edit was pressed', async () => {
    const u = user();
    server.rewards = [
      reward({ id: 1, title: 'Movie night' }),
      reward({ id: 2, title: 'Ice cream' }),
    ];
    await show();
    await u.click(screen.getByLabelText('Edit Ice cream'));
    expect(within(panel()!).getByText('Panel for Ice cream')).toBeTruthy();
  });

  it('starts fresh for a different reward instead of keeping the last one', async () => {
    const u = user();
    server.rewards = [
      reward({ id: 1, title: 'Movie night' }),
      reward({ id: 2, title: 'Ice cream' }),
    ];
    await show();
    await u.click(screen.getByLabelText('Edit Movie night'));
    expect(within(panel()!).getByText('Panel for Movie night')).toBeTruthy();
    await u.click(screen.getByLabelText('Edit Ice cream'));
    expect(within(panel()!).getByText('Panel for Ice cream')).toBeTruthy();
    await u.click(pageButton('Add reward'));
    expect(within(panel()!).getByText('Panel for a new reward')).toBeTruthy();
  });

  it('passes demo mode on, so photo uploads can be turned off', async () => {
    const u = user();
    await show({ isDemo: true });
    await u.click(pageButton('Add reward'));
    expect(panel()!.getAttribute('data-demo')).toBe('true');
  });

  it('is not in demo mode by default', async () => {
    const u = user();
    await show();
    await u.click(pageButton('Add reward'));
    expect(panel()!.getAttribute('data-demo')).toBe('false');
  });

  it('closes without sending or reading anything', async () => {
    const u = user();
    await show();
    await u.click(pageButton('Add reward'));
    const readsBefore = reads().length;
    await u.click(screen.getByRole('button', { name: 'Panel close' }));
    expect(panel()).toBeNull();
    expect(reads()).toHaveLength(readsBefore);
    expect(posts()).toHaveLength(0);
  });

  it('closes after a save and reads the list again, so the change shows', async () => {
    const u = user();
    await show();
    await u.click(pageButton('Add reward'));
    server.rewards = [
      reward({ id: 1, title: 'Movie night' }),
      reward({ id: 7, title: 'Brand new' }),
    ];
    await u.click(screen.getByRole('button', { name: 'Panel saved' }));
    expect(panel()).toBeNull();
    expect(await screen.findByText('Brand new')).toBeTruthy();
  });
});

describe('Rewards archiving', () => {
  async function askToArchive(title = 'Movie night') {
    const u = user();
    await show();
    await u.click(screen.getByLabelText(`Edit ${title}`));
    await u.click(screen.getByRole('button', { name: 'Panel archive' }));
    return u;
  }

  it('closes the panel first, then asks, naming the reward, and sends nothing yet', async () => {
    await askToArchive();
    expect(panel()).toBeNull();
    const dialog = within(openDialog()!);
    expect(dialog.getByText('Archive this reward?')).toBeTruthy();
    expect(dialog.getByText(/Movie night will disappear from the shop/)).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it('sends nothing and keeps the reward when the parent cancels', async () => {
    const u = await askToArchive();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Cancel' }));
    expect(openDialog()).toBeNull();
    expect(posts()).toHaveLength(0);
    expect(screen.getByText('Movie night')).toBeTruthy();
  });

  it('archives the reward by id, closes the question and reads the list again', async () => {
    const u = await askToArchive();
    server.rewards = [];
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(screen.getByText('No rewards yet. Add the first one.')).toBeTruthy(),
    );
    expect(posts()).toHaveLength(1);
    expect(posts()[0]![1]).toBe('/api/admin/rewards/1/archive');
    expect(openDialog()).toBeNull();
  });

  it('archives the one that was chosen when there are several', async () => {
    server.rewards = [
      reward({ id: 1, title: 'Movie night' }),
      reward({ id: 2, title: 'Ice cream' }),
    ];
    const u = await askToArchive('Ice cream');
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1]).toBe('/api/admin/rewards/2/archive');
  });

  it('says it could not archive, closes the question and keeps the reward when it fails', async () => {
    server.post = async () => {
      throw new Error('boom');
    };
    const u = await askToArchive();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('Could not archive that reward.')).toBeTruthy();
    expect(openDialog()).toBeNull();
    expect(screen.getByText('Movie night')).toBeTruthy();
    // Only the first read of each list: no reload after a failure.
    expect(reads()).toHaveLength(2);
  });

  it('clears the archive error when the next try works', async () => {
    server.post = async () => {
      throw new Error('boom');
    };
    const u = await askToArchive();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    await screen.findByText('Could not archive that reward.');
    server.post = async () => ({});
    await u.click(screen.getByLabelText('Edit Movie night'));
    await u.click(screen.getByRole('button', { name: 'Panel archive' }));
    await u.click(within(openDialog()!).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(screen.queryByText('Could not archive that reward.')).toBeNull());
    expect(posts()).toHaveLength(2);
  });
});
