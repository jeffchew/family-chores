// The kid's screen frame: an optional "Viewing as <name>" banner, the kid's balance, Carbon Tabs
// that pick the screen, and the open screen under it. Permanent.
// Why it exists: a kid has four screens (Home, Chores, Rewards, and Investments). Tabs at the top
// of the page pick between them, size each label naturally without truncating on phones, and avoid
// repeating them in the side navigation. The same frame is used when a parent previews a kid
// (ADR 0007): the banner then says who is being viewed and has an Exit button at the far end. A
// signed-in kid sees no banner.
// The kid's picture sits to the left of the balance (ADR 0026).
// Beside the balance a kid gets a contextual button: "Send money" (Home, ADR 0021), "Request
// bonus" (Chores), or "How money grows" (Investments, ADR 0034, ADR 0035). A parent's preview has
// all three too, because the preview does everything the kid can do (ADR 0022).
// Run by: App.tsx, for the kid role and for a parent's "View as kid" preview.

import { lazy, Suspense, useEffect, useState } from 'react';
import { Trophy } from '@carbon/icons-react';
import {
  Button,
  InlineLoading,
  InlineNotification,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  preview__BigNumber as BigNumber,
} from '@carbon/react';
import { api, type Me } from './api';
import { Avatar } from './components/Avatar';
import { LazyViewErrorBoundary } from './components/AppErrorBoundary';
import type { AppCarbonTheme } from './components/EChart';
import { formatDollars } from './lib/format';
import { useAppRefresh } from './hooks/useStaleRefresh';
import { KidHome } from './views/home/KidHome';
import { MyChores } from './views/chores/MyChores';
import { RequestBonusModal } from './views/chores/RequestBonusModal';
import { SendMoneyModal } from './views/home/SendMoneyModal';
import { Shop } from './views/rewards/Shop';
import type { PreviewKid } from './hooks/useActiveKids';

const Investments = lazy(() =>
  import('./views/investments/Investments').then((m) => ({ default: m.Investments })),
);
const GrowthComparisonModal = lazy(() =>
  import('./views/investments/GrowthComparisonModal').then((m) => ({
    default: m.GrowthComparisonModal,
  })),
);

/** The kid screens, in tab order. Home comes first because it is where a kid lands. */
export type KidView = 'home' | 'chores' | 'rewards' | 'investments';
const KID_VIEWS: KidView[] = ['home', 'chores', 'rewards', 'investments'];
const KID_TITLES: Record<KidView, string> = {
  home: 'Home',
  chores: 'Chores',
  rewards: 'Rewards',
  investments: 'Investments',
};

interface KidBalancePayload {
  balanceCents: number;
  savingsCents?: number;
  investingCents?: number;
  readyInvestmentsCount?: number;
  savingsInterestReadyCents?: number;
  savingsInterestReadyWeeks?: number;
}

interface KidScreensProps {
  /** The signed-in person. Their picture shows beside the balance when no kid is being previewed. */
  me: Me;
  /** Set when a parent is previewing this kid. Every screen then acts for that kid (ADR 0022). */
  preview?: PreviewKid;
  /** Ends the preview. Only used with `preview`. */
  onExit?: () => void;
  /** The open screen. App.tsx owns it so it survives a trip to My settings. */
  view: KidView;
  onView: (view: KidView) => void;
  /** Optional controlled Investments sub-pane owned by App.tsx so shortcuts survive re-renders. */
  investmentsPane?: 'goal' | 'vaults';
  onInvestmentsPane?: (pane: 'goal' | 'vaults' | undefined) => void;
  /** Active Carbon theme, forwarded to Investments so the Goal chart matches light/dark mode. */
  theme?: AppCarbonTheme;
  /** Opens the read-only Assistant with an optional pre-filled prompt (ADR 0034). */
  onAskAssistant?: (prompt: string) => void;
  /** Opens My progress straight to the Achievements Trophy Case (ADR 0036). */
  onOpenAchievements?: () => void;
  /** Opens the kid's public badge showcase Profile page (ADR 0046). */
  onOpenProfile?: () => void;
  /** Equipped profile title for the active/previewed kid, shown as a clickable pill (ADR 0046). */
  featuredTitle?: string | null;
}

