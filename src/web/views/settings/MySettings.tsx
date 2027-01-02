// "My settings" page, for everyone. Permanent (ADR 0025).
// Why it exists: the things that belong to one person, not the household: their profile image,
// push notification switch (in the Android APK, ADR 0028) and their signed-in devices. It replaces
// the old Settings page, whose People and Household tabs became pages of their own in the parent's
// side navigation.
// Run by: App.tsx, from "My settings" in the profile menu. Both roles see the same page.

import { useState, useSyncExternalStore } from 'react';
import { ContentSwitcher, InlineNotification, Switch, Toggle } from '@carbon/react';
import { Avatar } from '../../components/Avatar';
import type { Me } from '../../api';
import {
  disablePushNotifications,
  enablePushNotifications,
  getPushSnapshot,
  isNativePushAvailable,
  subscribePushSnapshot,
} from '../../lib/push';
import { AvatarPicker } from '../../components/AvatarPicker';
import { useAvatarEditor } from '../../components/AvatarEditor';
import { MyDevices } from './MyDevices';

type SettingsSection = 'profile' | 'notifications' | 'devices';

/** Profile image, optional APK notification toggle, and device list under a ContentSwitcher. */
export function MySettings({
  me,
  onAvatar,
}: {
  me: Me;
  onAvatar: (version: number | null) => void;
}) {
  const editor = useAvatarEditor(onAvatar);
  const push = useSyncExternalStore(subscribePushSnapshot, getPushSnapshot);
  const showPush = isNativePushAvailable();
  const pushOn = push.status === 'enabled' || push.status === 'enabling';
  const [section, setSection] = useState<SettingsSection>('profile');

  const sections: { id: SettingsSection; label: string }[] = showPush
    ? [
        { id: 'profile', label: 'Profile image' },
        { id: 'notifications', label: 'Notifications' },
        { id: 'devices', label: 'My devices' },
      ]
    : [
        { id: 'profile', label: 'Profile image' },
        { id: 'devices', label: 'My devices' },
      ];
  const selectedIndex = Math.max(
    0,
    sections.findIndex((s) => s.id === section),
  );
  const activeSection = sections[selectedIndex]?.id ?? 'profile';

  return (
    <section>
      <h1>My settings</h1>

      <ContentSwitcher
        className="settings-switcher"
        size="md"
        selectedIndex={selectedIndex}
        onChange={({ index }) => {
          const next = sections[index ?? 0];
          if (next) setSection(next.id);
        }}
      >
        {sections.map((s) => (
          <Switch key={s.id} name={s.id} text={s.label} />
        ))}
      </ContentSwitcher>

      {activeSection === 'profile' && (
        <>
          <div className="avatar-setting">
            <Avatar person={me} own size="xl" />
            {!me.isDemo && (
              <div className="avatar-setting-actions">
                <AvatarPicker
                  idPrefix="my-avatar"
                  hasPicture={me.avatarVersion !== null}
                  onFile={(file) => editor.choose(file, '/api/me/avatar')}
                  onRemove={() => void editor.remove('/api/me/avatar')}
                />
              </div>
            )}
          </div>
          {me.isDemo && (
            <InlineNotification
              kind="info"
              lowContrast
              hideCloseButton
              title="Profile image uploads are disabled in demo mode."
            />
          )}
          {editor.error && (
            <InlineNotification kind="error" lowContrast hideCloseButton title={editor.error} />
          )}
          {editor.modal}
        </>
      )}

      {activeSection === 'notifications' && showPush && (
        <>
          <Toggle
            id="push-notifications"
            labelText="Push notifications"
            labelA="Off"
            labelB="On"
            toggled={pushOn}
            disabled={push.status === 'enabling'}
            onToggle={(checked) =>
              void (checked ? enablePushNotifications() : disablePushNotifications())
            }
          />
          <p className="chore-meta">
            {push.status === 'denied'
              ? "Notifications are blocked in Android settings for Family Chores. Turn them on in your phone's app settings, then switch this back on."
              : pushOn
                ? me.role === 'parent'
                  ? "You'll be notified when a kid finishes a chore, requests a reward or sends money."
                  : "You'll be notified when a parent approves or refuses something, changes your balance or a sibling sends you money."
                : 'Push notifications are turned off on this phone.'}
          </p>
          {push.error && (
            <InlineNotification kind="error" lowContrast hideCloseButton title={push.error} />
          )}
        </>
      )}

      {activeSection === 'devices' && <MyDevices />}
    </section>
  );
}
