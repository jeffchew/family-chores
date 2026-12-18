# ADR 0015: Light, system and dark theme switcher

Status: accepted, 2026-11-30. Placement amended by [ADR 0016](0016-home-screen.md): the switcher
moved from the header to the bottom of the side navigation. Amended again by
[ADR 0025](0025-profile-menu-and-navigation.md): it now sits in the profile menu in the header, and
the "Signed in as" line is replaced by the person at the top of that menu.

## Context

The app has always been dark (Carbon `g100`). The owner wants each person to pick light or dark,
using the Carbon Labs theme switcher. The header also showed the signed-in name, which crowded a
phone screen.

## Decision

- **Theme switcher.** `@carbon-labs/react-theme-settings` (pinned at 0.30.0) provides
  `ThemeSettings`, `ThemeSwitcher` and `useThemeSetting`. The default variant sits at the top
  right of the header with three icon switches: light, system, dark. Its legend ("Theme") is
  visually hidden but still read by a screen reader.
- **Themes.** The pair is `g10/g100`: light is Carbon `g10`, dark is `g100`. System follows the
  phone and changes live when the phone does.
- **Default and storage.** A first visit is dark, as the app always looked. The choice is kept in
  `localStorage` on that device and is not sent to the server, so each phone can differ.
- **Browser chrome.** The `theme-color` meta tag is updated to match, so a light page does not sit
  under a dark address bar. The PWA manifest colours stay dark: a manifest is static, and they only
  affect the install splash.
- **Signed-in name.** It moves from the header to a "Signed in as <name>" line at the bottom of
  the side navigation, as plain text.
- **Install.** The package has a `postinstall` that runs IBM telemetry. Local installs use
  `npm install --ignore-scripts` or `IBM_TELEMETRY_DISABLED=true`, and CI sets
  `IBM_TELEMETRY_DISABLED` on its install step, so no usage data is sent.

## Consequences

- One new runtime dependency (and `@carbon-labs/utilities` under it).
- Pages are not given a heading that repeats the switcher: the kid screens' "<name>'s chores" and
  "Rewards" headings were removed in the same change, because the switcher names the screen.
