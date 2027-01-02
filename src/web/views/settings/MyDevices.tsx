// "My devices" view. Permanent. Lists the signed-in person's own sessions so they can sign out
// a lost or shared device (spec section 5).
// Run by: App.tsx for every role.

import { useCallback, useEffect, useState } from 'react';
import { InlineLoading, InlineNotification } from '@carbon/react';
import { api, type Device } from '../../api';
import { DeviceList } from '../../components/DeviceList';

/** Loads GET /api/me/sessions and offers a sign-out per other device. */
export function MyDevices() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [failed, setFailed] = useState(false);

  // Fetches the list. Wrapped in useCallback so it can be reused after a revoke.
  const load = useCallback(async () => {
    try {
      const data = await api<{ sessions: Device[] }>('GET', '/api/me/sessions');
      setDevices(data.sessions);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    // load() is async. The state updates happen after the await, not synchronously in the effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Revoke one device, then reload so the row disappears.
  async function revoke(id: string) {
    try {
      await api('DELETE', `/api/me/sessions/${encodeURIComponent(id)}`);
    } catch {
      setFailed(true);
      return;
    }
    await load();
  }

  return (
    <section>
      {failed && (
        <InlineNotification
          kind="error"
          lowContrast
          hideCloseButton
          title="Could not load or change devices. Try again."
        />
      )}
      {devices === null && !failed ? (
        <InlineLoading description="Loading devices" />
      ) : (
        devices && <DeviceList devices={devices} onRevoke={revoke} />
      )}
    </section>
  );
}
