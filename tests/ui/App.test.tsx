// Tests for App.tsx, the shell (ADR 0025, 0037, 0039): boot and sign-in, what each role is given,
// the kid preview, Insights and the assistant, the offline notice, the Back button, sign-out and
// the demo switch. Only the network is faked. The pages behind the shell are stand-ins that show
// the props they were given, because they have tests of their own.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, getCurrentUserId, setCurrentUser, type Me } from '../../src/web/api';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  getHouseholdProfiles: vi.fn(),
  fetch: vi.fn(),
  servedFromCache: false,
  cacheListeners: new Set<() => void>(),
  clearReads: vi.fn(),
  clearRefusals: vi.fn(),
  syncQueue: vi.fn(),
  cleanupPush: vi.fn(),
  stopPush: vi.fn(),
  startPush: vi.fn(),
  setTimeZone: vi.fn(),
  refreshed: vi.fn(),
  choresBroken: { value: false },
}));

vi.mock('../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/web/api')>()),
  api: mocks.api,
  getHouseholdProfiles: mocks.getHouseholdProfiles,
  isServedFromCache: () => mocks.servedFromCache,
  onServedFromCacheChange: (listener: () => void) => {
    mocks.cacheListeners.add(listener);
    return () => mocks.cacheListeners.delete(listener);
  },
}));
vi.mock('../../src/web/lib/format', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/web/lib/format')>()),
  setHouseholdTimeZone: mocks.setTimeZone,
}));
vi.mock('../../src/web/offline/offlineStore', () => ({ clearReads: mocks.clearReads }));
vi.mock('../../src/web/offline/offlineSync', () => ({
  clearRefusals: mocks.clearRefusals,
  syncQueue: mocks.syncQueue,
}));
vi.mock('../../src/web/lib/push', () => ({
  startPushSession: mocks.startPush,
  cleanupPushOnSignOut: mocks.cleanupPush,
}));
vi.mock('../../src/web/components/UpdatePrompt', () => ({ UpdatePrompt: () => null }));

vi.mock('../../src/web/views/SignIn', () => ({
  SignIn: (p: { onSignedIn: (me: Me) => void; onBeforeDemoSignIn?: () => Promise<void> }) => (
    <div>
      <p>screen: sign-in</p>
      <button onClick={() => p.onSignedIn(globalThis.__nextMe as Me)}>finish sign-in</button>
      <button onClick={() => void p.onBeforeDemoSignIn?.()}>prepare demo sign-in</button>
    </div>
  ),
}));
vi.mock('../../src/web/views/home/ParentHome', async () => {
  const { useAppRefresh } = await import('../../src/web/hooks/useStaleRefresh');
  return {
    ParentHome: (p: { onViewHistory: (kidId: number) => void }) => {
      useAppRefresh(mocks.refreshed);
      return (
        <div>
          <p>screen: parent-home</p>
          <button onClick={() => p.onViewHistory(3)}>history of kid 3</button>
        </div>
      );
    },
    KidHome: () => null,
  };
});
vi.mock('../../src/web/views/home/KidScreens', async () => {
  const { useAppRefresh } = await import('../../src/web/hooks/useStaleRefresh');
  return {
    KidScreens: (p: {
      me: Me;
      preview?: { id: number; displayName: string };
      view: string;
      onView: (v: string) => void;
      onExit?: () => void;
      theme?: string;
      onAskAssistant?: (prompt: string) => void;
      onOpenAchievements?: () => void;
    }) => {
      useAppRefresh(mocks.refreshed);
      return (
        <div>
          <p>{`screen: kid-screens me=${p.me.id} preview=${p.preview?.id ?? 'none'} view=${p.view} theme=${p.theme}`}</p>
          <button onClick={() => p.onView('rewards')}>open rewards tab</button>
          <button onClick={() => p.onExit?.()}>exit preview</button>
          <button onClick={() => p.onAskAssistant?.('explain the vault')}>ask about vault</button>
          <button onClick={() => p.onOpenAchievements?.()}>open achievements</button>
        </div>
      );
    },
  };
});
vi.mock('../../src/web/views/home/ParentHistory', () => ({
  ParentHistory: (p: { initialKidId?: number }) => (
    <p>{`screen: history kid=${p.initialKidId ?? 'all'}`}</p>
  ),
}));
vi.mock('../../src/web/views/chores/Chores', () => ({
  Chores: () => {
    if (mocks.choresBroken.value) throw new Error('chunk failed to load');
    return <p>screen: chores</p>;
  },
}));
vi.mock('../../src/web/views/rewards/Rewards', () => ({
  Rewards: (p: { isDemo?: boolean }) => <p>{`screen: rewards demo=${p.isDemo}`}</p>,
}));
vi.mock('../../src/web/views/achievements/ChallengesAndBadges', () => ({
  ChallengesAndBadges: () => <p>screen: challenges</p>,
}));
vi.mock('../../src/web/views/people/People', () => ({
  People: (p: { meId: number; isDemo?: boolean; onPeopleChanged?: () => void }) => (
    <div>
      <p>{`screen: people me=${p.meId} demo=${p.isDemo}`}</p>
      <button type="button" onClick={() => p.onPeopleChanged?.()}>
        people changed
      </button>
    </div>
  ),
}));
vi.mock('../../src/web/views/settings/AppSettings', () => ({
  AppSettings: (p: { status: string }) => <p>{`screen: app-settings status=${p.status}`}</p>,
}));
vi.mock('../../src/web/views/settings/MySettings', () => ({
  MySettings: (p: { me: Me; onAvatar: (version: number) => void }) => (
    <div>
      <p>{`screen: my-settings me=${p.me.id}`}</p>
      <button onClick={() => p.onAvatar(5)}>set picture</button>
    </div>
  ),
}));
vi.mock('../../src/web/views/insights/ParentInsights', () => ({
  ParentInsights: (p: { theme: string; offline: boolean }) => (
    <p>{`screen: parent-insights theme=${p.theme} offline=${p.offline}`}</p>
  ),
}));
vi.mock('../../src/web/views/insights/KidInsights', () => ({
  KidInsights: (p: {
    preview?: { id: number };
    initialTab: number;
    onBack: () => void;
    onExitPreview?: () => void;
  }) => (
    <div>
      <p>{`screen: kid-insights preview=${p.preview?.id ?? 'none'} tab=${p.initialTab}`}</p>
      <button onClick={p.onBack}>insights back</button>
      <button onClick={() => p.onExitPreview?.()}>insights exit preview</button>
    </div>
  ),
}));
vi.mock('../../src/web/views/AssistantModal', () => ({
  AssistantModal: (p: {
    me: Me;
    offline: boolean;
    initialPrompt?: string;
    onClose: () => void;
  }) => (
    <div>
      <p>{`screen: assistant me=${p.me.id} prompt=${p.initialPrompt ?? 'none'}`}</p>
      <button onClick={p.onClose}>close assistant</button>
    </div>
  ),
}));
vi.mock('../../src/web/views/achievements/KidProfile', () => ({
  KidProfile: (p: { initialKidId: number | null; onBack: () => void }) => (
    <div>
      <p>{`screen: kid-profile kid=${p.initialKidId ?? 'none'}`}</p>
      <button onClick={p.onBack}>profile back</button>
    </div>
  ),
}));

