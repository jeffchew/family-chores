// "App settings" page, parents only. Permanent (ADR 0025).
// Why it exists: switches that apply to the whole family. It is the old Household tab, moved to
// its own page and renamed, since "Household" no longer needs saying once the page is called App
// settings. It also carries the API status tag, a deployment smoke test kept from Phase 1.
// Run by: App.tsx, from the side navigation. The Worker enforces the role as well (requireRole).

import { Tag } from '@carbon/react';
import { HouseholdSettings } from './HouseholdSettings';

// Result of the health check made by App.tsx.
export type ApiStatus = 'checking' | 'online' | 'offline';

/** Page heading, the API tag, and the family-wide switches. */
export function AppSettings({ status }: { status: ApiStatus }) {
  return (
    <section>
      <h1>App settings</h1>
      {/* Green only if the Worker and its database both answer. */}
      <Tag className="app-status" type={status === 'online' ? 'green' : 'gray'}>
        API {status}
      </Tag>
      <HouseholdSettings />
    </section>
  );
}
