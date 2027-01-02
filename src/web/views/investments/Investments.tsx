// "Investments" view, kids (and parent View-as-kid preview). Permanent.
//
// Why it exists: under the top-level Investments tab, a Carbon ContentSwitcher lets kids switch
// between their liquid Savings account (1% weekly interest on time-weighted Mon–Sun average
// balance, up to $500 interest-bearing cap, ADR 0035), fixed-term Time Vault CDs (14d +4%,
// 30d +10%, 90d +35%, ADR 0034), and their savings Goal pane (ADR 0041).
// Run by: KidScreens.tsx when the Investments tab is open.

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  ContentSwitcher,
  InlineLoading,
  InlineNotification,
  Link,
  Modal,
  ProgressBar,
  Switch,
  Tag,
  TextInput,
  Tile,
} from '@carbon/react';
import {
  Add,
  ArrowDown,
  ArrowUp,
  Gift,
  Help,
  PiggyBank,
  Renew,
  SettingsAdjust,
  Time,
} from '@carbon/icons-react';
import {
  ApiError,
  cancelGoal as apiCancelGoal,
  cancelInvestment,
  completeGoal as apiCompleteGoal,
  getKidGoal,
  getKidInvestments,
  getKidSavings,
  redeemSavingsInterest,
  type InvestmentBucket,
  type InvestmentCard,
  type KidGoalPayload,
  type KidInvestmentsResponse,
  type KidSavingsResponse,
  type RedeemInvestmentResponse,
  type SavingsActivityItem,
} from '../../api';
import { Card } from '../../components/Card';
import { formatDateTime, formatDollars } from '../../lib/format';
import {
  formatCountdown,
  formatMaturityDateTime,
  INVESTMENT_EXPLAINER_PROMPT,
  investmentProgressPct,
} from '../../lib/investments';
import { SAVINGS_EXPLAINER_PROMPT, type AutoSaveConfig } from '../../lib/savings';
import { playSound, RANDOM_SOUND } from '../../lib/sounds';
import { AutoSaveModal } from './AutoSaveModal';
import { BuyInvestmentModal } from './BuyInvestmentModal';
import { GoalPane } from '../goals/GoalPane';
import { GoalSetDialog } from '../goals/GoalSetDialog';
import { RedeemInvestmentModal } from './RedeemInvestmentModal';
import { SavingsTransferModal, type SavingsTransferMode } from './SavingsTransferModal';
import type { PreviewKid } from '../../hooks/useActiveKids';

type InvestmentsSubPane = 'savings' | 'vaults' | 'goal';
const SUB_PANES: InvestmentsSubPane[] = ['savings', 'vaults', 'goal'];

// Shown when the data cannot be read. A successful reload clears this one, and no other message.
const LOAD_ERROR = 'Could not load your investments. Try again.';

interface InvestmentsProps {
  preview?: PreviewKid;
  /** Bumped by KidScreens when a balance-changing action happens elsewhere. */
  refresh: number;
  /** Tells KidScreens to reload balance, savings, currently investing, and ready-count badge. */
  onChanged: () => void;
  /** Opens the read-only Assistant with a pre-filled question (e.g. Savings / Time Vault explainer). */
  onAskAssistant?: (prompt: string) => void;
  /** Carbon theme, forwarded to the ECharts goal forecast chart. */
  theme?: 'g10' | 'g100';
  /** Pre-select the goal pane (e.g. from the weekly nudge card). */
  initialPane?: InvestmentsSubPane;
}

function cancelErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'already_matured') {
      return 'Good news — this Time Vault already matured! Tap Redeem to collect your bonus.';
    }
    if (e.code === 'not_active') return 'This Time Vault is no longer active.';
    if (e.code === 'gift_locked') {
      return 'A gifted Time Vault stays locked until it matures. Come back then to redeem it.';
    }
  }
  return 'Could not cancel this Time Vault. Try again.';
}

function savingsActivityLabel(item: SavingsActivityItem): string {
  switch (item.type) {
    case 'deposit':
      return item.refType === 'auto_save' ? 'Auto-saved from earnings' : 'Deposit from Spendable';
    case 'withdraw':
      return 'Withdraw to Spendable';
    case 'interest':
      return `Weekly 1% interest (${item.refId})`;
    case 'cd_buy':
      return 'Opened Time Vault';
    case 'cd_redeem':
      return 'Time Vault redeemed to Savings';
  }
}