import { App } from '../../src/web/App';

declare global {
  // The person the stand-in sign-in screen hands to the shell.
  var __nextMe: Me | undefined;
}

const parent: Me = {
  id: 1,
  role: 'parent',
  displayName: 'Alex',
  avatarVersion: null,
  timeZone: 'America/Chicago',
};
const kid: Me = { id: 2, role: 'kid', displayName: 'Maya', avatarVersion: null };
const people = [
  {
    id: 1,
    role: 'parent',
    displayName: 'Alex',
    email: 'a@x.test',
    active: true,
    avatarVersion: null,
  },
  { id: 2, role: 'kid', displayName: 'Maya', email: 'm@x.test', active: true, avatarVersion: null },
  { id: 3, role: 'kid', displayName: 'Leo', email: 'l@x.test', active: true, avatarVersion: null },
  { id: 4, role: 'kid', displayName: 'Old', email: 'o@x.test', active: false, avatarVersion: null },
];

const PARENT_PAGES = [
  'Home',
  'History & ledger',
  'Manage chores',
  'Manage rewards',
  'Challenges & badges',
  'Manage people',
  'App settings',
];

// What the Worker answers, by "METHOD /path". A test overrides what it needs.
let routes: Record<string, (body?: unknown) => unknown>;

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

const text = (t: string) => screen.queryByText(t);
const screenText = (re: RegExp) => screen.queryByText(re);

async function boot(me: Me = parent) {
  routes['GET /api/me'] = () => me;
  const view = render(<App />);
  await screen.findByText(me.role === 'parent' ? 'screen: parent-home' : /^screen: kid-screens/);
  return view;
}

const sideNav = () => screen.queryByLabelText('Main menu');
const menuTrigger = () => screen.getByLabelText('Profile menu');

async function chooseFromProfileMenu(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(menuTrigger());
  await user.click(screen.getByText(label).closest('button') as HTMLElement);
}

async function goTo(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(within(sideNav() as HTMLElement).getByText(label));
}

function calls(method: string, path: string) {
  return mocks.api.mock.calls.filter((c) => c[0] === method && c[1] === path);
}

beforeEach(() => {
  routes = {
    'GET /api/admin/people': () => ({ people }),
    'POST /api/me/logout': () => ({ ok: true }),
  };
  mocks.api.mockReset();
  mocks.api.mockImplementation(async (method: string, path: string, body?: unknown) => {
    const handler = routes[`${method} ${path}`];
    if (!handler) throw new Error(`unexpected request ${method} ${path}`);
    return handler(body);
  });
  mocks.getHouseholdProfiles.mockReset();
  mocks.getHouseholdProfiles.mockResolvedValue({
    profiles: [
      {
        id: 2,
        displayName: 'Maya',
        avatarVersion: null,
        featuredTitle: null,
        totalEarnedBadges: 1,
      },
      { id: 3, displayName: 'Leo', avatarVersion: null, featuredTitle: null, totalEarnedBadges: 0 },
    ],
  });
  mocks.fetch.mockReset();
  mocks.fetch.mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.servedFromCache = false;
  mocks.cacheListeners.clear();
  for (const m of [
    mocks.clearReads,
    mocks.clearRefusals,
    mocks.syncQueue,
    mocks.cleanupPush,
    mocks.stopPush,
    mocks.setTimeZone,
    mocks.refreshed,
  ]) {
    m.mockReset();
  }
  mocks.clearReads.mockResolvedValue(undefined);
  mocks.syncQueue.mockResolvedValue(undefined);
  mocks.cleanupPush.mockResolvedValue(undefined);
  mocks.startPush.mockReset();
  mocks.startPush.mockReturnValue(mocks.stopPush);
  mocks.choresBroken.value = false;
  globalThis.__nextMe = undefined;
  localStorage.clear();
  setOnline(true);
  setCurrentUser(null);
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = '#000000';
  document.head.appendChild(meta);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());
  document.body.querySelectorAll('.test-busy').forEach((n) => n.remove());
  delete (navigator as { onLine?: boolean }).onLine;
  delete (document as { visibilityState?: string }).visibilityState;
  delete (window as unknown as { Capacitor?: unknown }).Capacitor;
  setCurrentUser(null);
});

