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
import { Checkmark, ChevronDown } from '@carbon/icons-react';
import type { DemoPersonaKey, Me, Role } from '../api';
import { Avatar } from './Avatar';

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
          <Tag className="demo-banner-tag" size="sm" type="purple">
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
            border
            dropShadow
          >
            <Button
              className={
                open ? 'demo-switcher-trigger demo-switcher-trigger-open' : 'demo-switcher-trigger'
              }
              kind="ghost"
              size="sm"
              renderIcon={ChevronDown}
              aria-haspopup="true"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
            >
              Switch demo user
            </Button>
            <PopoverContent className="demo-switcher-panel">
              <p className="demo-switcher-heading">Demo accounts</p>
              <ul className="demo-switcher-list">
                {DEMO_USERS.map((user) => {
                  const isCurrent = user.key === activeKey;
                  const roleLabel = user.role === 'parent' ? 'Parent' : 'Kid';
                  return (
                    <li key={user.key}>
                      <button
                        type="button"
                        className={
                          isCurrent
                            ? 'demo-switcher-item demo-switcher-item-current'
                            : 'demo-switcher-item'
                        }
                        disabled={isCurrent}
                        aria-current={isCurrent ? 'true' : undefined}
                        onClick={() => {
                          setOpen(false);
                          onSwitch(user.key);
                        }}
                      >
                        <Avatar
                          person={{
                            id: isCurrent ? me.id : 0,
                            displayName: user.displayName,
                            avatarVersion: isCurrent ? me.avatarVersion : null,
                          }}
                          own={isCurrent}
                          size="sm"
                        />
                        <span className="demo-switcher-identity">
                          <span className="demo-switcher-name">{user.displayName}</span>
                          <span className="demo-switcher-role">{roleLabel}</span>
                        </span>
                        {isCurrent && (
                          <Checkmark size={16} aria-hidden="true" className="demo-switcher-check" />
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
