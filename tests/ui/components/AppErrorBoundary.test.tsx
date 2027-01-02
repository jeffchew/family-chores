// Tests for AppErrorBoundary.tsx: the recovery screens that stand in for a blank page when a lazy
// chunk fails to load or the app crashes. The service worker helpers are faked, because happy-dom
// has no service worker and the real reload would navigate the page.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDialog } from '../helpers';

const sw = vi.hoisted(() => ({
  checkForWaitingUpdate: vi.fn(),
  reloadWithLatestBuild: vi.fn(),
}));

vi.mock('../../../src/web/offline/swRecovery', () => sw);

import {
  AppErrorBoundary,
  LazyViewErrorBoundary,
} from '../../../src/web/components/AppErrorBoundary';

function Bomb({ explode = true }: { explode?: boolean }) {
  if (explode) throw new Error('chunk failed to load');
  return <p>the page</p>;
}

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

function lazy(props: Partial<React.ComponentProps<typeof LazyViewErrorBoundary>> = {}) {
  const onBack = vi.fn();
  render(
    <LazyViewErrorBoundary
      title="Could not open Chores."
      offlineTitle="Chores needs a connection."
      backLabel="Back to Home"
      onBack={onBack}
      {...props}
    >
      <Bomb />
    </LazyViewErrorBoundary>,
  );
  return { onBack };
}

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  sw.checkForWaitingUpdate.mockReset();
  sw.checkForWaitingUpdate.mockResolvedValue(undefined);
  sw.reloadWithLatestBuild.mockReset();
  sw.reloadWithLatestBuild.mockReturnValue(new Promise(() => {}));
  setOnline(true);
  // React logs every caught render error. They are expected here.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  delete (navigator as { onLine?: boolean }).onLine;
  consoleError.mockRestore();
});