describe('App: boot', () => {
  it('shows loading, then the parent shell, and files saved answers under that person', async () => {
    let answer: (m: Me) => void = () => {};
    routes['GET /api/me'] = () => new Promise<Me>((r) => (answer = r));
    render(<App />);
    expect(screen.getByText('Loading')).toBeTruthy();
    expect(text('screen: sign-in')).toBeNull();
    await act(async () => answer(parent));
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
    expect(getCurrentUserId()).toBe(1);
    expect(mocks.setTimeZone).toHaveBeenCalledWith('America/Chicago');
    expect(text('Loading')).toBeNull();
  });

  it('does not touch the household time zone when the server sends none', async () => {
    await boot(kid);
    expect(mocks.setTimeZone).not.toHaveBeenCalled();
  });

  it('shows sign-in after a 401, and wipes this device before it does', async () => {
    let finishWipe: () => void = () => {};
    mocks.clearReads.mockReturnValue(new Promise<void>((r) => (finishWipe = r)));
    const caches = { delete: vi.fn().mockResolvedValue(true) };
    vi.stubGlobal('caches', caches);
    routes['GET /api/me'] = () => {
      throw new ApiError(401, 'unauthorized');
    };
    render(<App />);
    await waitFor(() => expect(mocks.clearReads).toHaveBeenCalledTimes(1));
    // Nothing is shown while the old person's data is still being wiped.
    expect(text('screen: sign-in')).toBeNull();
    await act(async () => finishWipe());
    expect(await screen.findByText('screen: sign-in')).toBeTruthy();
    expect(mocks.clearRefusals).toHaveBeenCalledTimes(1);
    expect(mocks.cleanupPush).toHaveBeenCalledTimes(1);
    expect(getCurrentUserId()).toBeNull();
    expect(caches.delete.mock.calls.map((c) => c[0]).sort()).toEqual(['avatars', 'reward-images']);
  });

  it('shows sign-in without wiping when the server cannot be reached', async () => {
    routes['GET /api/me'] = () => {
      throw new TypeError('Failed to fetch');
    };
    render(<App />);
    expect(await screen.findByText('screen: sign-in')).toBeTruthy();
    expect(mocks.clearReads).not.toHaveBeenCalled();
    expect(mocks.clearRefusals).not.toHaveBeenCalled();
  });

  it('shows the shell after sign-in, for the person the sign-in screen reports', async () => {
    const user = userEvent.setup();
    routes['GET /api/me'] = () => {
      throw new ApiError(401, 'unauthorized');
    };
    render(<App />);
    await screen.findByText('screen: sign-in');
    globalThis.__nextMe = kid;
    await user.click(screen.getByRole('button', { name: 'finish sign-in' }));
    expect(await screen.findByText(/^screen: kid-screens me=2/)).toBeTruthy();
    expect(getCurrentUserId()).toBe(2);
    expect(text('screen: sign-in')).toBeNull();
  });

  it('wipes local data before a demo sign-in', async () => {
    const user = userEvent.setup();
    routes['GET /api/me'] = () => {
      throw new ApiError(401, 'unauthorized');
    };
    render(<App />);
    await screen.findByText('screen: sign-in');
    mocks.clearReads.mockClear();
    await user.click(screen.getByRole('button', { name: 'prepare demo sign-in' }));
    await waitFor(() => expect(mocks.clearReads).toHaveBeenCalledTimes(1));
  });

  it('passes the health check result to App settings: online, offline, and unreachable', async () => {
    const user = userEvent.setup();
    for (const [answer, expected] of [
      [{ ok: true }, 'online'],
      [{ ok: false }, 'offline'],
      [new TypeError('down'), 'offline'],
    ] as const) {
      mocks.fetch.mockReset();
      if (answer instanceof Error) mocks.fetch.mockRejectedValue(answer);
      else mocks.fetch.mockResolvedValue(answer);
      const { unmount } = await boot(parent);
      await goTo(user, 'App settings');
      await waitFor(() =>
        expect(screen.getByText(`screen: app-settings status=${expected}`)).toBeTruthy(),
      );
      expect(mocks.fetch).toHaveBeenCalledWith('/api/health');
      unmount();
    }
  });

  it('syncs the offline queue once someone is signed in', async () => {
    await boot(kid);
    await waitFor(() => expect(mocks.syncQueue).toHaveBeenCalledTimes(1));
  });
});

describe('App: roles', () => {
  it('gives a parent the menu button and the seven management pages, and no others', async () => {
    await boot(parent);
    const nav = within(sideNav() as HTMLElement);
    expect(nav.getAllByRole('link').map((l) => l.textContent)).toEqual(PARENT_PAGES);
    expect(screen.getByLabelText('Open menu')).toBeTruthy();
    expect(nav.getByText('Home').closest('a')?.getAttribute('aria-current')).toBe('page');
  });

  it('gives a kid no side navigation, no menu button and no parent page', async () => {
    await boot(kid);
    expect(sideNav()).toBeNull();
    expect(screen.queryByLabelText('Open menu')).toBeNull();
    for (const label of PARENT_PAGES.slice(1)) expect(text(label)).toBeNull();
    expect(
      screenText(/^screen: (parent-home|history|chores|rewards|people|app-settings)/),
    ).toBeNull();
  });

  it('never asks a kid for the household list, and never offers "View as"', async () => {
    const user = userEvent.setup();
    await boot(kid);
    await user.click(menuTrigger());
    expect(calls('GET', '/api/admin/people')).toHaveLength(0);
    expect(screen.queryByText(/^View as /)).toBeNull();
  });

  it('opens each parent page, marks it as the current one, and passes the right props', async () => {
    const user = userEvent.setup();
    await boot(parent);
    const expectations: [string, string][] = [
      ['History & ledger', 'screen: history kid=all'],
      ['Manage chores', 'screen: chores'],
      ['Manage rewards', 'screen: rewards demo=false'],
      ['Challenges & badges', 'screen: challenges'],
      ['Manage people', 'screen: people me=1 demo=false'],
      ['App settings', 'screen: app-settings status=online'],
      ['Home', 'screen: parent-home'],
    ];
    for (const [label, shown] of expectations) {
      await goTo(user, label);
      expect(await screen.findByText(shown)).toBeTruthy();
      const link = within(sideNav() as HTMLElement)
        .getByText(label)
        .closest('a');
      expect(link?.getAttribute('aria-current')).toBe('page');
    }
  });

  it('tells Rewards and People when it is the demo', async () => {
    const user = userEvent.setup();
    await boot({ ...parent, isDemo: true });
    await goTo(user, 'Manage rewards');
    expect(await screen.findByText('screen: rewards demo=true')).toBeTruthy();
    await goTo(user, 'Manage people');
    expect(await screen.findByText('screen: people me=1 demo=true')).toBeTruthy();
  });

  it('opens History filtered to one kid from Home, and to everyone from the side navigation', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(screen.getByRole('button', { name: 'history of kid 3' }));
    expect(await screen.findByText('screen: history kid=3')).toBeTruthy();
    await goTo(user, 'Home');
    await goTo(user, 'History & ledger');
    expect(await screen.findByText('screen: history kid=all')).toBeTruthy();
  });

  it('does not refetch the kids on page changes, and refreshes them when Manage people saves a change', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await waitFor(() => expect(calls('GET', '/api/admin/people')).toHaveLength(1));
    await goTo(user, 'Manage chores');
    await screen.findByText('screen: chores');
    await goTo(user, 'Manage people');
    await screen.findByText(/^screen: people/);
    expect(calls('GET', '/api/admin/people')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'people changed' }));
    await waitFor(() => expect(calls('GET', '/api/admin/people')).toHaveLength(2));
  });

  it('returns to Home when the app name is chosen', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await goTo(user, 'Manage chores');
    await screen.findByText('screen: chores');
    await user.click(screen.getByText('Family Chores'));
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
  });

  it('shows the kid their own screens, on their first screen, with the light theme forwarded', async () => {
    localStorage.setItem('family-chores-theme', 'light');
    await boot(kid);
    expect(
      screen.getByText('screen: kid-screens me=2 preview=none view=home theme=g10'),
    ).toBeTruthy();
  });

  it('keeps the kid\u2019s open screen when they go to My settings and Back', async () => {
    const user = userEvent.setup();
    await boot(kid);
    await user.click(screen.getByRole('button', { name: 'open rewards tab' }));
    await chooseFromProfileMenu(user, 'My settings');
    expect(await screen.findByText('screen: my-settings me=2')).toBeTruthy();
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(
      await screen.findByText('screen: kid-screens me=2 preview=none view=rewards theme=g100'),
    ).toBeTruthy();
  });

  it('shows a new picture in the profile menu once My settings reports it', async () => {
    const user = userEvent.setup();
    await boot(kid);
    expect(document.querySelector('img.avatar-image')).toBeNull();
    await chooseFromProfileMenu(user, 'My settings');
    await user.click(await screen.findByRole('button', { name: 'set picture' }));
    const images = Array.from(document.querySelectorAll('img.avatar-image'));
    expect(images.length).toBeGreaterThan(0);
    for (const img of images) expect(img.getAttribute('src')).toBe('/api/me/avatar?u=2&v=5');
  });
});

