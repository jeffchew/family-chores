// The kids a parent can preview, plus the hook that loads them. Permanent. "View as <name>" opens a
// read-only preview of that kid's screens (ADR 0007). The links themselves live in the profile
// menu (ProfileMenu.tsx, ADR 0025); this file only knows who can be previewed.
// Why it exists: parents want to see what their kids see. It is a preview, not a sign-in as the
// kid: the session stays the parent's, so nothing here can act on a kid's behalf.
// Run by: App.tsx for the parent role. Loads GET /api/admin/people (itself parent-only on the
// Worker) and keeps only active kids.

import { useEffect, useState } from 'react';
import { api, type Person } from '../../api';

/** A kid the parent can preview: what the banner, the avatar and the requests need. */
export interface PreviewKid {
  id: number;
  displayName: string;
  avatarVersion: number | null;
}

/**
 * The active kids, or an empty list for a kid or while loading. `reloadKey` makes the list load
 * again, for example after a parent changes a kid's picture.
 */
export function useActiveKids(enabled: boolean, reloadKey: unknown): PreviewKid[] {
  const [kids, setKids] = useState<PreviewKid[]>([]);

  useEffect(() => {
    if (!enabled) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setKids([]);
      return;
    }
    // Set when the hook is turned off or reloaded, so a slow older answer is ignored.
    let cancelled = false;
    // A failure just hides the "View as" links. The preview is a convenience, not something to block on.
    api<{ people: Person[] }>('GET', '/api/admin/people')
      .then((data) => {
        if (cancelled) return;
        setKids(
          data.people
            .filter((p) => p.role === 'kid' && p.active)
            .map((p) => ({ id: p.id, displayName: p.displayName, avatarVersion: p.avatarVersion })),
        );
      })
      .catch(() => {
        if (!cancelled) setKids([]);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, reloadKey]);

  return kids;
}
