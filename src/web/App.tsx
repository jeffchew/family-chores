// Root React component. Permanent. Decides what to show: a loading state, the sign-in screen,
// or the signed-in shell with its views.
// Why it exists: the app has one URL, so "am I signed in" (GET /api/me) is the top-level switch.
// Navigation inside the shell is plain state, not a router, because there are only a few
// pages and no deep links yet. A router would be added with an ADR when that changes.
// Layout (spec sections 7 and 8, ADR 0025): the Carbon UI Shell. A header with the app name and,
// at the right, the profile menu (ProfileMenu.tsx): theme switcher, My settings, Sign out and,
// for a parent, "View as <kid>". Only a parent has a side navigation (always open on a wide screen,
// a drawer on a phone) with the management pages: Home, Manage chores, Manage rewards, Manage
// people and App settings. A kid has no side navigation: their screens sit under a
// ContentSwitcher (KidScreens.tsx) and everything personal is in the profile menu.
// Everyone lands on Home (ADR 0016, 0017): a parent sees each kid's balance and decides on pending
// chores there, a kid sees what is waiting and what was decided lately. A parent can preview a
// kid's screens read-only (ADR 0007); a banner above the switcher then reads "Viewing as <name>"
// with an Exit button at its far end.

import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useThemeSetting } from '@carbon-labs/react-theme-settings';
import { Analytics, Chat, Trophy } from '@carbon/icons-react';
import {
  Content,
  Header,
  HeaderContainer,
  HeaderGlobalAction,
  HeaderGlobalBar,
  HeaderMenuButton,
  HeaderName,
  InlineLoading,
  InlineNotification,
  Modal,
  SideNav,
  SideNavItems,
  SideNavLink,
  SkipToContent,
  Theme,
} from '@carbon/react';
import {
  api,
  ApiError,
  getHouseholdProfiles,
  isOutage,
  isServedFromCache,
  onServedFromCacheChange,
  setCurrentUser,
  type DemoPersonaKey,
  type HouseholdProfileSummary,
  type Me,
} from './api';
import { DemoBanner } from './components/DemoBanner';
import { setHouseholdTimeZone } from './lib/format';
import { clearReads } from './offline/offlineStore';
import { clearRefusals, syncQueue } from './offline/offlineSync';
import { cleanupPushOnSignOut, startPushSession } from './lib/push';
import { ProfileMenu, type ThemeSettingType } from './components/ProfileMenu';
import { SignIn } from './views/SignIn';
import type { ApiStatus } from './views/settings/AppSettings';
import { KidScreens, type KidView } from './views/home/KidScreens';
import { ParentHome } from './views/home/ParentHome';
import { UpdatePrompt } from './components/UpdatePrompt';
import { LazyViewErrorBoundary } from './components/AppErrorBoundary';
import { isBusyEditing, STALE_AFTER_MS, triggerAppRefresh } from './hooks/useStaleRefresh';
import { useActiveKids, type PreviewKid } from './views/people/ViewAsKid';

// Lazy-loaded so `@carbon/ai-chat` and `@carbon/web-components` only load when opened.
const AssistantModal = lazy(() =>
  import('./views/AssistantModal').then((m) => ({ default: m.AssistantModal })),
);

// Lazy-loaded so `echarts` and `@carbon/echarts-theme` only load when Insights is opened (ADR 0031).
const ParentInsights = lazy(() =>
  import('./views/insights/ParentInsights').then((m) => ({ default: m.ParentInsights })),
);
const KidInsights = lazy(() =>
  import('./views/insights/KidInsights').then((m) => ({ default: m.KidInsights })),
);

// Lazy-loaded secondary screens so the initial boot bundle and precache stay small while
// keeping SignIn, ParentHome, and KidScreens (Home/Chores/Shop) immediately available offline.
const AppSettings = lazy(() =>
  import('./views/settings/AppSettings').then((m) => ({ default: m.AppSettings })),
);
const MySettings = lazy(() =>
  import('./views/settings/MySettings').then((m) => ({ default: m.MySettings })),
);
const People = lazy(() => import('./views/people/People').then((m) => ({ default: m.People })));
const Chores = lazy(() => import('./views/chores/Chores').then((m) => ({ default: m.Chores })));
const ChallengesAndBadges = lazy(() =>
  import('./views/achievements/ChallengesAndBadges').then((m) => ({
    default: m.ChallengesAndBadges,
  })),
);
const Rewards = lazy(() => import('./views/rewards/Rewards').then((m) => ({ default: m.Rewards })));
const ParentHistory = lazy(() =>
  import('./views/home/ParentHistory').then((m) => ({ default: m.ParentHistory })),
);
const KidProfile = lazy(() =>
  import('./views/achievements/KidProfile').then((m) => ({ default: m.KidProfile })),
);