describe('App: kid preview', () => {
  it('lists only active kids, and previews the chosen one on their first screen', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(menuTrigger());
    await waitFor(() => expect(screen.getByText('View as Maya')).toBeTruthy());
    expect(screen.getByText('View as Leo')).toBeTruthy();
    expect(text('View as Old')).toBeNull();
    await user.click(screen.getByText('View as Leo').closest('button') as HTMLElement);
    expect(
      await screen.findByText('screen: kid-screens me=1 preview=3 view=home theme=g100'),
    ).toBeTruthy();
    // It is still the parent's session: the side navigation stays and nothing is signed in as the kid.
    expect(sideNav()).toBeTruthy();
    expect(getCurrentUserId()).toBe(1);
  });

  it('opens the preview on the first screen even after the parent left another one open', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(menuTrigger());
    await user.click((await screen.findByText('View as Maya')).closest('button') as HTMLElement);
    await user.click(await screen.findByRole('button', { name: 'open rewards tab' }));
    expect(screen.getByText(/view=rewards/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'exit preview' }));
    await screen.findByText('screen: parent-home');
    await user.click(menuTrigger());
    await user.click(screen.getByText('View as Maya').closest('button') as HTMLElement);
    expect(await screen.findByText(/preview=2 view=home/)).toBeTruthy();
  });

  it('leaves the preview for any page chosen in the side navigation, and Exit goes to Home', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(menuTrigger());
    await user.click((await screen.findByText('View as Maya')).closest('button') as HTMLElement);
    await screen.findByText(/preview=2/);
    await goTo(user, 'Manage chores');
    expect(await screen.findByText('screen: chores')).toBeTruthy();
    expect(screenText(/preview=2/)).toBeNull();

    await user.click(menuTrigger());
    await user.click(screen.getByText('View as Maya').closest('button') as HTMLElement);
    await user.click(await screen.findByRole('button', { name: 'exit preview' }));
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
    expect(screenText(/preview=2/)).toBeNull();
  });

  it('does not highlight a side navigation page while previewing', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(menuTrigger());
    await user.click((await screen.findByText('View as Maya')).closest('button') as HTMLElement);
    await screen.findByText(/preview=2/);
    const current = within(sideNav() as HTMLElement)
      .getAllByRole('link')
      .filter((l) => l.getAttribute('aria-current') === 'page');
    expect(current).toEqual([]);
  });
});

