// Error boundaries for lazy-loaded views and the app root. Permanent.
//
// Why this exists: lazy views (Assistant, ParentInsights, KidInsights) are excluded from the
// service worker precache so offline installs stay small (ADR 0029, ADR 0031). If a newer deploy
// replaces those hashed chunks while an older build is open, or the device drops offline before
// they load, React throws from Suspense. Catching the error here keeps the app mounted and offers
// a one-tap Reload (activating any waiting service worker) instead of unmounting to a blank screen.

import { Component, useState, type ReactNode } from 'react';
import { Button, InlineNotification, Modal, Stack, Theme } from '@carbon/react';
import { checkForWaitingUpdate, reloadWithLatestBuild } from '../offline/swRecovery';

const THEME_KEY = 'family-chores-theme';

/** Resolves the Carbon theme to paint the root crash screen using the person's saved choice. */
function resolveFallbackTheme(): 'g10' | 'g100' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light') return 'g10';
    if (saved === 'dark') return 'g100';
    if (saved === 'system' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
      return 'g10';
    }
  } catch {
    // Storage or matchMedia unavailable; dark matches the manifest default.
  }
  return 'g100';
}

interface LazyFallbackProps {
  title: string;
  offlineTitle: string;
  backLabel: string;
  onBack: () => void;
  overlay?: boolean;
  overlayLabel?: string;
}

function LazyViewFallback({
  title,
  offlineTitle,
  backLabel,
  onBack,
  overlay = false,
  overlayLabel,
}: LazyFallbackProps) {
  const [reloading, setReloading] = useState(false);
  const offline = !navigator.onLine;

  function handleReload() {
    setReloading(true);
    void reloadWithLatestBuild();
  }

  const notification = (
    <InlineNotification
      kind="warning"
      lowContrast
      hideCloseButton
      title={offline ? offlineTitle : title}
      subtitle={
        offline
          ? 'Connect to the internet and try again.'
          : 'A newer version of the app may be ready, or the connection dropped. Reload to try again.'
      }
    />
  );

  if (overlay) {
    if (offline) {
      return (
        <Modal
          open
          passiveModal
          size="sm"
          modalHeading={overlayLabel ?? title}
          onRequestClose={onBack}
        >
          {notification}
        </Modal>
      );
    }
    return (
      <Modal
        open
        size="sm"
        modalHeading={overlayLabel ?? title}
        primaryButtonText={reloading ? 'Reloading…' : 'Reload app'}
        secondaryButtonText={backLabel}
        primaryButtonDisabled={reloading}
        onRequestClose={onBack}
        onSecondarySubmit={onBack}
        onRequestSubmit={handleReload}
      >
        <div aria-busy={reloading || undefined}>{notification}</div>
      </Modal>
    );
  }

  return (
    <Stack gap={5} className="lazy-fallback-card" aria-busy={reloading || undefined}>
      {notification}
      <div className="lazy-fallback-actions">
        {!offline && (
          <Button kind="primary" size="md" disabled={reloading} onClick={handleReload}>
            {reloading ? 'Reloading…' : 'Reload app'}
          </Button>
        )}
        <Button kind="secondary" size="md" onClick={onBack}>
          {backLabel}
        </Button>
      </div>
    </Stack>
  );
}

export interface LazyViewErrorBoundaryProps {
  title: string;
  offlineTitle: string;
  backLabel: string;
  onBack: () => void;
  overlay?: boolean;
  overlayLabel?: string;
  children: ReactNode;
}

/** Catches lazy-chunk load errors and runtime crashes inside an optional/lazy view. */
export class LazyViewErrorBoundary extends Component<
  LazyViewErrorBoundaryProps,
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(): void {
    void checkForWaitingUpdate();
  }

  render() {
    if (this.state.hasError) {
      return (
        <LazyViewFallback
          title={this.props.title}
          offlineTitle={this.props.offlineTitle}
          backLabel={this.props.backLabel}
          onBack={this.props.onBack}
          overlay={this.props.overlay}
          overlayLabel={this.props.overlayLabel}
        />
      );
    }
    return this.props.children;
  }
}

function AppCrashFallback() {
  const [reloading, setReloading] = useState(false);

  function handleReload() {
    setReloading(true);
    void reloadWithLatestBuild();
  }

  return (
    <Theme theme={resolveFallbackTheme()} className="app-root">
      <main className="app-shell">
        <Stack gap={5} className="app-error-card" aria-busy={reloading || undefined}>
          <h1 className="cds--productive-heading-04">Something went wrong</h1>
          <InlineNotification
            kind="error"
            lowContrast
            hideCloseButton
            title="Family Chores ran into an unexpected error."
            subtitle="Reload to get the latest version and continue."
          />
          <div>
            <Button kind="primary" size="md" disabled={reloading} onClick={handleReload}>
              {reloading ? 'Reloading…' : 'Reload app'}
            </Button>
          </div>
        </Stack>
      </main>
    </Theme>
  );
}

/**
 * Top-level safety net around `<App />`. Prevents any unhandled React error from unmounting the
 * root into a blank screen, and offers one-tap recovery with waiting service worker activation.
 */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(): void {
    void checkForWaitingUpdate();
  }

  render() {
    if (this.state.hasError) {
      return <AppCrashFallback />;
    }
    return this.props.children;
  }
}