/** Shown when the online-only assistant is opened while offline. */
function AssistantFallback({ onClose }: { onClose: () => void }) {
  return (
    <Modal open passiveModal size="sm" modalHeading="Chores Assistant" onRequestClose={onClose}>
      <InlineNotification
        kind="warning"
        lowContrast
        hideCloseButton
        title="Assistant needs a connection."
        subtitle="Connect to the internet and try again."
      />
    </Modal>
  );
}

/**
 * The pages of the shell. A parent can open all of them. A kid only ever sees 'home' (their
 * screens, which switch between Home, Chores and Rewards on their own) and 'mySettings'.
 */
type Page =
  | 'home'
  | 'history'
  | 'chores'
  | 'rewards'
  | 'challenges'
  | 'people'
  | 'appSettings'
  | 'mySettings';

// The parent's side navigation, top to bottom.
const PARENT_LINKS: { page: Page; label: string }[] = [
  { page: 'home', label: 'Home' },
  { page: 'history', label: 'History & ledger' },
  { page: 'chores', label: 'Manage chores' },
  { page: 'rewards', label: 'Manage rewards' },
  { page: 'challenges', label: 'Challenges & badges' },
  { page: 'people', label: 'Manage people' },
  { page: 'appSettings', label: 'App settings' },
];

// null = signed out, undefined = still finding out.
type Session = Me | null | undefined;

// Where the chosen theme is remembered on this device. Not sent to the server: it is a display
// preference, and each person's phone can differ.
const THEME_KEY = 'family-chores-theme';

/** Reads the saved theme setting. Dark is the default so a first visit looks as it always has. */
function loadThemeSetting(): ThemeSettingType {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'system' || saved === 'dark') return saved;
  } catch {
    // Storage can be blocked (private mode). Fall through to the default.
  }
  return 'dark';
}

/** Deletes Workbox private image caches (avatars & reward photos, vite.config.ts). */
async function clearAvatarCache(): Promise<void> {
  if (!('caches' in window)) return;
  try {
    await Promise.all([caches.delete('avatars'), caches.delete('reward-images')]);
  } catch {
    // Cache Storage can be blocked in private mode; nothing to wipe.
  }
}

/**
 * Wipes everything this device kept for the signed-in person: in-memory user/epoch/cache flag,
 * pending offline-queue refusals, native push registration, IndexedDB saved answers and cached
 * profile pictures (ADR 0023, ADR 0026). Called on sign-out and on a 401 boot so a shared
 * device never leaks one person's data to the next.
 */
async function clearLocalSessionData(): Promise<void> {
  // Invalidate the session synchronously first so any in-flight GET or queue replay sees the new
  // epoch and cannot write stale data back into IndexedDB or flip `servedFromCache`.
  setCurrentUser(null);
  clearRefusals();
  await cleanupPushOnSignOut();
  await clearReads();
  await clearAvatarCache();
}

/**
 * Page shell. Asks the Worker who is signed in once on load, then shows sign-in or the app.
 * The health check feeds the "API" tag on the App settings page, a deployment smoke test kept from
 * Phase 1: it turns green only if the Worker and its database both answer.
 */
