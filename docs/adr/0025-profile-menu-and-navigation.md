# ADR 0025: Profile menu, and a side navigation for parents only

Status: accepted, 2026-11-29. Amends [ADR 0015](0015-theme-switcher.md) and
[ADR 0016](0016-home-screen.md) (where the theme switcher sits), and
[ADR 0007](0007-parent-preview-of-kid-view.md) (where "View as kid" starts).

## Context

The side navigation had grown into a mixed bag. It held the parent's screens, "View as <kid>" links,
Settings, Sign out, the theme switcher and a "Signed in as" line. A kid, who has three switches at
the top of the page instead, still got a hamburger button and a drawer that held only the theme
switcher, Settings and Sign out. The owner asked for the things that belong to one person to move
to a **profile menu**, and for the side navigation to be for managing the household only.

## Decision

### Profile menu

- A round avatar button at the right end of the header opens a popover. It is the same for both
  roles, apart from the last group.
- The popover holds, top to bottom:
  1. The person: avatar, name and role ("Parent" or "Kid"). `/api/me` sends no email, so the role
     is shown instead.
  2. The light / system / dark theme switcher. This moves it from the side navigation (ADR 0016)
     and the "Signed in as" line is replaced by the person line above.
  3. **My settings**, for everyone.
  4. **Sign out**.
  5. A divider, then **View as <kid>** for each active kid. Parents only.
- It is built from Carbon `Popover` and `HeaderGlobalAction` (`src/web/ProfileMenu.tsx`). The Carbon
  Labs `Profile` component was not used: it depends on `@carbon/ibm-products`, which does not work
  with Carbon 2. Outside click and Escape close the popover through `onRequestClose`.
- Choosing an item closes the menu. A kid's id list for "View as" is reloaded when the page
  changes, so a picture a parent has just set shows there.

### My settings

- One page for everyone, opened from the profile menu: the profile image
  ([ADR 0026](0026-profile-images.md)) and My devices (the signed-in devices list that was on the
  old Settings page).
- The old Settings page is gone. Its People tab is now **Manage people** and its Household tab is
  now **App settings**.

### Side navigation

- **Parents only.** A kid gets no side navigation, no hamburger button and no left margin on the
  content. A kid's Home, Chores and Rewards stay switches at the top of the page.
- Links, top to bottom: **Home**, **Manage chores**, **Manage rewards**, **Manage people**,
  **App settings**.
- "Household" is no longer used as a name. The switches for the whole family (spec 5.9) are on
  **App settings**, which also holds the "API online" tag that used to sit in the side navigation.
- The side navigation is still a drawer that opens over the content on a phone, so the page keeps
  its full width.

## Consequences

- A person's own things (picture, devices, theme, sign out) are in one place, the same for both
  roles, and the side navigation lists only screens that manage the household.
- A kid's screen has less chrome: only the header with the app name and the profile button.
- "View as <kid>" is one tap deeper (profile menu, then the kid) than when it was a side link.
  It is a parent's occasional action, so this is acceptable.
- The theme choice is still kept in `localStorage` on the device (ADR 0015); only where the
  switcher sits changed.
