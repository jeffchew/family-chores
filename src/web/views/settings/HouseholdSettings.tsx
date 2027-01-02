// Family-wide switches, parents only. Permanent. Shown on the App settings page (the old Household tab).
// Today there is one: whether kid-to-kid transfers skip parent approval (ADR 0021).
// Run by: AppSettings.tsx for parents. The Worker enforces the role as well (requireRole).

import { useEffect, useState } from 'react';
import { InlineLoading, InlineNotification, Toggle } from '@carbon/react';
import { api } from '../../api';

/** Loads GET /api/admin/settings and saves a change with PATCH /api/admin/settings. */
export function HouseholdSettings() {
  // null until loaded.
  const [autoApprove, setAutoApprove] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ autoApproveTransfers: boolean }>('GET', '/api/admin/settings').then(
      (data) => {
        if (!cancelled) setAutoApprove(data.autoApproveTransfers);
      },
      () => {
        if (!cancelled) setError('Could not load settings. Try again.');
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Saves the switch. The toggle only moves once the Worker has answered.
  async function change(checked: boolean) {
    setError(null);
    try {
      const data = await api<{ autoApproveTransfers: boolean }>('PATCH', '/api/admin/settings', {
        autoApproveTransfers: checked,
      });
      setAutoApprove(data.autoApproveTransfers);
    } catch {
      setError('Could not save that change. Try again.');
    }
  }

  return (
    <section>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
      {autoApprove === null && !error && <InlineLoading description="Loading settings" />}
      {autoApprove !== null && (
        <>
          <Toggle
            id="auto-approve-transfers"
            labelText="Kid-to-kid transfers without approval"
            labelA="Off"
            labelB="On"
            toggled={autoApprove}
            onToggle={(checked) => void change(checked)}
          />
          <p className="chore-meta">
            {autoApprove
              ? 'When a kid sends money to another kid, it moves right away. You are not asked to approve it.'
              : 'When a kid sends money to another kid, you approve it first. The amount is held until you decide.'}
          </p>
        </>
      )}
    </section>
  );
}