describe('App: Insights', () => {
  it('opens the parent Insights with the theme and offline state, and closes on a second tap', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(screen.getByLabelText('Insights'));
    expect(
      await screen.findByText('screen: parent-insights theme=g100 offline=false'),
    ).toBeTruthy();
    expect(text('screen: parent-home')).toBeNull();
    await user.click(screen.getByLabelText('Insights'));
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
  });

  it('closes Insights when a side navigation page is chosen, and unmarks every page meanwhile', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(screen.getByLabelText('Insights'));
    await screen.findByText(/^screen: parent-insights/);
    const current = within(sideNav() as HTMLElement)
      .getAllByRole('link')
      .filter((l) => l.getAttribute('aria-current') === 'page');
    expect(current).toEqual([]);
    await goTo(user, 'Manage chores');
    expect(await screen.findByText('screen: chores')).toBeTruthy();
    expect(screenText(/parent-insights/)).toBeNull();
  });

  it('gives a kid their own progress, on the Overview tab, and Back returns to their screens', async () => {
    const user = userEvent.setup();
    await boot(kid);
    await user.click(screen.getByLabelText('Insights'));
    expect(await screen.findByText('screen: kid-insights preview=none tab=0')).toBeTruthy();
    expect(screenText(/parent-insights/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'insights back' }));
    expect(await screen.findByText(/^screen: kid-screens me=2/)).toBeTruthy();
  });

  it('opens a kid on Achievements from the shortcut, and on Overview from the header', async () => {
    const user = userEvent.setup();
    await boot(kid);
    await user.click(screen.getByRole('button', { name: 'open achievements' }));
    expect(await screen.findByText('screen: kid-insights preview=none tab=2')).toBeTruthy();
    await user.click(screen.getByLabelText('Insights'));
    await screen.findByText(/^screen: kid-screens/);
    await user.click(screen.getByLabelText('Insights'));
    expect(await screen.findByText('screen: kid-insights preview=none tab=0')).toBeTruthy();
  });

  it('shows the kid\u2019s progress, not the parent Insights, while a parent previews that kid', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(menuTrigger());
    await user.click((await screen.findByText('View as Maya')).closest('button') as HTMLElement);
    await screen.findByText(/preview=2/);
    await user.click(screen.getByLabelText('Insights'));
    expect(await screen.findByText('screen: kid-insights preview=2 tab=0')).toBeTruthy();
    expect(screenText(/parent-insights/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'insights exit preview' }));
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
  });

  it('offers a recovery screen, not a blank page, when a page cannot load', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await boot(parent);
    // The Chores stand-in is the one that can be made to fail.
    mocks.choresBroken.value = true;
    await goTo(user, 'Manage chores');
    expect(await screen.findByText('Could not open Manage chores.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Back to Home' }));
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
  });

  it('says the page needs a connection, with no Reload button, when it fails offline', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await boot(parent);
    mocks.choresBroken.value = true;
    setOnline(false);
    await goTo(user, 'Manage chores');
    expect(await screen.findByText('Manage chores needs a connection.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reload app' })).toBeNull();
  });
});

describe('App: assistant', () => {
  it('opens and closes from the header for the signed-in person, with no canned prompt', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(screen.getByLabelText('Ask assistant'));
    expect(await screen.findByText('screen: assistant me=1 prompt=none')).toBeTruthy();
    await user.click(screen.getByLabelText('Ask assistant'));
    await waitFor(() => expect(screenText(/^screen: assistant/)).toBeNull());
  });

  it('opens with the prompt a kid screen asks for, and forgets it on close', async () => {
    const user = userEvent.setup();
    await boot(kid);
    await user.click(screen.getByRole('button', { name: 'ask about vault' }));
    expect(await screen.findByText('screen: assistant me=2 prompt=explain the vault')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'close assistant' }));
    await waitFor(() => expect(screenText(/^screen: assistant/)).toBeNull());
    await user.click(screen.getByLabelText('Ask assistant'));
    expect(await screen.findByText('screen: assistant me=2 prompt=none')).toBeTruthy();
  });

  it('opens with no prompt from the header even if a canned one was open', async () => {
    const user = userEvent.setup();
    await boot(kid);
    await user.click(screen.getByRole('button', { name: 'ask about vault' }));
    await screen.findByText(/prompt=explain the vault/);
    await user.click(screen.getByLabelText('Ask assistant'));
    await waitFor(() => expect(screenText(/^screen: assistant/)).toBeNull());
    await user.click(screen.getByLabelText('Ask assistant'));
    expect(await screen.findByText(/prompt=none/)).toBeTruthy();
  });

  it('says it needs a connection, and does not load the assistant, while offline', async () => {
    const user = userEvent.setup();
    await boot(parent);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    await user.click(screen.getByLabelText('Ask assistant'));
    expect(await screen.findByText('Assistant needs a connection.')).toBeTruthy();
    expect(screenText(/^screen: assistant/)).toBeNull();
  });
});

describe('App: offline notice', () => {
  const notice = () => document.querySelector('.offline-notice');

  it('shows while the browser is offline and goes away, with a sync, when it is back', async () => {
    await boot(parent);
    await waitFor(() => expect(mocks.syncQueue).toHaveBeenCalledTimes(1));
    expect(notice()).toBeNull();
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(notice()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(notice()).toBeNull();
    expect(mocks.syncQueue).toHaveBeenCalledTimes(2);
  });

  it('starts out showing when the app opens without a connection', async () => {
    setOnline(false);
    await boot(kid);
    expect(notice()).not.toBeNull();
  });

  it('shows while answers come from the device, and reloads the screens when the connection returns', async () => {
    await boot(parent);
    act(() => {
      mocks.servedFromCache = true;
      mocks.cacheListeners.forEach((l) => l());
    });
    expect(notice()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(mocks.refreshed).toHaveBeenCalledTimes(1);
  });

  it('does not reload the screens on reconnect when nothing came from the device', async () => {
    await boot(parent);
    act(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    expect(mocks.refreshed).not.toHaveBeenCalled();
  });

  it('hides when the saved answers are replaced by live ones', async () => {
    mocks.servedFromCache = true;
    await boot(parent);
    expect(notice()).not.toBeNull();
    act(() => {
      mocks.servedFromCache = false;
      mocks.cacheListeners.forEach((l) => l());
    });
    expect(notice()).toBeNull();
  });

  it('passes the offline state to Insights', async () => {
    const user = userEvent.setup();
    await boot(parent);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    await user.click(screen.getByLabelText('Insights'));
    expect(await screen.findByText(/parent-insights theme=g100 offline=true/)).toBeTruthy();
  });
});

describe('App: coming back to a hidden tab', () => {
  async function bootWithClock(me: Me = parent) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));
    const view = await boot(me);
    await waitFor(() => expect(mocks.syncQueue).toHaveBeenCalledTimes(1));
    mocks.syncQueue.mockClear();
    return view;
  }

  function hideFor(ms: number) {
    act(() => setVisibility('hidden'));
    vi.setSystemTime(Date.now() + ms);
    act(() => setVisibility('visible'));
  }

  it('reloads the screens and sends the queue after a long absence', async () => {
    await bootWithClock();
    hideFor(61_000);
    expect(mocks.refreshed).toHaveBeenCalledTimes(1);
    expect(mocks.syncQueue).toHaveBeenCalledTimes(1);
  });

  it('leaves the screens alone after a short absence', async () => {
    await bootWithClock();
    hideFor(59_000);
    expect(mocks.refreshed).not.toHaveBeenCalled();
    expect(mocks.syncQueue).not.toHaveBeenCalled();
  });

  it('leaves the screens alone after a long absence while offline', async () => {
    await bootWithClock();
    setOnline(false);
    hideFor(10 * 60_000);
    expect(mocks.refreshed).not.toHaveBeenCalled();
  });

  it('leaves the screens alone after a long absence while a dialog is open, so nothing typed is lost', async () => {
    await bootWithClock();
    const dialog = document.createElement('div');
    dialog.className = 'cds--modal is-visible test-busy';
    document.body.appendChild(dialog);
    hideFor(10 * 60_000);
    expect(mocks.refreshed).not.toHaveBeenCalled();
    expect(mocks.syncQueue).not.toHaveBeenCalled();
  });

  it('does nothing when the tab becomes visible without having been hidden', async () => {
    await bootWithClock();
    act(() => setVisibility('visible'));
    expect(mocks.refreshed).not.toHaveBeenCalled();
  });
});

