// Round profile picture. Permanent. Shows the person's image, or their initials when they have none.
// Why it exists: the picture appears in the profile menu, beside the balance on Home, on the My
// settings page and on People cards (ADR 0026), and they must all look and fall back the same way.
// Run by: those views. The image URL comes from avatarUrl() in api.ts, which includes the version,
// so a changed picture loads at once while an unchanged one comes from the browser's cache.

import { useState } from 'react';
import { avatarUrl } from '../api';

// Sizes in the stylesheet (.avatar-size-sm and so on).
export type AvatarSize = 'sm' | 'md' | 'lg' | 'xl';

/** First letters of up to two words of the name, in capitals. "Maya" is "M", "Mary Ann" is "MA". */
export function initials(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('');
  return letters.toUpperCase();
}

/**
 * `own` says the picture belongs to the signed-in person, so it is read from /api/me/avatar.
 * `profile` reads an active kid's picture from /api/profiles/:id/avatar (for household kid
 * profiles, ADR 0046). Otherwise it reads through the parent-only /api/admin/people/:id/avatar.
 */
export function Avatar({
  person,
  own = false,
  profile = false,
  size = 'md',
}: {
  person: { id: number; displayName: string; avatarVersion: number | null };
  own?: boolean;
  profile?: boolean;
  size?: AvatarSize;
}) {
  const url = avatarUrl(person, own, profile);
  // The URL that failed to load, so a broken or offline image falls back to initials instead of
  // showing the browser's broken-image icon. Keyed by URL so a new picture gets a fresh try.
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = url !== null && failed !== url;
  return (
    <span className={`avatar avatar-size-${size}`}>
      {showImage ? (
        // The name is announced by the surrounding text, so the image itself is decorative.
        <img className="avatar-image" src={url} alt="" onError={() => setFailed(url)} />
      ) : (
        // The letters are drawn by CSS from data-initials, not written as text. Inside a button
        // (the profile menu) visible text has to appear in the button's name (WCAG 2.5.3, axe rule
        // label-content-name-mismatch), and the name there is "Profile menu", not the letters.
        <span
          className="avatar-initials"
          aria-hidden="true"
          data-initials={initials(person.displayName)}
        />
      )}
    </span>
  );
}
