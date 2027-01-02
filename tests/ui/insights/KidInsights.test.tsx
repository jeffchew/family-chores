// Tests for KidInsights.tsx (ADR 0031, ADR 0036): the kid-facing "My progress" shell.
// The three tabs are stubbed: each has its own test file. What matters here is which tab is
// loaded (and given what), so the stubs just record the props they receive.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KidInsights } from '../../../src/web/views/insights/KidInsights';

const tabProps = vi.hoisted(() => ({
  overview: vi.fn(),
  investments: vi.fn(),
  achievements: vi.fn(),
}));

// The loading test resets the module graph and holds the Achievements module behind this promise
// so it can observe the Suspense fallback without making any other test depend on run order.
const achievementsGate = vi.hoisted(() => ({
  pending: null as Promise<void> | null,
}));

vi.mock('../../../src/web/views/insights/KidOverviewTab', () => ({
  KidOverviewTab: (props: unknown) => {
    tabProps.overview(props);
    return <div>overview tab</div>;
  },
}));
vi.mock('../../../src/web/views/insights/InvestmentInsights', () => ({
  KidInvestmentInsightsTab: (props: unknown) => {
    tabProps.investments(props);
    return <div>investments tab</div>;
  },
}));
vi.mock('../../../src/web/views/achievements/AchievementsSection', async () => {
  if (achievementsGate.pending) await achievementsGate.pending;
  return {
    KidAchievementsTab: (props: unknown) => {
      tabProps.achievements(props);
      return <div>achievements tab</div>;
    },
  };
});

const maya = { id: 7, displayName: 'Maya', avatarVersion: null };

function renderInsights(over: Partial<React.ComponentProps<typeof KidInsights>> = {}) {
  const onBack = vi.fn();
  render(<KidInsights onBack={onBack} theme="g10" offline={false} {...over} />);
  return { onBack };
}

describe('KidInsights', () => {
  beforeEach(() => {
    tabProps.overview.mockClear();
    tabProps.investments.mockClear();
    tabProps.achievements.mockClear();
  });

  it('shows a loading message until the tab has arrived', async () => {
    vi.resetModules();
    let open!: () => void;
    achievementsGate.pending = new Promise<void>((resolve) => {
      open = resolve;
    });
    try {
      const { KidInsights: FreshKidInsights } =
        await import('../../../src/web/views/insights/KidInsights');
      render(<FreshKidInsights onBack={vi.fn()} theme="g10" offline={false} initialTab={2} />);
      expect(screen.getByText('Loading achievements')).toBeTruthy();
      expect(screen.queryByText('achievements tab')).toBeNull();
      open();
      await screen.findByText('achievements tab');
      expect(screen.queryByText('Loading achievements')).toBeNull();
    } finally {
      open();
      achievementsGate.pending = null;
    }
  });

  it('opens on Overview and loads only that tab', async () => {
    renderInsights();
    await screen.findByText('overview tab');
    expect(screen.queryByText('investments tab')).toBeNull();
    expect(screen.queryByText('achievements tab')).toBeNull();
    expect(tabProps.investments).not.toHaveBeenCalled();
    expect(tabProps.achievements).not.toHaveBeenCalled();
  });

  it('opens straight on the tab asked for, without loading Overview', async () => {
    renderInsights({ initialTab: 2 });
    await screen.findByText('achievements tab');
    expect(screen.queryByText('overview tab')).toBeNull();
    expect(tabProps.overview).not.toHaveBeenCalled();
  });

  it('loads the tab that is tapped, and drops the one left behind', async () => {
    renderInsights();
    await screen.findByText('overview tab');
    fireEvent.click(screen.getByRole('tab', { name: 'Investments' }));
    await screen.findByText('investments tab');
    expect(screen.queryByText('overview tab')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Achievements' }));
    await screen.findByText('achievements tab');
    expect(screen.queryByText('investments tab')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    await screen.findByText('overview tab');
  });

  it('hands the signed-in kid’s own data to each tab (no preview id)', async () => {
    renderInsights({ theme: 'g100', offline: true });
    await screen.findByText('overview tab');
    expect(tabProps.overview).toHaveBeenLastCalledWith({
      previewId: undefined,
      theme: 'g100',
      offline: true,
    });
  });

  it('scopes every tab to the kid being previewed', async () => {
    renderInsights({ preview: maya, offline: true });
    await screen.findByText('overview tab');
    expect(tabProps.overview).toHaveBeenLastCalledWith({
      previewId: 7,
      theme: 'g10',
      offline: true,
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Investments' }));
    await screen.findByText('investments tab');
    expect(tabProps.investments).toHaveBeenLastCalledWith({
      preview: maya,
      theme: 'g10',
      offline: true,
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Achievements' }));
    await screen.findByText('achievements tab');
    expect(tabProps.achievements).toHaveBeenLastCalledWith({ previewId: 7, offline: true });
  });

  it('goes back when Back is tapped', async () => {
    const { onBack } = renderInsights();
    await screen.findByText('overview tab');
    fireEvent.click(screen.getByRole('button', { name: /back/i }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  describe('preview banner', () => {
    it('is absent when a kid views their own progress', async () => {
      renderInsights({ onExitPreview: vi.fn() });
      await screen.findByText('overview tab');
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('names the kid being viewed and lets the parent exit', async () => {
      const onExitPreview = vi.fn();
      renderInsights({ preview: maya, onExitPreview });
      await screen.findByText('overview tab');
      expect(screen.getByRole('status').textContent).toContain('Viewing as Maya');
      fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
      await waitFor(() => expect(onExitPreview).toHaveBeenCalledTimes(1));
    });

    it('offers no Exit button when there is nothing to exit to', async () => {
      renderInsights({ preview: maya });
      await screen.findByText('overview tab');
      expect(screen.getByRole('status').textContent).toContain('Viewing as Maya');
      expect(screen.queryByRole('button', { name: 'Exit' })).toBeNull();
    });
  });
});
