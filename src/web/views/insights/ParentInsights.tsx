// Parent-only unified Insights shell (ADR 0031). Permanent.
//
// Why this exists: combines household Chores & money analytics, Investments, Streaks & badges, and
// Chat insights behind one header entry point, keeping the side nav focused on management tasks.
// Why secondary tabs are lazy-loaded: ParentInsights itself is lazy-loaded in App.tsx, and
// lazy-loading the non-default tabs keeps initial Insights opens lean.
import { lazy, Suspense, useState } from 'react';
import { InlineLoading, Tab, TabList, TabPanel, TabPanels, Tabs } from '@carbon/react';
import type { AppCarbonTheme } from '../../components/EChart';
import { ParentHouseholdTab } from './ParentHouseholdTab';

const ParentInvestmentInsightsTab = lazy(() =>
  import('./InvestmentInsights').then((m) => ({ default: m.ParentInvestmentInsightsTab })),
);
const ParentAchievementsTab = lazy(() =>
  import('../achievements/AchievementsSection').then((m) => ({ default: m.ParentAchievementsTab })),
);
const ChatInsights = lazy(() =>
  import('./ChatInsights').then((m) => ({ default: m.ChatInsights })),
);

/**
 * Parent-only Insights view with four tabs: Chores & money (default), Investments, Streaks &
 * badges, and Chat.
 */
export function ParentInsights({ theme, offline }: { theme: AppCarbonTheme; offline: boolean }) {
  const [tabIndex, setTabIndex] = useState(0);

  return (
    <section className="insights-page">
      <div className="page-head">
        <h1>Insights</h1>
      </div>

      <Tabs selectedIndex={tabIndex} onChange={({ selectedIndex }) => setTabIndex(selectedIndex)}>
        <TabList aria-label="Insights sections" contained>
          <Tab>Chores &amp; money</Tab>
          <Tab>Investments</Tab>
          <Tab>Streaks &amp; badges</Tab>
          <Tab>Chat</Tab>
        </TabList>
        <TabPanels>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 0 ? <ParentHouseholdTab theme={theme} offline={offline} /> : null}
          </TabPanel>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 1 ? (
              <Suspense fallback={<InlineLoading description="Loading investments" />}>
                <ParentInvestmentInsightsTab theme={theme} offline={offline} />
              </Suspense>
            ) : null}
          </TabPanel>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 2 ? (
              <Suspense fallback={<InlineLoading description="Loading streaks and badges" />}>
                <ParentAchievementsTab offline={offline} />
              </Suspense>
            ) : null}
          </TabPanel>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 3 ? (
              <Suspense fallback={<InlineLoading description="Loading chat insights" />}>
                <ChatInsights theme={theme} offline={offline} embedded />
              </Suspense>
            ) : null}
          </TabPanel>
        </TabPanels>
      </Tabs>
    </section>
  );
}
