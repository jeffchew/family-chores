// One idempotency id per item until its send succeeds. Permanent.
// Why it exists: a kid's "I did it" and "Buy" taps carry a clientId (spec section 6), so a retry
// after a lost answer reuses the same id and the Worker applies the request once. The id is kept
// until the request succeeds or is finally refused, and a fresh tap after that gets a new id.
// MyChores.tsx (keyed by chore id) and Shop.tsx (keyed by reward id) each had their own copy.
// Run by: MyChores.tsx and Shop.tsx.

import { useState } from 'react';

export interface ClientIds {
  /** The id for this key, made on first use and the same on every retry until it is forgotten. */
  get(key: number): string;
  /** Drops the id for this key, so the next tap is a fresh attempt. */
  forget(key: number): void;
  /** Drops every id, for example when the kid moves to another day. */
  clear(): void;
}

function createClientIds(): ClientIds {
  const ids = new Map<number, string>();
  return {
    get(key) {
      let id = ids.get(key);
      if (id === undefined) {
        id = crypto.randomUUID();
        ids.set(key, id);
      }
      return id;
    },
    forget: (key) => void ids.delete(key),
    clear: () => ids.clear(),
  };
}

/** A stable set of clientIds that lives as long as the screen. */
export function useClientIds(): ClientIds {
  const [ids] = useState(createClientIds);
  return ids;
}
