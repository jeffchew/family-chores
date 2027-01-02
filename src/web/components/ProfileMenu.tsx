// The profile menu at the right of the header. Permanent (ADR 0025).
// Why it exists: Settings, Sign out, the theme switcher and "View as <kid>" used to crowd the side
// navigation. They are about the person, not about the household, so they live under the person's
// picture instead, and the side navigation is left for a parent's management pages.
// It is built from Carbon's Popover and HeaderGlobalAction. The Carbon Labs Profile component was
// tried and dropped: it needs @carbon/ibm-products, which does not install beside Carbon 2.
// Contents, top to bottom: who is signed in, the light / system / dark switcher (ADR 0015), My
// settings, Sign out, then for a parent a divider and one "View as <name>" per active kid (ADR 0007).
// Run by: App.tsx, inside the Header. It only reports choices; App.tsx owns the state.

import { useState } from 'react';
import { ThemeSettings, ThemeSwitcher } from '@carbon-labs/react-theme-settings';
import { Trophy } from '@carbon/icons-react';
import { HeaderGlobalAction, Popover, PopoverContent } from '@carbon/react';
import type { HouseholdProfileSummary, Me } from '../api';
import { Avatar } from './Avatar';
import type { PreviewKid } from '../views/people/ViewAsKid';

// The three choices the theme switcher offers. The package does not export its own type for this.
export type ThemeSettingType = 'light' | 'system' | 'dark';

interface ProfileMenuProps {
  me: Me;
  /** The kids a parent can preview. Empty for a kid. */
  kids: PreviewKid[];
  /** Other active kids in the household whose showcase profiles a kid can view (ADR 0046). */
  siblingProfiles?: HouseholdProfileSummary[];
  /** Equipped profile title for a signed-in kid, shown under their name (ADR 0046). */
  featuredTitle?: string | null;
  themeSetting: ThemeSettingType;
  onTheme: (next: ThemeSettingType) => void;
  onOpenProfile?: (kidId?: number) => void;
  onMySettings: () => void;
  onSignOut: () => void;
  onViewAs: (kid: PreviewKid) => void;
}

/** The avatar button and the panel it opens. Closes on a choice, an outside click or Escape. */
export function ProfileMenu({
  me,
  kids,
  siblingProfiles = [],
  featuredTitle = null,
  themeSetting,
  onTheme,
  onOpenProfile,
  onMySettings,
  onSignOut,
  onViewAs,
}: ProfileMenuProps) {
  const [open, setOpen] = useState(false);

  // Runs a menu choice, then closes the panel.
  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <Popover
      className="profile-menu"
      open={open}
      onRequestClose={() => setOpen(false)}
      align="bottom-end"
      dropShadow
    >
      <HeaderGlobalAction
        aria-label="Profile menu"
        aria-expanded={open}
        isActive={open}
        onClick={() => setOpen((o) => !o)}
        tooltipAlignment="end"
      >
        <Avatar person={me} own size="sm" />
      </HeaderGlobalAction>
      <PopoverContent className="profile-menu-panel">
        <div className="profile-menu-who">
          <Avatar person={me} own size="lg" />
          <div>
            <p className="profile-menu-name">{me.displayName}</p>
            {me.role === 'kid' && featuredTitle ? (
              <p className="profile-menu-title">
                <Trophy size={14} aria-hidden="true" />
                <span>{featuredTitle}</span>
              </p>
            ) : (
              <p className="profile-menu-role">{me.role === 'parent' ? 'Parent' : 'Kid'}</p>
            )}
          </div>
        </div>
        {/* The legend names the group for a screen reader and is hidden on screen. */}
        <ThemeSettings className="theme-slot" legendText="Theme">
          <ThemeSwitcher value={themeSetting} onChange={onTheme} />
        </ThemeSettings>
        <ul className="profile-menu-list">
          {onOpenProfile && (me.role === 'kid' || kids.length > 0) && (
            <li>
              <button
                type="button"
                className="profile-menu-item"
                onClick={choose(() => onOpenProfile(me.role === 'kid' ? me.id : kids[0]?.id))}
              >
                {me.role === 'kid' ? 'My profile' : 'Kid profiles'}
              </button>
            </li>
          )}
          <li>
            <button type="button" className="profile-menu-item" onClick={choose(onMySettings)}>
              My settings
            </button>
          </li>
          <li>
            <button type="button" className="profile-menu-item" onClick={choose(onSignOut)}>
              Sign out
            </button>
          </li>
        </ul>
        {me.role === 'kid' && onOpenProfile && siblingProfiles.length > 0 && (
          <ul className="profile-menu-list profile-menu-divided">
            {siblingProfiles.map((sibling) => (
              <li key={sibling.id}>
                <button
                  type="button"
                  className="profile-menu-item"
                  onClick={choose(() => onOpenProfile(sibling.id))}
                >
                  {sibling.displayName}&apos;s profile
                </button>
              </li>
            ))}
          </ul>
        )}
        {me.role === 'parent' && kids.length > 0 && (
          <ul className="profile-menu-list profile-menu-divided">
            {kids.map((kid) => (
              <li key={kid.id}>
                <button
                  type="button"
                  className="profile-menu-item"
                  onClick={choose(() => onViewAs(kid))}
                >
                  View as {kid.displayName}
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