describe('App: push notifications', () => {
  it('starts one push session per signed-in person and stops it on sign-out', async () => {
    const user = userEvent.setup();
    await boot(parent);
    expect(mocks.startPush).toHaveBeenCalledTimes(1);
    expect(mocks.stopPush).not.toHaveBeenCalled();
    await chooseFromProfileMenu(user, 'Sign out');
    await screen.findByText('screen: sign-in');
    expect(mocks.stopPush).toHaveBeenCalledTimes(1);
    expect(mocks.startPush).toHaveBeenCalledTimes(1);
  });

  it('does not start a session while signed out', async () => {
    routes['GET /api/me'] = () => {
      throw new ApiError(401, 'unauthorized');
    };
    render(<App />);
    await screen.findByText('screen: sign-in');
    expect(mocks.startPush).not.toHaveBeenCalled();
  });

  it('reloads the screens when an alert arrives, unless someone is typing', async () => {
    await boot(parent);
    const { onReceived } = mocks.startPush.mock.calls[0]![0] as { onReceived: () => void };
    act(() => onReceived());
    expect(mocks.refreshed).toHaveBeenCalledTimes(1);

    const input = document.createElement('input');
    input.className = 'test-busy';
    document.body.appendChild(input);
    input.focus();
    act(() => onReceived());
    expect(mocks.refreshed).toHaveBeenCalledTimes(1);
  });

  it('takes a parent from anywhere to Home, closing every overlay, when an alert is tapped', async () => {
    const user = userEvent.setup();
    await boot(parent);
    const { onTapped } = mocks.startPush.mock.calls[0]![0] as { onTapped: () => void };
    await goTo(user, 'Manage chores');
    await user.click(screen.getByLabelText('Ask assistant'));
    await screen.findByText(/^screen: assistant/);
    await user.click(screen.getByLabelText('Insights'));
    await screen.findByText(/^screen: parent-insights/);
    act(() => onTapped());
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
    expect(screenText(/^screen: assistant/)).toBeNull();
    expect(screenText(/parent-insights/)).toBeNull();
  });

  it('reloads the Home that is already open when an alert is tapped', async () => {
    await boot(parent);
    const { onTapped } = mocks.startPush.mock.calls[0]![0] as { onTapped: () => void };
    act(() => onTapped());
    expect(mocks.refreshed).toHaveBeenCalledTimes(1);
  });

  it('takes a kid back to their first screen, out of a preview-free progress view, when tapped', async () => {
    const user = userEvent.setup();
    await boot(kid);
    const { onTapped } = mocks.startPush.mock.calls[0]![0] as { onTapped: () => void };
    await user.click(screen.getByRole('button', { name: 'open rewards tab' }));
    await user.click(screen.getByLabelText('Insights'));
    await screen.findByText(/^screen: kid-insights/);
    act(() => onTapped());
    expect(
      await screen.findByText(/^screen: kid-screens me=2 preview=none view=home/),
    ).toBeTruthy();
  });

  it('closes a parent\u2019s kid preview when an alert is tapped', async () => {
    const user = userEvent.setup();
    await boot(parent);
    const { onTapped } = mocks.startPush.mock.calls[0]![0] as { onTapped: () => void };
    await user.click(menuTrigger());
    await user.click((await screen.findByText('View as Maya')).closest('button') as HTMLElement);
    await screen.findByText(/preview=2/);
    act(() => onTapped());
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
  });
});

describe('App: Back button', () => {
  const pop = () =>
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

  it('adds one history entry when a person goes below Home, and none on Home', async () => {
    const user = userEvent.setup();
    const push = vi.spyOn(window.history, 'pushState');
    await boot(parent);
    expect(push).not.toHaveBeenCalled();
    await goTo(user, 'Manage chores');
    await goTo(user, 'Manage rewards');
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('adds a history entry when a kid leaves their first screen, so Back does not exit the app', async () => {
    const user = userEvent.setup();
    const push = vi.spyOn(window.history, 'pushState');
    await boot(kid);
    expect(push).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'open rewards tab' }));
    expect(push).toHaveBeenCalledTimes(1);
  });
  it('steps a parent from a page back to Home', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await goTo(user, 'Manage people');
    await screen.findByText(/^screen: people/);
    pop();
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
  });

  it('closes the assistant first, then Insights, then the preview, then the page', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await goTo(user, 'Manage chores');
    await user.click(screen.getByLabelText('Insights'));
    await user.click(screen.getByLabelText('Ask assistant'));
    await screen.findByText(/^screen: assistant/);

    pop();
    await waitFor(() => expect(screenText(/^screen: assistant/)).toBeNull());
    expect(screenText(/^screen: parent-insights/)).toBeTruthy();

    pop();
    expect(await screen.findByText('screen: chores')).toBeTruthy();
    expect(screenText(/parent-insights/)).toBeNull();

    pop();
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
  });

  it('steps out of a preview: first to its first screen, then out of the preview', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(menuTrigger());
    await user.click((await screen.findByText('View as Maya')).closest('button') as HTMLElement);
    await user.click(await screen.findByRole('button', { name: 'open rewards tab' }));
    expect(screen.getByText(/preview=2 view=rewards/)).toBeTruthy();
    pop();
    expect(await screen.findByText(/preview=2 view=home/)).toBeTruthy();
    pop();
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
  });

  it('steps a kid from another tab back to Home, and ignores Back on Home', async () => {
    const user = userEvent.setup();
    await boot(kid);
    await user.click(screen.getByRole('button', { name: 'open rewards tab' }));
    pop();
    expect(await screen.findByText(/view=home/)).toBeTruthy();
    pop();
    expect(screen.getByText(/^screen: kid-screens me=2 preview=none view=home/)).toBeTruthy();
  });

  it('closes a kid\u2019s progress view on Back', async () => {
    const user = userEvent.setup();
    await boot(kid);
    await user.click(screen.getByLabelText('Insights'));
    await screen.findByText(/^screen: kid-insights/);
    pop();
    expect(await screen.findByText(/^screen: kid-screens/)).toBeTruthy();
  });
});