export function App() {
  const [me, setMe] = useState<Session>(undefined);
  const [status, setStatus] = useState<ApiStatus>('checking');
  // Shown when clicking Sign out fails (for example while offline), because the profile menu has
  // already closed and silent failure would leave the person stuck without explanation.
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const signingOut = useRef(false);
  // Demo persona switch state (ADR 0037). Only active when me.isDemo is true.
  const [switchingDemo, setSwitchingDemo] = useState(false);
  const [demoSwitchError, setDemoSwitchError] = useState<string | null>(null);
  const switchingDemoRef = useRef(false);
  // Which page is open. A kid's page is 'home' or 'mySettings'.
  const [page, setPage] = useState<Page>('home');
  // Optional kid filter when jumping from ParentHome ("View history") to History & ledger.
  const [historyKidId, setHistoryKidId] = useState<number | undefined>(undefined);
  // The kid a parent is previewing, or null. Preview is display state only: the session is
  // still the parent's and the Worker never treats the parent as the kid.
  const [previewKid, setPreviewKid] = useState<PreviewKid | null>(null);
  // Which of a kid's own screens is open (home, chores or rewards, which the kid sees as "Shop").
  // It is used by a signed-in kid and by a parent's preview, and survives a trip to My settings.
  const [kidView, setKidView] = useState<KidView>('home');
  // Optional sub-pane when a Home shortcut jumps straight to Investments -> Goal or Time vaults.
  // Kept in App beside kidView so it survives App re-renders through HeaderContainer.
  const [kidInvestmentsPane, setKidInvestmentsPane] = useState<'goal' | 'vaults' | undefined>(
    undefined,
  );
  // Whether the full-screen read-only Gemini assistant overlay is open, plus an optional canned
  // prompt auto-sent on open (for example the Time Vault explainer link on Investments).
  const [chatOpen, setChatOpen] = useState(false);
  const [chatPrompt, setChatPrompt] = useState<string | null>(null);
  // Whether the unified Insights view (Parent Insights or Kid "My progress") is open (ADR 0031).
  const [insightsOpen, setInsightsOpen] = useState(false);
  // Which tab KidInsights starts on (0 = Overview, 2 = Achievements when opened via shortcut).
  const [kidInsightsInitialTab, setKidInsightsInitialTab] = useState(0);
  // Active kid profile showcase (ADR 0046), or null when closed.
  const [profileKidId, setProfileKidId] = useState<number | null>(null);
  const [profileRefreshNonce, setProfileRefreshNonce] = useState(0);
  const [peopleRefreshNonce, setPeopleRefreshNonce] = useState(0);
  const [householdProfiles, setHouseholdProfiles] = useState<HouseholdProfileSummary[]>([]);
  // Offline state (spec section 6). `offline` follows the browser's own connection flag, and
  // `fromCache` is true while the screen is showing answers saved on this device. Either one
  // shows the notice, because a Worker that errors is as unreachable as no signal.
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const [fromCache, setFromCache] = useState(isServedFromCache);
  // The person's light / system / dark choice. useThemeSetting turns it into a Carbon theme:
  // light is g10, dark is g100, and system follows the phone and updates when it changes.
  const [themeSetting, setThemeSetting] = useState<ThemeSettingType>(loadThemeSetting);
  const theme = useThemeSetting(themeSetting, 'g10/g100', false);
  // The kids a parent can preview. Loaded when signed in as a parent and refreshed when Manage
  // people changes a person or picture, rather than refetching on every parent page switch.
  const kids = useActiveKids(me?.role === 'parent', `${me?.id ?? 'none'}:${peopleRefreshNonce}`);

  // Active household kid profile summaries for ProfileMenu sibling links and the profile switcher
  // (ADR 0046). Refreshes when signing in, changing pages, or saving profile customizations.
  const meId = me?.id ?? null;
  useEffect(() => {
    if (meId === null) return;
    let cancelled = false;
    getHouseholdProfiles()
      .then((res) => {
        if (!cancelled) setHouseholdProfiles(res.profiles);
      })
      .catch(() => {
        // Keep previous cached list on transient failure; profile links are non-blocking.
      });
    return () => {
      cancelled = true;
    };
  }, [meId, page, profileRefreshNonce]);
  const activeHouseholdProfiles = meId === null ? [] : householdProfiles;

  // Saves the choice, and tints the browser's address bar to match the page.
  function changeTheme(next: ThemeSettingType) {
    setThemeSetting(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // The choice still applies for this visit.
    }
  }

  // The browser chrome colour (theme-color) is static in index.html. Keep it — and Android's
  // Capacitor SystemBars icon contrast when running inside the APK — in step with the active theme.
  useEffect(() => {
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'g10' ? '#f4f4f4' : '#161616');
    const cap = (
      window as unknown as {
        Capacitor?: {
          isNativePlatform?: () => boolean;
          Plugins?: {
            SystemBars?: {
              setStyle?: (opts: { style: 'DARK' | 'LIGHT' }) => Promise<void>;
            };
          };
        };
      }
    ).Capacitor;
    if (cap?.isNativePlatform?.() && cap.Plugins?.SystemBars?.setStyle) {
      // DARK = light icons on dark bar (g100); LIGHT = dark icons on light bar (g10).
      void cap.Plugins.SystemBars.setStyle({ style: theme === 'g10' ? 'LIGHT' : 'DARK' }).catch(
        () => undefined,
      );
    }
  }, [theme]);

  // Records who is signed in, so saved answers are filed under them, then shows the app.
  function signedIn(person: Me) {
    if (person.timeZone) setHouseholdTimeZone(person.timeZone);
    setCurrentUser(person.id);
    setMe(person);
  }

  useEffect(() => {
    let cancelled = false;
    // A 401 means signed out. The sign-in screen is the safe default. With no signal, GET /api/me
    // is answered from the copy saved on this device, so a signed-in person still opens the app.
    api<Me>('GET', '/api/me')
      .then((person) => {
        if (!cancelled) signedIn(person);
      })
      .catch(async (e: unknown) => {
        if (cancelled) return;
        // A refusal means the session is gone, so saved answers and cached avatars belong to
        // nobody now. Finish wiping before showing sign-in so nothing leaks across accounts.
        if (e instanceof ApiError && e.status === 401) {
          await clearLocalSessionData();
          if (cancelled) return;
        }
        setMe(null);
      });
    fetch('/api/health')
      .then((res) => {
        if (!cancelled) setStatus(res.ok ? 'online' : 'offline');
      })
      .catch(() => {
        if (!cancelled) setStatus('offline');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Follows the connection and where answers came from. When the connection returns, send any
  // taps saved while it was down and, if old answers are on screen, load fresh ones.
  useEffect(() => {
    const stopCache = onServedFromCacheChange(() => setFromCache(isServedFromCache()));
    const goOffline = () => setOffline(true);
    const goOnline = () => {
      setOffline(false);
      void syncQueue();
      if (isServedFromCache()) triggerAppRefresh();
    };
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      stopCache();
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  // Coming back to a tab that sat hidden for a while reloads the screen, so it does not show old
  // answers. Skipped while a dialog is open or someone is typing, so nothing they entered is lost.
  useEffect(() => {
    let hiddenAt: number | null = null;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const wasHiddenFor = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      if (wasHiddenFor < STALE_AFTER_MS || !navigator.onLine || isBusyEditing()) return;
      void syncQueue();
      triggerAppRefresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Once someone is signed in, send any taps left from an earlier visit.
  useEffect(() => {
    if (me) void syncQueue();
  }, [me]);

  // Inside the Android APK, prompt for notification permission and register the FCM token as soon
  // as the app opens after sign-in (ADR 0028). Tapping an alert opens Home and refreshes it.
  const signedInUserId = me?.id ?? null;
  useEffect(() => {
    if (signedInUserId === null) return;
    return startPushSession({
      onReceived: () => {
        if (!isBusyEditing()) triggerAppRefresh();
      },
      onTapped: () => {
        setChatOpen(false);
        setChatPrompt(null);
        setProfileKidId(null);
        setInsightsOpen(false);
        setPreviewKid(null);
        setPage('home');
        setKidView('home');
        triggerAppRefresh();
      },
    });
  }, [signedInUserId]);

  // Keep one in-app history entry pushed whenever the user is inside a sub-view, overlay, or
  // preview so Android's system Back button / browser Back steps back instead of exiting the app.
  const inSubView = Boolean(
    me &&
    (chatOpen ||
      profileKidId !== null ||
      insightsOpen ||
      previewKid !== null ||
      page !== 'home' ||
      (me.role !== 'parent' && kidView !== 'home')),
  );
  const subViewRef = useRef({
    chatOpen,
    profileKidId,
    insightsOpen,
    previewKid,
    page,
    kidView,
    role: me?.role,
  });
  useEffect(() => {
    subViewRef.current = {
      chatOpen,
      profileKidId,
      insightsOpen,
      previewKid,
      page,
      kidView,
      role: me?.role,
    };
  }, [chatOpen, profileKidId, insightsOpen, previewKid, page, kidView, me?.role]);

  const pushedHistoryRef = useRef(false);
  useEffect(() => {
    if (inSubView && !pushedHistoryRef.current) {
      window.history.pushState({ familyChoresSubView: true }, '');
      pushedHistoryRef.current = true;
    } else if (!inSubView) {
      pushedHistoryRef.current = false;
    }
  }, [inSubView]);

  useEffect(() => {
    const onPopState = () => {
      pushedHistoryRef.current = false;
      const cur = subViewRef.current;
      if (cur.chatOpen) {
        setChatOpen(false);
        setChatPrompt(null);
      } else if (cur.profileKidId !== null) {
        setProfileKidId(null);
      } else if (cur.insightsOpen) {
        setInsightsOpen(false);
      } else if (cur.previewKid && cur.kidView !== 'home') {
        setKidView('home');
      } else if (cur.previewKid) {
        setPreviewKid(null);
      } else if (cur.page !== 'home') {
        setPage('home');
      } else if (cur.role !== 'parent' && cur.kidView !== 'home') {
        setKidView('home');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  function openAssistantWithPrompt(prompt: string) {
    setChatPrompt(prompt);
    setChatOpen(true);
  }

  function closeChat() {
    setChatOpen(false);
    setChatPrompt(null);
  }

  // Opens a page and leaves any kid preview, Profile, or Insights view.
  function openPage(next: Page) {
    setProfileKidId(null);
    setInsightsOpen(false);
    setPreviewKid(null);
    if (next === 'history') setHistoryKidId(undefined);
    setPage(next);
  }

  // Jumps from ParentHome straight to History & ledger pre-filtered to one kid.
  function openHistoryForKid(kidId: number) {
    setProfileKidId(null);
    setInsightsOpen(false);
    setPreviewKid(null);
    setHistoryKidId(kidId);
    setPage('history');
  }

  // Instant demo persona switch (ADR 0037). Swaps the session cookie on the server, wipes local
  // IndexedDB and image caches, resets shell navigation to Home, and loads the new persona.
  async function switchDemoUser(persona: DemoPersonaKey) {
    if (switchingDemoRef.current) return;
    switchingDemoRef.current = true;
    setSwitchingDemo(true);
    setDemoSwitchError(null);
    try {
      await api('POST', '/api/me/demo-switch', { persona });
      await clearLocalSessionData();
      const nextMe = await api<Me>('GET', '/api/me');
      setSignOutError(null);
      setChatOpen(false);
      setChatPrompt(null);
      setProfileKidId(null);
      setInsightsOpen(false);
      setHistoryKidId(undefined);
      setPreviewKid(null);
      setPage('home');
      setKidView('home');
      signedIn(nextMe);
    } catch (e: unknown) {
      setDemoSwitchError(
        !navigator.onLine || isOutage(e)
          ? 'You need a connection to switch demo users. Reconnect and try again.'
          : 'Something went wrong. Try again.',
      );
    } finally {
      switchingDemoRef.current = false;
      setSwitchingDemo(false);
    }
  }

  // Ends the session on the server, then shows sign-in. The screen only resets after the server
  // confirms (or returns 401 because the session already ended), because clearing the UI while the
  // cookie is still valid would look signed out when it is not. Saved answers, refusals and cached
  // pictures are wiped too so the next person on a shared phone cannot see them (ADR 0023, 0026).
  async function signOut() {
    if (signingOut.current) return;
    signingOut.current = true;
    setSignOutError(null);
    try {
      try {
        await api('POST', '/api/me/logout');
      } catch (e: unknown) {
        if (!(e instanceof ApiError && e.status === 401)) {
          setSignOutError(
            !navigator.onLine || isOutage(e)
              ? 'You need a connection to sign out. Reconnect and try again.'
              : 'Something went wrong. Try again.',
          );
          return;
        }
      }
      await clearLocalSessionData();
      setSignOutError(null);
      setChatOpen(false);
      setChatPrompt(null);
      setProfileKidId(null);
      setInsightsOpen(false);
      setMe(null);
      setPage('home');
      setHistoryKidId(undefined);
      setPreviewKid(null);
      setKidView('home');
      setKidInvestmentsPane(undefined);
    } finally {
      signingOut.current = false;
    }
  }

  return (
    // g100 (dark) matches background_color in the PWA manifest (vite.config.ts); g10 is the light theme.
    <Theme theme={theme} className="app-root">
      <UpdatePrompt />
      {me === undefined && (
        <main className="app-shell">
          <InlineLoading description="Loading" />
        </main>
      )}
      {me === null && <SignIn onSignedIn={signedIn} onBeforeDemoSignIn={clearLocalSessionData} />}
      {me && (
        <HeaderContainer
          render={({ isSideNavExpanded, onClickSideNavExpand }) => {
            const isParent = me.role === 'parent';
            const carbonTheme = theme === 'g10' ? 'g10' : 'g100';
            return (
              <>
                <Header aria-label="Family Chores">
                  <SkipToContent />
                  {/* A kid has no side navigation, so no menu button either. */}
                  {isParent && (
                    <HeaderMenuButton
                      aria-label={isSideNavExpanded ? 'Close menu' : 'Open menu'}
                      onClick={onClickSideNavExpand}
                      isActive={isSideNavExpanded}
                    />
                  )}
                  <HeaderName
                    prefix=""
                    href="#"
                    onClick={(e) => {
                      e.preventDefault();
                      setProfileKidId(null);
                      setInsightsOpen(false);
                      setHistoryKidId(undefined);
                      setPage('home');
                      setKidView('home');
                      if (isSideNavExpanded) onClickSideNavExpand();
                    }}
                  >
                    Family Chores
                  </HeaderName>
                  <HeaderGlobalBar>
                    <HeaderGlobalAction
                      aria-label="Insights"
                      isActive={insightsOpen && profileKidId === null}
                      onClick={() => {
                        setProfileKidId(null);
                        setKidInsightsInitialTab(0);
                        setInsightsOpen((open) => !open);
                      }}
                      tooltipAlignment="end"
                    >
                      {!isParent || previewKid ? (
                        <Trophy size={20} aria-hidden />
                      ) : (
                        <Analytics size={20} aria-hidden />
                      )}
                    </HeaderGlobalAction>
                    <HeaderGlobalAction
                      aria-label="Ask assistant"
                      isActive={chatOpen}
                      onClick={() => {
                        setChatPrompt(null);
                        setChatOpen((open) => !open);
                      }}
                      tooltipAlignment="end"
                    >
                      <Chat size={20} aria-hidden />
                    </HeaderGlobalAction>
                    <ProfileMenu
                      me={me}
                      kids={kids}
                      siblingProfiles={
                        me.role === 'kid'
                          ? activeHouseholdProfiles.filter((p) => p.id !== me.id)
                          : []
                      }
                      featuredTitle={
                        me.role === 'kid'
                          ? (activeHouseholdProfiles.find((p) => p.id === me.id)?.featuredTitle ??
                            null)
                          : null
                      }
                      themeSetting={themeSetting}
                      onTheme={changeTheme}
                      onOpenProfile={(kidId) => {
                        const target = kidId ?? (me.role === 'kid' ? me.id : (kids[0]?.id ?? null));
                        if (target !== null) setProfileKidId(target);
                      }}
                      onMySettings={() => openPage('mySettings')}
                      onSignOut={() => void signOut()}
                      onViewAs={(kid) => {
                        setProfileKidId(null);
                        setInsightsOpen(false);
                        setPage('home');
                        setPreviewKid(kid);
                        // A preview always opens on the kid's first screen. Without this it
                        // inherited the parent's last tab (Rewards showed up as the Shop).
                        setKidView('home');
                        setKidInvestmentsPane(undefined);
                      }}
                    />
                  </HeaderGlobalBar>
                </Header>
                {isParent && (
                  <SideNav
                    aria-label="Main menu"
                    expanded={isSideNavExpanded}
                    onSideNavBlur={isSideNavExpanded ? onClickSideNavExpand : undefined}
                    isChildOfHeader
                  >
                    <SideNavItems>
                      {PARENT_LINKS.map((link) => (
                        <SideNavLink
                          key={link.page}
                          href="#"
                          isActive={
                            !previewKid &&
                            !insightsOpen &&
                            profileKidId === null &&
                            page === link.page
                          }
                          onClick={(e: { preventDefault: () => void }) => {
                            e.preventDefault();
                            openPage(link.page);
                            // Picking a destination closes the drawer on a phone.
                            if (isSideNavExpanded) onClickSideNavExpand();
                          }}
                        >
                          {link.label}
                        </SideNavLink>
                      ))}
                    </SideNavItems>
                  </SideNav>
                )}
                <Content id="main-content" className={isParent ? 'has-side-nav' : undefined}>
                  {me.isDemo && (
                    <DemoBanner
                      me={me}
                      switching={switchingDemo}
                      error={demoSwitchError}
                      onSwitch={(persona) => void switchDemoUser(persona)}
                      onDismissError={() => setDemoSwitchError(null)}
                    />
                  )}
                  {(offline || fromCache) && (
                    <InlineNotification
                      className="offline-notice"
                      kind="warning"
                      lowContrast
                      hideCloseButton
                      title="You're offline."
                      subtitle={
                        me.role === 'kid'
                          ? "You're seeing what was saved. Chores you finish are sent when you're back online."
                          : "You're seeing what was saved. Changes need a connection."
                      }
                    />
                  )}
                  {signOutError && (
                    <InlineNotification
                      className="offline-notice"
                      kind="error"
                      lowContrast
                      title="Could not sign out."
                      subtitle={signOutError}
                      onClose={() => {
                        setSignOutError(null);
                        return false;
                      }}
                    />
                  )}
                  {profileKidId !== null ? (
                    <LazyViewErrorBoundary
                      key={`kid-profile-${profileKidId}`}
                      title="Could not open profile."
                      offlineTitle="Profiles need a connection."
                      backLabel="Back"
                      onBack={() => setProfileKidId(null)}
                    >
                      <Suspense fallback={<InlineLoading description="Loading profile" />}>
                        <KidProfile
                          key={profileKidId}
                          me={me}
                          initialKidId={profileKidId}
                          initialProfiles={activeHouseholdProfiles}
                          preview={previewKid}
                          offline={offline}
                          onBack={() => setProfileKidId(null)}
                          onExitPreview={
                            previewKid
                              ? () => {
                                  setProfileKidId(null);
                                  setInsightsOpen(false);
                                  setPreviewKid(null);
                                }
                              : undefined
                          }
                          onProfileChanged={() => setProfileRefreshNonce((n) => n + 1)}
                        />
                      </Suspense>
                    </LazyViewErrorBoundary>
                  ) : insightsOpen ? (
                    previewKid || !isParent ? (
                      <LazyViewErrorBoundary
                        key={`kid-insights-${previewKid?.id ?? 'me'}-${kidInsightsInitialTab}`}
                        title="Could not open progress."
                        offlineTitle="Progress needs a connection."
                        backLabel="Back"
                        onBack={() => setInsightsOpen(false)}
                      >
                        <Suspense fallback={<InlineLoading description="Loading progress" />}>
                          <KidInsights
                            key={`${previewKid?.id ?? 'me'}-${kidInsightsInitialTab}`}
                            preview={previewKid ?? undefined}
                            initialTab={kidInsightsInitialTab}
                            onBack={() => setInsightsOpen(false)}
                            onOpenProfile={() => setProfileKidId(previewKid?.id ?? me.id)}
                            onExitPreview={
                              previewKid
                                ? () => {
                                    setInsightsOpen(false);
                                    setPreviewKid(null);
                                  }
                                : undefined
                            }
                            theme={carbonTheme}
                            offline={offline}
                          />
                        </Suspense>
                      </LazyViewErrorBoundary>
                    ) : (
                      <LazyViewErrorBoundary
                        key="parent-insights"
                        title="Could not open insights."
                        offlineTitle="Insights need a connection."
                        backLabel="Back"
                        onBack={() => setInsightsOpen(false)}
                      >
                        <Suspense fallback={<InlineLoading description="Loading insights" />}>
                          <ParentInsights theme={carbonTheme} offline={offline} />
                        </Suspense>
                      </LazyViewErrorBoundary>
                    )
                  ) : previewKid ? (
                    <KidScreens
                      me={me}
                      preview={previewKid}
                      onExit={() => setPreviewKid(null)}
                      view={kidView}
                      onView={setKidView}
                      investmentsPane={kidInvestmentsPane}
                      onInvestmentsPane={setKidInvestmentsPane}
                      theme={carbonTheme}
                      onAskAssistant={openAssistantWithPrompt}
                      onOpenAchievements={() => {
                        setKidInsightsInitialTab(2);
                        setInsightsOpen(true);
                      }}
                      onOpenProfile={() => setProfileKidId(previewKid.id)}
                      featuredTitle={
                        activeHouseholdProfiles.find((p) => p.id === previewKid.id)
                          ?.featuredTitle ?? null
                      }
                    />
                  ) : page === 'mySettings' ? (
                    <LazyViewErrorBoundary
                      key="my-settings"
                      title="Could not open My settings."
                      offlineTitle="My settings needs a connection."
                      backLabel="Back to Home"
                      onBack={() => openPage('home')}
                    >
                      <Suspense fallback={<InlineLoading description="Loading settings" />}>
                        <MySettings
                          me={me}
                          onAvatar={(version) =>
                            setMe((m) => (m ? { ...m, avatarVersion: version } : m))
                          }
                        />
                      </Suspense>
                    </LazyViewErrorBoundary>
                  ) : !isParent ? (
                    <KidScreens
                      me={me}
                      view={kidView}
                      onView={setKidView}
                      investmentsPane={kidInvestmentsPane}
                      onInvestmentsPane={setKidInvestmentsPane}
                      theme={carbonTheme}
                      onAskAssistant={openAssistantWithPrompt}
                      onOpenAchievements={() => {
                        setKidInsightsInitialTab(2);
                        setInsightsOpen(true);
                      }}
                      onOpenProfile={() => setProfileKidId(me.id)}
                      featuredTitle={
                        activeHouseholdProfiles.find((p) => p.id === me.id)?.featuredTitle ?? null
                      }
                    />
                  ) : page === 'history' ? (
                    <LazyViewErrorBoundary
                      key={`history-${historyKidId ?? 'all'}`}
                      title="Could not open History & ledger."
                      offlineTitle="History & ledger needs a connection."
                      backLabel="Back to Home"
                      onBack={() => openPage('home')}
                    >
                      <Suspense fallback={<InlineLoading description="Loading history" />}>
                        <ParentHistory key={historyKidId ?? 'all'} initialKidId={historyKidId} />
                      </Suspense>
                    </LazyViewErrorBoundary>
                  ) : page === 'chores' ? (
                    <LazyViewErrorBoundary
                      key="chores"
                      title="Could not open Manage chores."
                      offlineTitle="Manage chores needs a connection."
                      backLabel="Back to Home"
                      onBack={() => openPage('home')}
                    >
                      <Suspense fallback={<InlineLoading description="Loading chores" />}>
                        <Chores />
                      </Suspense>
                    </LazyViewErrorBoundary>
                  ) : page === 'rewards' ? (
                    <LazyViewErrorBoundary
                      key="rewards"
                      title="Could not open Manage rewards."
                      offlineTitle="Manage rewards needs a connection."
                      backLabel="Back to Home"
                      onBack={() => openPage('home')}
                    >
                      <Suspense fallback={<InlineLoading description="Loading rewards" />}>
                        <Rewards isDemo={Boolean(me.isDemo)} />
                      </Suspense>
                    </LazyViewErrorBoundary>
                  ) : page === 'challenges' ? (
                    <LazyViewErrorBoundary
                      key="challenges"
                      title="Could not open Challenges & badges."
                      offlineTitle="Challenges & badges needs a connection."
                      backLabel="Back to Home"
                      onBack={() => openPage('home')}
                    >
                      <Suspense fallback={<InlineLoading description="Loading challenges" />}>
                        <ChallengesAndBadges />
                      </Suspense>
                    </LazyViewErrorBoundary>
                  ) : page === 'people' ? (
                    <LazyViewErrorBoundary
                      key="people"
                      title="Could not open Manage people."
                      offlineTitle="Manage people needs a connection."
                      backLabel="Back to Home"
                      onBack={() => openPage('home')}
                    >
                      <Suspense fallback={<InlineLoading description="Loading people" />}>
                        <People
                          meId={me.id}
                          isDemo={Boolean(me.isDemo)}
                          onPeopleChanged={() => setPeopleRefreshNonce((n) => n + 1)}
                        />
                      </Suspense>
                    </LazyViewErrorBoundary>
                  ) : page === 'appSettings' ? (
                    <LazyViewErrorBoundary
                      key="app-settings"
                      title="Could not open App settings."
                      offlineTitle="App settings needs a connection."
                      backLabel="Back to Home"
                      onBack={() => openPage('home')}
                    >
                      <Suspense fallback={<InlineLoading description="Loading settings" />}>
                        <AppSettings status={status} />
                      </Suspense>
                    </LazyViewErrorBoundary>
                  ) : (
                    <ParentHome
                      onViewHistory={openHistoryForKid}
                      kidProfiles={activeHouseholdProfiles}
                      onOpenProfile={(kidId) => setProfileKidId(kidId)}
                    />
                  )}
                </Content>
              </>
            );
          }}
        />
      )}
      {me &&
        chatOpen &&
        (offline ? (
          <AssistantFallback onClose={closeChat} />
        ) : (
          <LazyViewErrorBoundary
            title="Could not open assistant."
            offlineTitle="Assistant needs a connection."
            backLabel="Close"
            onBack={closeChat}
            overlay
            overlayLabel="Chores Assistant"
          >
            <Suspense
              fallback={
                <div className="assistant-overlay assistant-overlay-loading">
                  <InlineLoading description="Opening assistant" />
                </div>
              }
            >
              <AssistantModal
                me={me}
                offline={offline}
                initialPrompt={chatPrompt ?? undefined}
                onClose={closeChat}
              />
            </Suspense>
          </LazyViewErrorBoundary>
        ))}
    </Theme>
  );
}
