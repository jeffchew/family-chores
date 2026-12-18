// Turns a User-Agent header into a short device name. Permanent.
//
// Why: parents see a list of signed-in devices and can revoke one (spec section 4). "Android
// Chrome" is far more useful in that list than a 150-character User-Agent string. This is a
// deliberately rough guess for display only. Nothing security-related depends on it.

/**
 * Builds a label such as "Android Chrome" or "Mac Safari".
 *
 * @param userAgent The raw User-Agent header, or null if the client sent none.
 */
export function deviceLabel(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  // Order matters: iPhone user agents also contain "Mac OS", and Chrome's also contain "Safari".
  const os = /Android/i.test(userAgent)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(userAgent)
      ? 'iOS'
      : /Windows/i.test(userAgent)
        ? 'Windows'
        : /Macintosh|Mac OS/i.test(userAgent)
          ? 'Mac'
          : /Linux/i.test(userAgent)
            ? 'Linux'
            : 'Unknown OS';
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\/|CriOS\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'browser';
  return `${os} ${browser}`;
}