describe('App: sign out', () => {
  it('ends the session on the server, wipes this device, and shows sign-in', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await chooseFromProfileMenu(user, 'Sign out');
    expect(await screen.findByText('screen: sign-in')).toBeTruthy();
    expect(calls('POST', '/api/me/logout')).toHaveLength(1);
    expect(mocks.clearReads).toHaveBeenCalledTimes(1);
    expect(mocks.clearRefusals).toHaveBeenCalledTimes(1);
    expect(mocks.cleanupPush).toHaveBeenCalledTimes(1);
    expect(getCurrentUserId()).toBeNull();
    expect(sideNav()).toBeNull();
  });

  it('signs out even when the session had already ended (401)', async () => {
    const user = userEvent.setup();
    await boot(parent);
    routes['POST /api/me/logout'] = () => {
      throw new ApiError(401, 'unauthorized');
    };
    await chooseFromProfileMenu(user, 'Sign out');
    expect(await screen.findByText('screen: sign-in')).toBeTruthy();
    expect(mocks.clearReads).toHaveBeenCalledTimes(1);
  });

  it('stays signed in, keeps the saved data, and says why when the server cannot be reached', async () => {
    const user = userEvent.setup();
    await boot(parent);
    routes['POST /api/me/logout'] = () => {
      throw new TypeError('Failed to fetch');
    };
    await chooseFromProfileMenu(user, 'Sign out');
    expect(await screen.findByText('Could not sign out.')).toBeTruthy();
    expect(screen.getByText(/need a connection to sign out/)).toBeTruthy();
    expect(screen.getByText('screen: parent-home')).toBeTruthy();
    expect(mocks.clearReads).not.toHaveBeenCalled();
    expect(mocks.clearRefusals).not.toHaveBeenCalled();
    expect(getCurrentUserId()).toBe(1);
  });

  it('gives a different message for a server error than for no connection, and can retry', async () => {
    const user = userEvent.setup();
    await boot(parent);
    routes['POST /api/me/logout'] = () => {
      throw new ApiError(403, 'forbidden');
    };
    await chooseFromProfileMenu(user, 'Sign out');
    await screen.findByText('Could not sign out.');
    expect(screenText(/need a connection to sign out/)).toBeNull();
    expect(screen.getByText(/Something went wrong/)).toBeTruthy();

    routes['POST /api/me/logout'] = () => ({ ok: true });
    await chooseFromProfileMenu(user, 'Sign out');
    expect(await screen.findByText('screen: sign-in')).toBeTruthy();
    expect(text('Could not sign out.')).toBeNull();
  });

  it('a 5xx counts as unreachable', async () => {
    const user = userEvent.setup();
    await boot(parent);
    routes['POST /api/me/logout'] = () => {
      throw new ApiError(503, 'unavailable');
    };
    await chooseFromProfileMenu(user, 'Sign out');
    expect(await screen.findByText(/need a connection to sign out/)).toBeTruthy();
  });

  it('can dismiss the error', async () => {
    const user = userEvent.setup();
    await boot(parent);
    routes['POST /api/me/logout'] = () => {
      throw new TypeError('Failed to fetch');
    };
    await chooseFromProfileMenu(user, 'Sign out');
    await screen.findByText('Could not sign out.');
    await user.click(screen.getByRole('button', { name: /close notification/i }));
    expect(text('Could not sign out.')).toBeNull();
  });

  it('sends one logout when the button is pressed twice while it is still working', async () => {
    const user = userEvent.setup();
    await boot(parent);
    let finish: () => void = () => {};
    routes['POST /api/me/logout'] = () => new Promise((r) => (finish = () => r({ ok: true })));
    await chooseFromProfileMenu(user, 'Sign out');
    await chooseFromProfileMenu(user, 'Sign out');
    expect(calls('POST', '/api/me/logout')).toHaveLength(1);
    await act(async () => finish());
    expect(await screen.findByText('screen: sign-in')).toBeTruthy();
  });

  it('gives the next person a fresh Home, not the last person\u2019s open page or preview', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await goTo(user, 'Manage people');
    await user.click(screen.getByLabelText('Ask assistant'));
    await screen.findByText(/^screen: assistant/);
    await chooseFromProfileMenu(user, 'Sign out');
    await screen.findByText('screen: sign-in');
    globalThis.__nextMe = parent;
    await user.click(screen.getByRole('button', { name: 'finish sign-in' }));
    expect(await screen.findByText('screen: parent-home')).toBeTruthy();
    expect(screenText(/^screen: assistant/)).toBeNull();
  });

  it('gives a kid who signs in after a parent no parent page', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await goTo(user, 'Manage people');
    await chooseFromProfileMenu(user, 'Sign out');
    await screen.findByText('screen: sign-in');
    globalThis.__nextMe = kid;
    await user.click(screen.getByRole('button', { name: 'finish sign-in' }));
    expect(await screen.findByText(/^screen: kid-screens me=2/)).toBeTruthy();
    expect(sideNav()).toBeNull();
    expect(screenText(/^screen: people/)).toBeNull();
  });
});