/**
 * Banner (preview only), balance header, screen tabs, and the open screen. Only the active tab's
 * child component is mounted, so hidden screens do not fetch data nobody is looking at.
 */
export function KidScreens({
  me,
  preview,
  onExit,
  view,
  onView,
  investmentsPane: controlledPane,
  onInvestmentsPane,
  theme = 'g100',
  onAskAssistant,
  onOpenAchievements,
  onOpenProfile,
  featuredTitle = null,
}: KidScreensProps) {
  // The kid's money in whole cents, or null until it loads or if it could not be read. It is read
  // again whenever the screen changes, so a parent's approval shows up without a reload.
  const [balanceCents, setBalanceCents] = useState<number | null>(null);
  const [savingsCents, setSavingsCents] = useState(0);
  const [investingCents, setInvestingCents] = useState(0);
  const [readyInvestmentsCount, setReadyInvestmentsCount] = useState(0);
  const [savingsInterestReadyCents, setSavingsInterestReadyCents] = useState(0);
  const [savingsInterestReadyWeeks, setSavingsInterestReadyWeeks] = useState(0);
  const previewId = preview?.id;
  // Which kid the cached balance header belongs to, so switching preview never flashes the
  // previous kid's Investments badge or ready-to-claim interest tile while the new read loads.
  const [balancePreviewId, setBalancePreviewId] = useState<number | undefined>(previewId);
  // Set when a Home card sends the kid straight to the Goal or Time vaults pane. Investments reads
  // it only when it opens, and any tab tap clears it, so a later visit starts on Savings again.
  const [localInvestmentsPane, setLocalInvestmentsPane] = useState<'goal' | 'vaults' | undefined>(
    undefined,
  );
  const investmentsPane = onInvestmentsPane ? controlledPane : localInvestmentsPane;
  const setInvestmentsPane = onInvestmentsPane ?? setLocalInvestmentsPane;
  // Whether the Send money dialog is open. It is mounted only while open, so it starts empty.
  const [sending, setSending] = useState(false);
  // Whether the Request bonus dialog is open. Mounted only while open, so it starts empty.
  const [requestingBonus, setRequestingBonus] = useState(false);
  // Whether the "How money grows" comparison modal is open on the Investments tab.
  const [showingGrowth, setShowingGrowth] = useState(false);
  // Shown after a bonus request is sent from Chores, so the kid knows it went through and where to
  // track it. Cleared when switching screens or kids.
  const [bonusSent, setBonusSent] = useState(false);
  // Bumped after a send, request, investment change or cancel, or app-level refresh signal.
  const [refresh, setRefresh] = useState(0);
  useAppRefresh(() => setRefresh((n) => n + 1));
  useEffect(() => {
    // Set when the kid, screen or refresh changes, so a slow older answer cannot show the wrong
    // kid's balance.
    let cancelled = false;
    const path = previewId ? `/api/admin/kids/${previewId}/balance` : '/api/me/balance';
    api<KidBalancePayload>('GET', path)
      .then((data) => {
        if (!cancelled) {
          setBalanceCents(data.balanceCents);
          setSavingsCents(data.savingsCents ?? 0);
          setInvestingCents(data.investingCents ?? 0);
          setReadyInvestmentsCount(data.readyInvestmentsCount ?? 0);
          setSavingsInterestReadyCents(data.savingsInterestReadyCents ?? 0);
          setSavingsInterestReadyWeeks(data.savingsInterestReadyWeeks ?? 0);
          setBalancePreviewId(previewId);
        }
      })
      // A failure just leaves the dash showing. Money is a convenience here, not a reason to block.
      .catch(() => {
        if (!cancelled) {
          setBalanceCents(null);
          setSavingsCents(0);
          setInvestingCents(0);
          setReadyInvestmentsCount(0);
          setSavingsInterestReadyCents(0);
          setSavingsInterestReadyWeeks(0);
          setBalancePreviewId(previewId);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [previewId, view, refresh]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBonusSent(false);
  }, [previewId, view]);

  const readyInterestCents = balancePreviewId === previewId ? savingsInterestReadyCents : 0;
  const readyInterestWeeks = balancePreviewId === previewId ? savingsInterestReadyWeeks : 0;
  const investmentsBadgeCount =
    (balancePreviewId === previewId ? readyInvestmentsCount : 0) + (readyInterestCents > 0 ? 1 : 0);
  const investmentsTabText =
    investmentsBadgeCount > 0 ? `Investments (${investmentsBadgeCount})` : 'Investments';

  return (
    <>
      {preview && (
        <div className="preview-banner" role="status">
          <span>Viewing as {preview.displayName}</span>
          <Button kind="tertiary" size="sm" onClick={onExit}>
            Exit
          </Button>
        </div>
      )}
      {/* The page heading for screen readers. The active tab shows which screen is open, so a
          visible title would repeat it, but every page needs one h1 (axe: page-has-heading-one). */}
      <h1 className="cds--visually-hidden">{KID_TITLES[view]}</h1>
      {/* The balance sits above the tabs, left-aligned; the banner only says who is being viewed. */}
      <div className="kid-bar">
        {/* BigNumber has no currency format, so the dollar sign is in the label and the value is
            dollars with two decimals (12.50). */}
        {/* The balance with Send money (Home), Request bonus (Chores), or How money grows
            (Investments) beside it, in the preview too (ADR 0022, ADR 0034, ADR 0035). */}
        <div className="kid-balance-row">
          {/* The kid's picture: their own, or the previewed kid's. Tapping opens their profile (ADR 0046). */}
          {onOpenProfile ? (
            <button
              type="button"
              className="kid-avatar-button"
              aria-label={preview ? `Open ${preview.displayName}'s profile` : 'Open my profile'}
              onClick={onOpenProfile}
            >
              {preview ? (
                <Avatar person={preview} size="xl" />
              ) : (
                <Avatar person={me} own size="xl" />
              )}
            </button>
          ) : preview ? (
            <Avatar person={preview} size="xl" />
          ) : (
            <Avatar person={me} own size="xl" />
          )}
          <div className="kid-balance-group">
            <BigNumber
              className="kid-balance"
              label="Balance ($)"
              size="lg"
              fractionDigits={2}
              value={balanceCents === null ? null : balanceCents / 100}
            />
            {(savingsCents > 0 || investingCents > 0) && (
              <div className="kid-investing-sub">
                {savingsCents > 0 && (
                  <span>
                    Savings: <strong>{formatDollars(savingsCents)}</strong>
                  </span>
                )}
                {savingsCents > 0 && investingCents > 0 && ' · '}
                {investingCents > 0 && (
                  <span>
                    Time Vaults: <strong>{formatDollars(investingCents)}</strong>
                  </span>
                )}
              </div>
            )}
            {featuredTitle &&
              (onOpenProfile ? (
                <button type="button" className="kid-title-chip" onClick={onOpenProfile}>
                  <Trophy size={14} aria-hidden="true" />
                  <span>{featuredTitle}</span>
                </button>
              ) : (
                <span className="kid-title-chip">
                  <Trophy size={14} aria-hidden="true" />
                  <span>{featuredTitle}</span>
                </span>
              ))}
          </div>
          {view === 'home' && (
            <Button kind="tertiary" size="lg" onClick={() => setSending(true)}>
              Send money
            </Button>
          )}
          {view === 'chores' && (
            <Button kind="tertiary" size="lg" onClick={() => setRequestingBonus(true)}>
              Request bonus
            </Button>
          )}
          {view === 'investments' && (
            <Button kind="tertiary" size="lg" onClick={() => setShowingGrowth(true)}>
              How money grows
            </Button>
          )}
        </div>
      </div>
      {bonusSent && (
        <InlineNotification
          className="offline-notice"
          kind="success"
          lowContrast
          title="Bonus request sent."
          subtitle="It shows under Pending until a parent approves it."
          onClose={() => {
            setBonusSent(false);
            return false;
          }}
        />
      )}
      {sending && (
        <SendMoneyModal
          preview={preview}
          onClose={() => setSending(false)}
          onDone={() => {
            setSending(false);
            setRefresh((n) => n + 1);
          }}
        />
      )}
      {requestingBonus && (
        <RequestBonusModal
          preview={preview}
          onClose={() => setRequestingBonus(false)}
          onDone={() => {
            setRequestingBonus(false);
            setBonusSent(true);
            setRefresh((n) => n + 1);
          }}
        />
      )}
      {showingGrowth && (
        <LazyViewErrorBoundary
          title="Could not open comparison."
          offlineTitle="How money grows needs a connection."
          backLabel="Close"
          onBack={() => setShowingGrowth(false)}
        >
          <Suspense fallback={<InlineLoading description="Loading comparison" />}>
            <GrowthComparisonModal onClose={() => setShowingGrowth(false)} />
          </Suspense>
        </LazyViewErrorBoundary>
      )}
      <Tabs
        selectedIndex={KID_VIEWS.indexOf(view)}
        onChange={({ selectedIndex }) => {
          const next = KID_VIEWS[selectedIndex] ?? view;
          if (next === view) return;
          setInvestmentsPane(undefined);
          onView(next);
        }}
      >
        <TabList className="kid-tabs" aria-label="Kid screens">
          <Tab>Home</Tab>
          <Tab>Chores</Tab>
          <Tab>Rewards</Tab>
          <Tab>{investmentsTabText}</Tab>
        </TabList>
        <TabPanels>
          {/* key resets a screen's loading state when the preview moves to another kid. */}
          <TabPanel className="kid-tab-panel">
            {view === 'home' ? (
              <KidHome
                key={preview?.id}
                preview={preview}
                kidName={preview?.displayName ?? me.displayName}
                refresh={refresh}
                onChanged={() => setRefresh((n) => n + 1)}
                onOpenAchievements={onOpenAchievements}
                onOpenVaults={() => {
                  setInvestmentsPane('vaults');
                  onView('investments');
                }}
                interestReady={{
                  cents: readyInterestCents,
                  weeksCount: readyInterestWeeks,
                }}
                goalCard={{
                  kidKey: String(preview?.id ?? me.id),
                  onSeeGoal: () => {
                    setInvestmentsPane('goal');
                    onView('investments');
                  },
                  onOpenChores: () => onView('chores'),
                  onOpenRewards: () => onView('rewards'),
                }}
              />
            ) : null}
          </TabPanel>
          <TabPanel className="kid-tab-panel">
            {view === 'chores' ? (
              <MyChores
                key={preview?.id}
                preview={preview}
                kidName={preview?.displayName ?? me.displayName}
                refresh={refresh}
                onBonusCancelled={() => setBonusSent(false)}
              />
            ) : null}
          </TabPanel>
          <TabPanel className="kid-tab-panel">
            {view === 'rewards' ? (
              <Shop
                key={preview?.id}
                preview={preview}
                savingsCents={savingsCents}
                onChanged={() => setRefresh((n) => n + 1)}
              />
            ) : null}
          </TabPanel>
          <TabPanel className="kid-tab-panel">
            {view === 'investments' ? (
              <LazyViewErrorBoundary
                key={`investments-${preview?.id ?? 'me'}`}
                title="Could not open Investments."
                offlineTitle="Investments needs a connection."
                backLabel="Back to Home"
                onBack={() => onView('home')}
              >
                <Suspense fallback={<InlineLoading description="Loading investments" />}>
                  <Investments
                    key={preview?.id}
                    preview={preview}
                    refresh={refresh}
                    onChanged={() => setRefresh((n) => n + 1)}
                    onAskAssistant={onAskAssistant}
                    theme={theme}
                    initialPane={investmentsPane}
                  />
                </Suspense>
              </LazyViewErrorBoundary>
            ) : null}
          </TabPanel>
        </TabPanels>
      </Tabs>
    </>
  );
}