function describeAutoSave(config: AutoSaveConfig): string {
  if (config.mode === 'percent') {
    return `Automatically moves ${config.value}% of approved chore and bonus earnings straight into Savings.`;
  }
  if (config.mode === 'keep_spendable') {
    return config.value === 0
      ? 'Automatically sweeps all approved chore and bonus earnings straight into Savings.'
      : `Keeps up to ${formatDollars(config.value)} in Spendable and sweeps extra earnings into Savings.`;
  }
  return 'Off — move money from Spendable into Savings manually whenever you like.';
}

function formatSignedDollars(cents: number): string {
  return `${cents < 0 ? '-' : '+'}${formatDollars(Math.abs(cents))}`;
}

/**
 * Displays a kid's Savings account (1%/week interest, Deposit/Withdraw modals, Redeem interest),
 * active Time Vault CDs, and the Goal pane, all under a Carbon ContentSwitcher.
 */
export function Investments({
  preview,
  refresh,
  onChanged,
  onAskAssistant,
  theme = 'g100',
  initialPane,
}: InvestmentsProps) {
  const previewId = preview?.id;
  const [pane, setPane] = useState<InvestmentsSubPane>(initialPane ?? 'savings');
  const [data, setData] = useState<KidInvestmentsResponse | null>(null);
  const [savings, setSavings] = useState<KidSavingsResponse | null>(null);
  const [goalData, setGoalData] = useState<KidGoalPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localReload, setLocalReload] = useState(0);
  // Tracks server clock offset so countdowns match the Worker even if a device clock is skewed.
  const [clockOffsetSec, setClockOffsetSec] = useState(0);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  // Savings pane modals & banners
  const [transferMode, setTransferMode] = useState<SavingsTransferMode | null>(null);
  const [editingAutoSave, setEditingAutoSave] = useState(false);
  const [redeemingInterest, setRedeemingInterest] = useState(false);
  const [savingsBanner, setSavingsBanner] = useState<string | null>(null);

  // Time vaults pane modals & banners
  const [redeemTarget, setRedeemTarget] = useState<InvestmentCard | null>(null);
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<InvestmentCard | null>(null);
  const [cancelPhrase, setCancelPhrase] = useState('');

  const [justRedeemed, setJustRedeemed] = useState<RedeemInvestmentResponse | null>(null);
  const [justCancelledCents, setJustCancelledCents] = useState<number | null>(null);
  const [buyModalPreset, setBuyModalPreset] = useState<{
    principalCents?: number;
    durationDays?: number;
    source?: InvestmentBucket;
  } | null>(null);

  // Goal pane modals.
  const [showingGoalSet, setShowingGoalSet] = useState(false);
  const [confirmCancelGoal, setConfirmCancelGoal] = useState(false);
  const [goalBanner, setGoalBanner] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getKidSavings(previewId), getKidInvestments(previewId), getKidGoal(previewId)])
      .then(([savRes, invRes, goalRes]) => {
        if (cancelled) return;
        const localNow = Math.floor(Date.now() / 1000);
        setClockOffsetSec(invRes.serverNow - localNow);
        setNowSec(invRes.serverNow);
        setSavings(savRes);
        setData(invRes);
        setGoalData(goalRes);
        // Clear only an earlier load failure. A redeem or cancel refusal must survive the reload
        // that follows it, or the kid never sees why it failed.
        setError((prev) => (prev === LOAD_ERROR ? null : prev));
      })
      .catch(() => {
        if (!cancelled) setError(LOAD_ERROR);
      });
    return () => {
      cancelled = true;
    };
  }, [previewId, refresh, localReload]);

  // Tick every 1 second when any active vault or next Monday interest payout is under 1 hour away,
  // otherwise every 15 seconds so days/hours/minutes stay crisp without waking CPU.
  const needsFastTick = useMemo(() => {
    const vaultSoon =
      data?.active.some((cd) => {
        const rem = cd.maturesAt - nowSec;
        return rem > 0 && rem <= 3600;
      }) ?? false;
    const payoutSoon =
      savings !== null &&
      savings.projectedInterestCents > 0 &&
      savings.nextPayoutAt - nowSec > 0 &&
      savings.nextPayoutAt - nowSec <= 3600;
    return vaultSoon || payoutSoon;
  }, [data, savings, nowSec]);

  useEffect(() => {
    if (!data && !savings) return;
    const hasCountdown =
      (data?.active.length ?? 0) > 0 || (savings?.projectedInterestCents ?? 0) > 0;
    if (!hasCountdown) return;
    const intervalMs = needsFastTick ? 1000 : 15_000;
    const id = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000) + clockOffsetSec);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [data, savings, needsFastTick, clockOffsetSec]);

  const handleRedeemSavingsInterest = () => {
    if (redeemingInterest) return;
    setRedeemingInterest(true);
    setError(null);
    redeemSavingsInterest(previewId)
      .then((res) => {
        playSound(RANDOM_SOUND);
        const weeksLabel = res.weeksCount === 1 ? '1 week' : `${res.weeksCount} weeks`;
        setSavingsBanner(
          `Redeemed ${formatDollars(res.redeemedCents)} in weekly interest (${weeksLabel}) straight into your Savings!`,
        );
        setLocalReload((n) => n + 1);
        onChanged();
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.code === 'nothing_to_redeem') {
          setError('Your weekly interest was already redeemed.');
        } else {
          setError('Could not redeem your interest right now. Try again.');
        }
        setLocalReload((n) => n + 1);
      })
      .finally(() => setRedeemingInterest(false));
  };

  const handleConfirmCancel = () => {
    if (!confirmCancel || cancellingId !== null) return;
    const target = confirmCancel;
    setCancellingId(target.id);
    setError(null);
    setJustRedeemed(null);
    cancelInvestment(target.id, previewId)
      .then((res) => {
        setConfirmCancel(null);
        setCancelPhrase('');
        setJustCancelledCents(res.principalCents);
        setLocalReload((n) => n + 1);
        onChanged();
      })
      .catch((e: unknown) => {
        setConfirmCancel(null);
        setCancelPhrase('');
        setError(cancelErrorMessage(e));
        setLocalReload((n) => n + 1);
      })
      .finally(() => setCancellingId(null));
  };

  const handleGoalComplete = useCallback(async () => {
    if (!goalData?.goal) return;
    try {
      await apiCompleteGoal(goalData.goal.id, previewId);
      playSound(RANDOM_SOUND);
      setGoalBanner('Goal completed! 🎉');
      setLocalReload((n) => n + 1);
      onChanged();
    } catch {
      setError('Could not complete the goal. Try again.');
    }
  }, [goalData, previewId, onChanged]);

  const handleGoalCancel = useCallback(async () => {
    if (!goalData?.goal) return;
    try {
      await apiCancelGoal(goalData.goal.id, previewId);
      setConfirmCancelGoal(false);
      setGoalBanner('Goal cancelled.');
      setLocalReload((n) => n + 1);
      onChanged();
    } catch {
      setConfirmCancelGoal(false);
      setError('Could not cancel the goal. Try again.');
    }
  }, [goalData, previewId, onChanged]);

  const active = data?.active ?? [];
  const maturedVaultsCount = active.filter((cd) => cd.matured || cd.maturesAt - nowSec <= 0).length;
  const savingsSwitchLabel =
    savings && savings.unclaimedInterestCents > 0
      ? `Savings (+${formatDollars(savings.unclaimedInterestCents)})`
      : 'Savings';
  const vaultsSwitchLabel =
    maturedVaultsCount > 0 ? `Time vaults (${maturedVaultsCount})` : 'Time vaults';
  const goalSwitchLabel = goalData?.goal ? 'Goal' : 'Goal';

  const cancelProgressPct = confirmCancel
    ? investmentProgressPct(confirmCancel.createdAt, confirmCancel.maturesAt, nowSec)
    : 0;
  const cancelPhraseReady = cancelPhrase.trim().toUpperCase() === 'CANCEL';

  const availableCents = savings?.availableCents ?? data?.availableCents ?? 0;
  const savingsCents = savings?.savingsCents ?? data?.savingsCents ?? 0;
  const autoSave: AutoSaveConfig = savings?.autoSave ?? { mode: 'off', value: 0 };

  return (
    <section className="invest-section">
      <ContentSwitcher
        className="invest-switcher"
        size="md"
        selectedIndex={SUB_PANES.indexOf(pane)}
        onChange={({ index }) => setPane(SUB_PANES[index ?? 0] ?? 'savings')}
      >
        <Switch name="savings" text={savingsSwitchLabel} />
        <Switch name="vaults" text={vaultsSwitchLabel} />
        <Switch name="goal" text={goalSwitchLabel} />
      </ContentSwitcher>

      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

      {goalBanner && (
        <InlineNotification
          className="offline-notice"
          kind="success"
          lowContrast
          title={goalBanner}
          onClose={() => {
            setGoalBanner(null);
            return false;
          }}
        />
      )}

      {data === null && savings === null && !error && (
        <InlineLoading description="Loading investments" />
      )}

      {pane === 'savings' && savings && (
        <>
          {savingsBanner && (
            <InlineNotification
              className="offline-notice"
              kind="success"
              lowContrast
              title={savingsBanner}
              onClose={() => {
                setSavingsBanner(null);
                return false;
              }}
            />
          )}

          <div className="invest-summary-strip">
            <Tile className="invest-stat-tile">
              <div className="invest-stat-label">Savings balance</div>
              <div className="invest-stat-value">{formatDollars(savings.savingsCents)}</div>
              <div className="invest-stat-sub">
                Earns 1% every completed Mon–Sun week (up to{' '}
                {formatDollars(savings.interestCapCents)})
              </div>
            </Tile>
            <Tile className="invest-stat-tile">
              <div className="invest-stat-label">Interest earned so far</div>
              <div className="invest-stat-value">
                {formatDollars(savings.lifetimeInterestCents)}
              </div>
              <div className="invest-stat-sub">Compounds inside Savings each time you redeem</div>
            </Tile>
          </div>

          <div className="savings-actions-row">
            <Button
              kind="primary"
              size="md"
              renderIcon={ArrowDown}
              disabled={savings.availableCents === 0}
              onClick={() => setTransferMode('deposit')}
            >
              Deposit
            </Button>
            <Button
              kind="tertiary"
              size="md"
              renderIcon={ArrowUp}
              disabled={savings.savingsCents === 0}
              onClick={() => setTransferMode('withdraw')}
            >
              Withdraw
            </Button>
          </div>

          {savings.unclaimedInterestCents > 0 && (
            <Tile className="savings-claim-banner" role="status">
              <div className="invest-redeemed-copy">
                <strong>
                  {formatDollars(savings.unclaimedInterestCents)} in weekly interest is ready!
                </strong>
                <span>
                  Earned across {savings.unclaimedWeeksCount}{' '}
                  {savings.unclaimedWeeksCount === 1 ? 'completed week' : 'completed weeks'}. Tap
                  below to add it straight into your Savings so it earns even more next week.
                </span>
              </div>
              <div className="invest-redeemed-actions">
                <Button
                  kind="primary"
                  size="md"
                  renderIcon={Gift}
                  disabled={redeemingInterest}
                  onClick={handleRedeemSavingsInterest}
                >
                  {redeemingInterest
                    ? 'Redeeming...'
                    : `Redeem ${formatDollars(savings.unclaimedInterestCents)} interest`}
                </Button>
              </div>
            </Tile>
          )}

          <Tile className="savings-interest-tile">
            <div className="savings-interest-head">
              <h2>This week&apos;s interest tracker</h2>
              <Tag size="sm" type="teal">
                1% / week
              </Tag>
            </div>
            <div className="savings-interest-grid">
              <div>
                <span className="invest-amount-label">Projected Monday payout</span>
                <strong>+{formatDollars(savings.projectedInterestCents)}</strong>
              </div>
              <div>
                <span className="invest-amount-label">Next payout window</span>
                <strong>{formatCountdown(Math.max(0, savings.nextPayoutAt - nowSec))}</strong>
              </div>
            </div>
            {savings.savingsCents > savings.interestCapCents && (
              <p className="chore-meta">
                Interest applies to up to {formatDollars(savings.interestCapCents)} ($5.00/week
                max). Your full {formatDollars(savings.savingsCents)} stays safely saved.
              </p>
            )}
            <p className="chore-meta">
              {savings.projectedInterestCents > 0
                ? `Keep your ${formatDollars(savings.savingsCents)} in Savings through Sunday night to unlock +${formatDollars(savings.projectedInterestCents)} on Monday at 12:00 AM ET (1% of your Mon–Sun average balance).`
                : savings.savingsCents > 0
                  ? 'Your balance starts earning right away! Your Mon–Sun average is still under $1.00 this week — deposit more or keep saving into next week to unlock interest on Monday.'
                  : 'Deposit into Savings anytime — money starts earning 1% per week right away based on your Mon–Sun average balance (up to $500.00).'}
            </p>
          </Tile>

          <Tile className="savings-interest-tile">
            <div className="savings-interest-head">
              <h2>Auto-save</h2>
              <Tag size="sm" type={autoSave.mode === 'off' ? 'gray' : 'green'}>
                {autoSave.mode === 'off'
                  ? 'Off'
                  : autoSave.mode === 'percent'
                    ? `${autoSave.value}% of earnings`
                    : `Keep ${formatDollars(autoSave.value)}`}
              </Tag>
            </div>
            <p className="chore-meta">{describeAutoSave(autoSave)}</p>
            <div className="savings-autosave-actions">
              <Button
                kind="tertiary"
                size="sm"
                renderIcon={SettingsAdjust}
                onClick={() => setEditingAutoSave(true)}
              >
                {autoSave.mode === 'off' ? 'Set up auto-save' : 'Edit auto-save'}
              </Button>
            </div>
          </Tile>

          {onAskAssistant && (
            <div className="invest-help-row">
              <Link
                href="#ask-savings"
                renderIcon={Help}
                onClick={(e) => {
                  e.preventDefault();
                  onAskAssistant(SAVINGS_EXPLAINER_PROMPT);
                }}
              >
                Questions about how Savings works?
              </Link>
            </div>
          )}

          {savings.recentActivity.length === 0 ? (
            <Tile className="invest-empty">
              <PiggyBank size={32} aria-hidden="true" />
              <h2>Start growing your Savings</h2>
              <p>
                Move any amount from Spendable into Savings whenever you want — no parent approval
                and no lock-in. Money starts earning 1% per week right away based on your Mon–Sun
                average balance!
              </p>
              <Button
                kind="primary"
                size="md"
                disabled={savings.availableCents === 0}
                onClick={() => setTransferMode('deposit')}
              >
                Make your first deposit
              </Button>
            </Tile>
          ) : (
            <Tile className="savings-activity-tile">
              <div className="savings-interest-head">
                <h2>Recent Savings activity</h2>
                <span className="chore-meta">Newest first</span>
              </div>
              <div className="invest-insight-list">
                {savings.recentActivity.map((item) => (
                  <div key={item.id} className="invest-insight-row">
                    <div className="invest-insight-copy">
                      <div className="invest-insight-title">{savingsActivityLabel(item)}</div>
                      <div className="chore-meta">{formatDateTime(item.createdAt)}</div>
                    </div>
                    <Tag size="sm" type={item.deltaCents >= 0 ? 'green' : 'gray'}>
                      {formatSignedDollars(item.deltaCents)}
                    </Tag>
                  </div>
                ))}
              </div>
            </Tile>
          )}
        </>
      )}

      {pane === 'vaults' && data && (
        <>
          {justRedeemed && (
            <Tile className="invest-redeemed-banner" role="status">
              <div className="invest-redeemed-copy">
                <strong>
                  Redeemed {formatDollars(justRedeemed.maturityCents)} to{' '}
                  {justRedeemed.destination === 'savings' ? 'Savings' : 'Spendable'}!
                </strong>
                <span>
                  You got your {formatDollars(justRedeemed.principalCents)} back plus a{' '}
                  {formatDollars(justRedeemed.bonusCents)} bonus. Want to roll your{' '}
                  {formatDollars(justRedeemed.principalCents)} principal into a new Time Vault?
                </span>
              </div>
              <div className="invest-redeemed-actions">
                <Button
                  kind="primary"
                  size="sm"
                  renderIcon={Renew}
                  disabled={
                    (justRedeemed.destination === 'savings' ? savingsCents : availableCents) <
                    justRedeemed.principalCents
                  }
                  onClick={() =>
                    setBuyModalPreset({
                      principalCents: justRedeemed.principalCents,
                      durationDays: justRedeemed.durationDays,
                      source: justRedeemed.destination,
                    })
                  }
                >
                  Re-invest {formatDollars(justRedeemed.principalCents)}
                </Button>
                <Button kind="ghost" size="sm" onClick={() => setJustRedeemed(null)}>
                  Dismiss
                </Button>
              </div>
            </Tile>
          )}

          {justCancelledCents !== null && (
            <InlineNotification
              className="offline-notice"
              kind="info"
              lowContrast
              title={`Time Vault cancelled. ${formatDollars(justCancelledCents)} returned to your Spendable balance.`}
              onClose={() => {
                setJustCancelledCents(null);
                return false;
              }}
            />
          )}

          <div className="invest-summary-strip">
            <Tile className="invest-stat-tile">
              <div className="invest-stat-label">Currently investing</div>
              <div className="invest-stat-value">{formatDollars(data.investingCents)}</div>
              <div className="invest-stat-sub">
                {active.length} of {data.maxActive} active Time Vaults
              </div>
            </Tile>
            <Tile className="invest-stat-tile">
              <div className="invest-stat-label">Bonus earned so far</div>
              <div className="invest-stat-value">{formatDollars(data.lifetimeBonusCents)}</div>
              <div className="invest-stat-sub">Free money earned from patience</div>
            </Tile>
          </div>

          {active.length > 0 && (
            <div className="savings-actions-row">
              <Button
                kind="primary"
                size="md"
                renderIcon={Add}
                disabled={active.length >= data.maxActive}
                onClick={() => setBuyModalPreset({})}
              >
                Open a Time Vault
              </Button>
            </div>
          )}

          <Tile className="savings-interest-tile">
            <div className="savings-interest-head">
              <h2>Auto-save</h2>
              <Tag size="sm" type={autoSave.mode === 'off' ? 'gray' : 'green'}>
                {autoSave.mode === 'off'
                  ? 'Off'
                  : autoSave.mode === 'percent'
                    ? `${autoSave.value}% of earnings`
                    : `Keep ${formatDollars(autoSave.value)}`}
              </Tag>
            </div>
            <p className="chore-meta">{describeAutoSave(autoSave)}</p>
            <div className="savings-autosave-actions">
              <Button
                kind="tertiary"
                size="sm"
                renderIcon={SettingsAdjust}
                onClick={() => setEditingAutoSave(true)}
              >
                {autoSave.mode === 'off' ? 'Set up auto-save' : 'Edit auto-save'}
              </Button>
            </div>
          </Tile>

          {onAskAssistant && (
            <div className="invest-help-row">
              <Link
                href="#ask-investing"
                renderIcon={Help}
                onClick={(e) => {
                  e.preventDefault();
                  onAskAssistant(INVESTMENT_EXPLAINER_PROMPT);
                }}
              >
                Questions about how Time Vaults work?
              </Link>
            </div>
          )}

          {active.length === 0 ? (
            <Tile className="invest-empty">
              <PiggyBank size={32} aria-hidden="true" />
              <h2>No active Time Vaults yet</h2>
              <p>
                Put $5, $10, $20, or $50 from Spendable or Savings into a Time Vault for 14, 30, or
                90 days and get a guaranteed bonus when it matures.
              </p>
              <Button kind="primary" size="md" onClick={() => setBuyModalPreset({})}>
                Open a Time Vault
              </Button>
            </Tile>
          ) : (
            <div className="card-list">
              {active.map((cd) => {
                const remainingSec = cd.maturesAt - nowSec;
                const isMatured = cd.matured || remainingSec <= 0;
                const pct = investmentProgressPct(cd.createdAt, cd.maturesAt, nowSec);

                return (
                  <Card
                    key={cd.id}
                    className={isMatured ? 'invest-card invest-card-ready' : 'invest-card'}
                  >
                    <Card.Header>
                      <Card.Title description={`${cd.durationDays}-day Time Vault`}>
                        {formatDollars(cd.principalCents)} &rarr; {formatDollars(cd.maturityCents)}
                      </Card.Title>
                    </Card.Header>
                    <Card.Body>
                      <div className="card-meta">
                        <Tag size="sm" type="green">
                          +{formatDollars(cd.bonusCents)} (+{cd.bonusBps / 100}%)
                        </Tag>
                        {isMatured ? (
                          <Tag size="sm" type="teal">
                            Ready to redeem!
                          </Tag>
                        ) : (
                          <Tag size="sm" type="blue" renderIcon={Time}>
                            {formatCountdown(remainingSec)}
                          </Tag>
                        )}
                        {cd.isGift && (
                          <Tag size="sm" type="purple" renderIcon={Gift}>
                            Gift
                          </Tag>
                        )}
                        {!cd.isGift && cd.fundingSource === 'savings' && (
                          <Tag size="sm" type="gray">
                            From Savings
                          </Tag>
                        )}
                      </div>

                      {cd.isGift && cd.giftNote && (
                        <p className="chore-meta">&ldquo;{cd.giftNote}&rdquo;</p>
                      )}

                      <div className="invest-card-amounts">
                        <div>
                          <span className="invest-amount-label">
                            {cd.isGift ? 'Gifted' : 'Invested'}
                          </span>
                          <strong>{formatDollars(cd.principalCents)}</strong>
                        </div>
                        <div>
                          <span className="invest-amount-label">At maturity</span>
                          <strong>{formatDollars(cd.maturityCents)}</strong>
                        </div>
                      </div>

                      <ProgressBar
                        className="invest-progress"
                        label={isMatured ? 'Matured' : `${pct}% of the way there`}
                        helperText={
                          isMatured
                            ? `Matured ${formatMaturityDateTime(cd.maturesAt)}`
                            : `Matures ${formatMaturityDateTime(cd.maturesAt)}`
                        }
                        value={isMatured ? 100 : pct}
                        max={100}
                        status={isMatured ? 'finished' : 'active'}
                        size="small"
                      />
                    </Card.Body>
                    <Card.Footer>
                      <Card.Action>
                        <Button
                          kind="primary"
                          size="lg"
                          disabled={!isMatured}
                          onClick={() => {
                            setError(null);
                            setJustCancelledCents(null);
                            setRedeemTarget(cd);
                          }}
                        >
                          {isMatured ? `Redeem ${formatDollars(cd.maturityCents)}` : 'Redeem'}
                        </Button>
                      </Card.Action>
                      {!isMatured && !cd.isGift && (
                        <Card.Action>
                          <Button
                            kind="ghost"
                            size="lg"
                            disabled={cancellingId === cd.id}
                            onClick={() => {
                              setCancelPhrase('');
                              setConfirmCancel(cd);
                            }}
                          >
                            Cancel
                          </Button>
                        </Card.Action>
                      )}
                    </Card.Footer>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {pane === 'goal' && goalData && (
        <GoalPane
          data={goalData}
          theme={theme}
          onSetGoal={() => setShowingGoalSet(true)}
          onCancelGoal={() => setConfirmCancelGoal(true)}
          onCompleteGoal={handleGoalComplete}
        />
      )}

      {showingGoalSet && goalData && (
        <GoalSetDialog
          existingGoal={goalData.goal ?? undefined}
          countedCents={goalData.countedCents}
          preview={preview}
          plannerInputs={goalData.plannerInputs ?? undefined}
          onClose={() => setShowingGoalSet(false)}
          onDone={() => {
            setShowingGoalSet(false);
            setLocalReload((n) => n + 1);
          }}
        />
      )}

      <Modal
        open={confirmCancelGoal}
        danger
        size="sm"
        modalHeading="Cancel your savings goal?"
        primaryButtonText="Yes, cancel goal"
        secondaryButtonText="Keep going"
        onRequestClose={() => setConfirmCancelGoal(false)}
        onRequestSubmit={handleGoalCancel}
      >
        <p>Your progress is not lost — you can always set a new goal later.</p>
      </Modal>

      {editingAutoSave && savings && (
        <AutoSaveModal
          current={autoSave}
          availableCents={savings.availableCents}
          preview={preview}
          onClose={() => setEditingAutoSave(false)}
          onDone={(next) => {
            setEditingAutoSave(false);
            setSavingsBanner(
              next.mode === 'off'
                ? 'Auto-save turned off.'
                : next.mode === 'percent'
                  ? `Auto-save active: ${next.value}% of approved earnings will move to Savings.`
                  : `Auto-save active: extra earnings above ${formatDollars(next.value)} Spendable will move to Savings.`,
            );
            setLocalReload((n) => n + 1);
            onChanged();
          }}
        />
      )}

      {transferMode && savings && (
        <SavingsTransferModal
          mode={transferMode}
          availableCents={savings.availableCents}
          savingsCents={savings.savingsCents}
          currentWeekAvgCents={savings.currentWeekAvgCents}
          currentWeekStart={savings.currentWeekStart}
          nextPayoutAt={savings.nextPayoutAt}
          nowSec={nowSec}
          preview={preview}
          onClose={() => setTransferMode(null)}
          onDone={(res) => {
            setTransferMode(null);
            setSavingsBanner(
              transferMode === 'deposit'
                ? `Deposited ${formatDollars(res.amountCents)} into Savings.`
                : `Withdrew ${formatDollars(res.amountCents)} back to Spendable.`,
            );
            setLocalReload((n) => n + 1);
            onChanged();
          }}
        />
      )}

      {redeemTarget && (
        <RedeemInvestmentModal
          cd={redeemTarget}
          availableCents={availableCents}
          savingsCents={savingsCents}
          preview={preview}
          onClose={() => setRedeemTarget(null)}
          onDone={(res) => {
            playSound(RANDOM_SOUND);
            setRedeemTarget(null);
            setJustRedeemed(res);
            setLocalReload((n) => n + 1);
            onChanged();
          }}
        />
      )}

      {buyModalPreset && data && (
        <BuyInvestmentModal
          availableCents={availableCents}
          savingsCents={savingsCents}
          activeCount={active.length}
          preview={preview}
          initialPrincipalCents={buyModalPreset.principalCents}
          initialDurationDays={buyModalPreset.durationDays}
          initialSource={buyModalPreset.source}
          onClose={() => setBuyModalPreset(null)}
          onDone={() => {
            setBuyModalPreset(null);
            setJustRedeemed(null);
            setPane('vaults');
            setLocalReload((n) => n + 1);
            onChanged();
          }}
        />
      )}

      <Modal
        open={confirmCancel !== null}
        danger
        size="sm"
        modalHeading="Cancel this Time Vault early?"
        primaryButtonText={cancellingId !== null ? 'Cancelling...' : 'Cancel Time Vault'}
        primaryButtonDisabled={!cancelPhraseReady || cancellingId !== null}
        secondaryButtonText="Keep investing"
        onRequestClose={() => {
          if (cancellingId === null) {
            setConfirmCancel(null);
            setCancelPhrase('');
          }
        }}
        onRequestSubmit={handleConfirmCancel}
      >
        {confirmCancel && (
          <div className="invest-cancel-modal">
            <p>
              You are already <strong>{cancelProgressPct}%</strong> of the way to your{' '}
              <strong>+{formatDollars(confirmCancel.bonusCents)}</strong> bonus!
            </p>
            <p className="invest-cancel-loss">
              If you cancel early, you get your original{' '}
              <strong>{formatDollars(confirmCancel.principalCents)}</strong> back to your Spendable
              balance right away, but you will lose{' '}
              <strong>{formatDollars(confirmCancel.bonusCents)}</strong> in free bonus money.
            </p>
            <TextInput
              id="invest-cancel-confirm"
              labelText="Type CANCEL to confirm"
              placeholder="CANCEL"
              value={cancelPhrase}
              onChange={(e) => setCancelPhrase(e.target.value)}
            />
          </div>
        )}
      </Modal>
    </section>
  );
}