describe('App: demo', () => {
  const demoParent: Me = { ...parent, isDemo: true, demoPersona: 'parent' };
  const demoKid: Me = { ...kid, isDemo: true, demoPersona: 'kid_1' };

  async function pickPersona(label: string) {
    fireEvent.click(screen.getByRole('button', { name: 'Switch demo user' }));
    fireEvent.click(screen.getByText(label).closest('button') as HTMLElement);
  }

  it('shows the demo banner only in demo mode', async () => {
    const { unmount } = await boot(parent);
    expect(text('Demo mode — sample household data (resets daily)')).toBeNull();
    unmount();
    await boot(demoParent);
    expect(text('Demo mode — sample household data (resets daily)')).toBeTruthy();
  });

  it('switches person: server first, then wipe, then the new person on Home with nothing left open', async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    await boot(demoParent);
    await goTo(user, 'Manage people');
    routes['POST /api/me/demo-switch'] = (body) => {
      order.push(`switch ${JSON.stringify(body)}`);
      return { ok: true };
    };
    mocks.clearReads.mockImplementation(async () => void order.push('wipe'));
    routes['GET /api/me'] = () => {
      order.push('read me');
      return demoKid;
    };
    await pickPersona('Maya');
    expect(await screen.findByText(/^screen: kid-screens me=2/)).toBeTruthy();
    expect(order).toEqual(['switch {"persona":"kid_1"}', 'wipe', 'read me']);
    expect(getCurrentUserId()).toBe(2);
    expect(sideNav()).toBeNull();
    expect(mocks.clearRefusals).toHaveBeenCalled();
  });

  it('says it needs a connection when the switch fails offline, and stays as it was', async () => {
    await boot(demoParent);
    routes['POST /api/me/demo-switch'] = () => {
      throw new TypeError('Failed to fetch');
    };
    await pickPersona('Maya');
    expect(await screen.findByText('Could not switch demo user.')).toBeTruthy();
    expect(screen.getByText(/need a connection to switch demo users/)).toBeTruthy();
    expect(screen.getByText('screen: parent-home')).toBeTruthy();
    expect(mocks.clearReads).not.toHaveBeenCalled();
    expect(getCurrentUserId()).toBe(1);
  });

  it('gives a generic message for a server refusal, and the error can be dismissed', async () => {
    const user = userEvent.setup();
    await boot(demoParent);
    routes['POST /api/me/demo-switch'] = () => {
      throw new ApiError(400, 'bad_persona');
    };
    await pickPersona('Leo');
    expect(await screen.findByText(/Something went wrong/)).toBeTruthy();
    expect(screenText(/need a connection to switch/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /close notification/i }));
    expect(text('Could not switch demo user.')).toBeNull();
  });

  it('reports a switch that wiped but could not load the new person, and lets the person try again', async () => {
    await boot(demoParent);
    routes['POST /api/me/demo-switch'] = () => ({ ok: true });
    let attempts = 0;
    routes['GET /api/me'] = () => {
      attempts += 1;
      if (attempts === 1) throw new ApiError(500, 'oops');
      return demoKid;
    };
    await pickPersona('Maya');
    expect(await screen.findByText(/need a connection to switch demo users/)).toBeTruthy();
    await pickPersona('Maya');
    expect(await screen.findByText(/^screen: kid-screens me=2/)).toBeTruthy();
    expect(text('Could not switch demo user.')).toBeNull();
  });
});

describe('App: theme', () => {
  const root = () => document.querySelector('.app-root') as HTMLElement;
  const tint = () => document.querySelector('meta[name="theme-color"]')?.getAttribute('content');

  it('is dark on a first visit, and tints the browser bar to match', async () => {
    await boot(parent);
    expect(root().classList.contains('cds--g100')).toBe(true);
    expect(tint()).toBe('#161616');
  });

  it('uses the saved light choice', async () => {
    localStorage.setItem('family-chores-theme', 'light');
    await boot(parent);
    expect(root().classList.contains('cds--g10')).toBe(true);
    expect(root().classList.contains('cds--g100')).toBe(false);
    expect(tint()).toBe('#f4f4f4');
  });

  it('falls back to dark for a value it does not know', async () => {
    localStorage.setItem('family-chores-theme', 'sepia');
    await boot(parent);
    expect(root().classList.contains('cds--g100')).toBe(true);
  });

  it('falls back to dark when storage is blocked, and still switches for the visit', async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await boot(parent);
    expect(root().classList.contains('cds--g100')).toBe(true);
    await user.click(menuTrigger());
    await user.click(screen.getByLabelText('Light'));
    expect(root().classList.contains('cds--g10')).toBe(true);
  });

  it('switches from the profile menu, remembers the choice and re-tints the bar', async () => {
    const user = userEvent.setup();
    await boot(parent);
    await user.click(menuTrigger());
    await user.click(screen.getByLabelText('Light'));
    expect(root().classList.contains('cds--g10')).toBe(true);
    expect(localStorage.getItem('family-chores-theme')).toBe('light');
    expect(tint()).toBe('#f4f4f4');
    await user.click(screen.getByLabelText('Dark'));
    expect(localStorage.getItem('family-chores-theme')).toBe('dark');
    expect(tint()).toBe('#161616');
  });

  it('forwards the theme to Insights', async () => {
    const user = userEvent.setup();
    localStorage.setItem('family-chores-theme', 'light');
    await boot(parent);
    await user.click(screen.getByLabelText('Insights'));
    expect(await screen.findByText(/parent-insights theme=g10 /)).toBeTruthy();
  });

  it('tells the Android bar to use dark icons on the light theme, and light icons on dark', async () => {
    const setStyle = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { Capacitor: unknown }).Capacitor = {
      isNativePlatform: () => true,
      Plugins: { SystemBars: { setStyle } },
    };
    await boot(parent);
    expect(setStyle).toHaveBeenLastCalledWith({ style: 'DARK' });
    const user = userEvent.setup();
    await user.click(menuTrigger());
    await user.click(screen.getByLabelText('Light'));
    expect(setStyle).toHaveBeenLastCalledWith({ style: 'LIGHT' });
  });
});
