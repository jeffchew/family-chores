// Kid-facing "My progress" Insights shell (ADR 0031). Permanent.
//
// Why this exists: gives kids motivating, age-friendly visibility into their own chore streaks,
// weekly earnings, savings rate, investments, and achievement badges — strictly scoped to the
// signed-in kid (or previewed kid when a parent uses "View as kid", ADR 0003).
// Why tabs are lazy-loaded individually: opening My progress directly on the Achievements tab
// (from Kid Home's banner) neither fetches `/api/me/insights` nor downloads the ECharts bundle.
import { lazy, Suspense, useState } from 'react';
import { ArrowLeft } from '@carbon/icons-react';
import { Button, InlineLoading, Tab, TabList, TabPanel, TabPanels, Tabs } from '@carbon/react';
import type { AppCarbonTheme } from '../../components/EChart';
import type { PreviewKid } from '../../hooks/useActiveKids';

const KidOverviewTab = lazy(() =>
  import('./KidOverviewTab').then((m) => ({ default: m.KidOverviewTab })),
);
const KidInvestmentInsightsTab = lazy(() =>
  import('./InvestmentInsights').then((m) => ({ default: m.KidInvestmentInsightsTab })),
);
const KidAchievementsTab = lazy(() =>
  import('../achievements/AchievementsSection').then((m) => ({ default: m.KidAchievementsTab })),
);

/**
 * Kid-facing "My progress" view (also shown when a parent taps Insights in "View as kid" preview).
 */
export function KidInsights({
  preview,
  onBack,
  onExitPreview,
  onOpenProfile,
  theme,
  offline,
  initialTab = 0,
}: {
  preview?: PreviewKid;
  onBack: () => void;
  onExitPreview?: () => void;
  onOpenProfile?: () => void;
  theme: AppCarbonTheme;
  offline: boolean;
  /** Starting tab index: 0 = Overview, 1 = Investments, 2 = Achievements (ADR 0036). */
  initialTab?: number;
}) {
  const [tabIndex, setTabIndex] = useState(initialTab);
  const previewId = preview?.id;

  return (
    <section className="insights-page">
      {preview && (
        <div className="preview-banner" role="status">
          <span>Viewing as {preview.displayName}</span>
          {onExitPreview && (
            <Button kind="tertiary" size="sm" onClick={onExitPreview}>
              Exit
            </Button>
          )}
        </div>
      )}

      <div className="insights-back-row">
        <Button kind="ghost" size="sm" className="back-button" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          <span>Back</span>
        </Button>
        <h1>My progress</h1>
      </div>

      <Tabs selectedIndex={tabIndex} onChange={({ selectedIndex }) => setTabIndex(selectedIndex)}>
        <TabList aria-label="My progress sections" contained>
          <Tab>Overview</Tab>
          <Tab>Investments</Tab>
          <Tab>Achievements</Tab>
        </TabList>
        <TabPanels>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 0 ? (
              <Suspense fallback={<InlineLoading description="Loading your progress" />}>
                <KidOverviewTab previewId={previewId} theme={theme} offline={offline} />
              </Suspense>
            ) : null}
          </TabPanel>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 1 ? (
              <Suspense fallback={<InlineLoading description="Loading investments" />}>
                <KidInvestmentInsightsTab preview={preview} theme={theme} offline={offline} />
              </Suspense>
            ) : null}
          </TabPanel>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 2 ? (
              <Suspense fallback={<InlineLoading description="Loading achievements" />}>
                <KidAchievementsTab
                  previewId={previewId}
                  offline={offline}
                  onOpenProfile={onOpenProfile}
                />
              </Suspense>
            ) : null}
          </TabPanel>
        </TabPanels>
      </Tabs>
    </section>
  );
}
