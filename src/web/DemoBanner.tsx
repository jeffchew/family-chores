// Persistent banner shown at the top of the app shell when DEMO_MODE = "true" (ADR 0037).
// Permanent.
// Why it exists: lets a public demo visitor immediately see they are exploring sample household
// data that resets daily, and switch between Alex (Parent), Maya (Kid), and Leo (Kid) in one tap
// without signing out.
// Run by: App.tsx, rendered inside <Content> only when `me.isDemo` is true.

import { useState } from 'react';
import {
  Button,
  InlineLoading,
  InlineNotification,
  Popover,
  PopoverContent,
  Tag,
} from '@carbon/react';
import { Switcher } from '@carbon/icons-react';
import type { DemoPersonaKey, Me, Role } from './api';

interface DemoUserOption {
  key: DemoPersonaKey;
  displayName: string;
  role: Role;
}

const DEMO_USERS: readonly DemoUserOption[] = [
  { key: 'parent', displayName: 'Alex', role: 'parent' },
  { key: 'kid_1', displayName: 'Maya', role: 'kid' },
  { key: 'kid_2', displayName: 'Leo', role: 'kid' },
];

interface DemoBannerProps {
  me: Me;
  switching: boolean;
  error: string | null;
  onSwitch: (persona: DemoPersonaKey) => void;
  onDismissError: () => void;
}

/** Subtle Carbon banner with one-tap demo persona switcher. */
export function DemoBanner({ me, switching, error, onSwitch, onDismissError }: DemoBannerProps) {
  const [open, setOpen] = useState(false);

  const activeKey: DemoPersonaKey | undefined =
    me.demoPersona ??
    DEMO_USERS.find((u) => u.role === me.role && u.displayName === me.displayName)?.key;

  return (
    <div className="demo-banner-wrap">
      <div className="demo-banner" role="status">
        <div className="demo-banner-copy">
          <Tag size="sm" type="purple">
            Demo
          </Tag>
          <span>Demo mode — sample household data (resets daily)</span>
        </div>
        {switching ? (
          <InlineLoading className="demo-banner-loading" description="Switching user" />
        ) : (
          <Popover
            className="demo-switcher"
            open={open}
            onRequestClose={() => setOpen(false)}
            align="bottom-end"
            dropShadow
          >
            <Button
              kind="tertiary"
              size="sm"
              renderIcon={Switcher}
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
            >
              Switch demo user
            </Button>
            <PopoverContent className="demo-switcher-panel">
              <p className="demo-switcher-heading">Switch demo user</p>
              <ul className="profile-menu-list">
                {DEMO_USERS.map((user) => {
                  const isCurrent = user.key === activeKey;
                  const roleLabel = user.role === 'parent' ? 'Parent' : 'Kid';
                  return (
                    <li key={user.key}>
                      <button
                        type="button"
                        className="profile-menu-item demo-switcher-item"
                        disabled={isCurrent}
                        onClick={() => {
                          setOpen(false);
                          onSwitch(user.key);
                        }}
                      >
                        <span>
                          {user.displayName} ({roleLabel})
                        </span>
                        {isCurrent && (
                          <Tag size="sm" type="gray">
                            Current
                          </Tag>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </PopoverContent>
          </Popover>
        )}
      </div>
      {error && (
        <InlineNotification
          className="offline-notice"
          kind="error"
          lowContrast
          title="Could not switch demo user."
          subtitle={error}
          onClose={() => {
            onDismissError();
            return false;
          }}
        />
      )}
    </div>
  );
}