describe('LazyViewErrorBoundary', () => {
  it('shows the page when nothing goes wrong, and no recovery screen', () => {
    render(
      <LazyViewErrorBoundary title="t" offlineTitle="o" backLabel="Back" onBack={vi.fn()}>
        <Bomb explode={false} />
      </LazyViewErrorBoundary>,
    );
    expect(screen.getByText('the page')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reload app' })).toBeNull();
    expect(sw.checkForWaitingUpdate).not.toHaveBeenCalled();
  });

  it('replaces a crashed page with a way to reload and a way back, and looks for a newer build', () => {
    lazy();
    expect(screen.queryByText('the page')).toBeNull();
    expect(screen.getByText('Could not open Chores.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload app' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to Home' })).toBeTruthy();
    expect(sw.checkForWaitingUpdate).toHaveBeenCalledTimes(1);
  });

  it('goes back when the back button is chosen, without reloading', async () => {
    const user = userEvent.setup();
    const { onBack } = lazy();
    await user.click(screen.getByRole('button', { name: 'Back to Home' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(sw.reloadWithLatestBuild).not.toHaveBeenCalled();
  });

  it('reloads once, and shows that it is working, when Reload is chosen', async () => {
    const user = userEvent.setup();
    lazy();
    await user.click(screen.getByRole('button', { name: 'Reload app' }));
    const working = screen.getByRole('button', { name: 'Reloading…' }) as HTMLButtonElement;
    expect(working.disabled).toBe(true);
    await user.click(working);
    expect(sw.reloadWithLatestBuild).toHaveBeenCalledTimes(1);
  });

  it('says a connection is needed, and offers no reload, while offline', () => {
    setOnline(false);
    lazy();
    expect(screen.getByText('Chores needs a connection.')).toBeTruthy();
    expect(screen.queryByText('Could not open Chores.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reload app' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to Home' })).toBeTruthy();
  });

  describe('as an overlay', () => {
    it('opens a dialog with Reload and the back choice, and the back choice leaves', async () => {
      const user = userEvent.setup();
      const { onBack } = lazy({
        overlay: true,
        overlayLabel: 'Chores Assistant',
        backLabel: 'Dismiss',
      });
      const dialog = openDialog() as HTMLElement;
      expect(within(dialog).getByText('Chores Assistant')).toBeTruthy();
      expect(within(dialog).getByText('Could not open Chores.')).toBeTruthy();
      await user.click(within(dialog).getByRole('button', { name: 'Dismiss' }));
      expect(onBack).toHaveBeenCalledTimes(1);
      expect(sw.reloadWithLatestBuild).not.toHaveBeenCalled();
    });

    it('leaves when the dialog is closed from its corner', async () => {
      const user = userEvent.setup();
      const { onBack } = lazy({ overlay: true, overlayLabel: 'Chores Assistant' });
      await user.click(within(openDialog() as HTMLElement).getByLabelText('Close'));
      expect(onBack).toHaveBeenCalledTimes(1);
    });

    it('reloads from the dialog and shows that it is working', async () => {
      const user = userEvent.setup();
      lazy({ overlay: true, overlayLabel: 'Chores Assistant' });
      const dialog = openDialog() as HTMLElement;
      await user.click(within(dialog).getByRole('button', { name: 'Reload app' }));
      expect(sw.reloadWithLatestBuild).toHaveBeenCalledTimes(1);
      const working = within(openDialog() as HTMLElement).getByRole('button', {
        name: 'Reloading…',
      }) as HTMLButtonElement;
      expect(working.disabled).toBe(true);
    });

    it('is only a notice, with no reload, while offline', () => {
      setOnline(false);
      lazy({ overlay: true, overlayLabel: 'Chores Assistant' });
      const dialog = openDialog() as HTMLElement;
      expect(within(dialog).getByText('Chores needs a connection.')).toBeTruthy();
      expect(within(dialog).queryByRole('button', { name: 'Reload app' })).toBeNull();
    });

    it('is titled with the page title when no label is given', () => {
      lazy({ overlay: true });
      expect(
        within(openDialog() as HTMLElement).getAllByText('Could not open Chores.').length,
      ).toBeGreaterThan(0);
    });
  });
});

describe('AppErrorBoundary', () => {
  const root = () => document.querySelector('.app-root') as HTMLElement;

  function crash() {
    return render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
  }

  it('shows the app when nothing goes wrong', () => {
    render(
      <AppErrorBoundary>
        <Bomb explode={false} />
      </AppErrorBoundary>,
    );
    expect(screen.getByText('the page')).toBeTruthy();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('replaces a crashed app with a message and a Reload button, and looks for a newer build', () => {
    crash();
    expect(screen.queryByText('the page')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload app' })).toBeTruthy();
    expect(sw.checkForWaitingUpdate).toHaveBeenCalledTimes(1);
  });

  it('reloads once, and shows that it is working', async () => {
    const user = userEvent.setup();
    crash();
    await user.click(screen.getByRole('button', { name: 'Reload app' }));
    const working = screen.getByRole('button', { name: 'Reloading…' }) as HTMLButtonElement;
    expect(working.disabled).toBe(true);
    await user.click(working);
    expect(sw.reloadWithLatestBuild).toHaveBeenCalledTimes(1);
  });

  describe('which theme the crash screen uses', () => {
    afterEach(() => localStorage.clear());

    it.each([
      ['light', 'cds--g10'],
      ['dark', 'cds--g100'],
    ])('uses the saved %s choice', (saved, expected) => {
      localStorage.setItem('family-chores-theme', saved);
      crash();
      expect(root().classList.contains(expected)).toBe(true);
    });

    it('is dark with no saved choice, because that is the app default', () => {
      crash();
      expect(root().classList.contains('cds--g100')).toBe(true);
    });

    it('follows a light phone when the choice is "system"', () => {
      localStorage.setItem('family-chores-theme', 'system');
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('light') }));
      crash();
      expect(root().classList.contains('cds--g10')).toBe(true);
    });

    it('follows a dark phone when the choice is "system"', () => {
      localStorage.setItem('family-chores-theme', 'system');
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
      crash();
      expect(root().classList.contains('cds--g100')).toBe(true);
    });

    it('is dark when the phone cannot say what it prefers', () => {
      localStorage.setItem('family-chores-theme', 'system');
      vi.stubGlobal('matchMedia', undefined);
      crash();
      expect(root().classList.contains('cds--g100')).toBe(true);
    });

    it('is dark when storage is blocked', () => {
      const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      crash();
      expect(root().classList.contains('cds--g100')).toBe(true);
      get.mockRestore();
    });
  });
});
