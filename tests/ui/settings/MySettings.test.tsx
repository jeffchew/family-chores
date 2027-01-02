// Tests for MySettings.tsx (ADR 0025, 0026, 0028): the profile image flow, the Android-only
// notification switch, and which sections each setup gets. Only `api` and the push bridge are faked.
// The cropper (it needs a real canvas) and the device list (MyDevices.test.tsx) are stand-ins.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type Me } from '../../../src/web/api';
import type { PushSnapshot, PushStatus } from '../../../src/web/lib/push';
import { callsTo } from '../helpers';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  push: {
    available: false,
    snapshot: { status: 'unsupported', error: null } as PushSnapshot,
    listeners: new Set<() => void>(),
    enable: vi.fn(),
    disable: vi.fn(),
  },
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));
vi.mock('../../../src/web/lib/push', () => ({
  isNativePushAvailable: () => mocks.push.available,
  getPushSnapshot: () => mocks.push.snapshot,
  subscribePushSnapshot: (listener: () => void) => {
    mocks.push.listeners.add(listener);
    return () => mocks.push.listeners.delete(listener);
  },
  enablePushNotifications: mocks.push.enable,
  disablePushNotifications: mocks.push.disable,
}));
vi.mock('../../../src/web/views/settings/MyDevices', () => ({
  MyDevices: () => <p>devices list</p>,
}));
vi.mock('../../../src/web/views/people/AvatarCropModal', () => ({
  AvatarCropModal: (p: {
    file: File;
    uploadPath: string;
    onClose: () => void;
    onDone: (version: number) => void;
  }) => (
    <div>
      <p>{`Cropping ${p.file.name} for ${p.uploadPath}`}</p>
      <button onClick={p.onClose}>Crop cancel</button>
      <button onClick={() => p.onDone(9)}>Crop done</button>
    </div>
  ),
}));

import { MySettings } from '../../../src/web/views/settings/MySettings';

const parent: Me = { id: 1, role: 'parent', displayName: 'Alex', avatarVersion: null };
const kid: Me = { id: 2, role: 'kid', displayName: 'Maya', avatarVersion: 4 };

function setPush(status: PushStatus, error: string | null = null) {
  act(() => {
    mocks.push.snapshot = { status, error };
    mocks.push.listeners.forEach((l) => l());
  });
}

function setup(me: Me = kid) {
  const onAvatar = vi.fn();
  render(<MySettings me={me} onAvatar={onAvatar} />);
  return { onAvatar };
}

const section = (name: string) => screen.getByRole('tab', { name });
const png = () => new File(['x'], 'me.png', { type: 'image/png' });

async function choosePicture(user: ReturnType<typeof userEvent.setup>) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, png());
}

beforeEach(() => {
  mocks.api.mockReset();
  mocks.api.mockResolvedValue({ ok: true });
  mocks.push.available = false;
  mocks.push.snapshot = { status: 'unsupported', error: null };
  mocks.push.listeners.clear();
  mocks.push.enable.mockReset();
  mocks.push.disable.mockReset();
});

describe('MySettings: sections', () => {
  it('has Profile image and My devices in a browser, with no Notifications', () => {
    setup();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Profile image',
      'My devices',
    ]);
    expect(screen.getByRole('heading', { name: 'My settings' })).toBeTruthy();
  });

  it('adds Notifications, in the middle, inside the Android app', () => {
    mocks.push.available = true;
    setup();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Profile image',
      'Notifications',
      'My devices',
    ]);
  });

  it('opens on the profile image, and switches to the devices and back', async () => {
    const user = userEvent.setup();
    setup();
    expect(screen.getByRole('button', { name: 'Change picture' })).toBeTruthy();
    expect(screen.queryByText('devices list')).toBeNull();
    await user.click(section('My devices'));
    expect(screen.getByText('devices list')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change picture' })).toBeNull();
    await user.click(section('Profile image'));
    expect(screen.getByRole('button', { name: 'Change picture' })).toBeTruthy();
  });
});

describe('MySettings: profile image', () => {
  it('shows the person\u2019s own picture', () => {
    setup(kid);
    const img = document.querySelector('img.avatar-image');
    expect(img?.getAttribute('src')).toBe('/api/me/avatar?u=2&v=4');
  });

  it('offers Add picture only, when there is no picture yet', () => {
    setup(parent);
    expect(document.querySelector('img.avatar-image')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add picture' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove picture' })).toBeNull();
  });

  it('offers Change and Remove when there is a picture', () => {
    setup(kid);
    expect(screen.getByRole('button', { name: 'Change picture' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove picture' })).toBeTruthy();
  });

  it('offers no way to change the picture in the demo, and says why', () => {
    setup({ ...kid, isDemo: true });
    expect(screen.queryByRole('button', { name: 'Change picture' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove picture' })).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(screen.getByText('Profile image uploads are disabled in demo mode.')).toBeTruthy();
  });

  it('does not show the demo notice to anyone else', () => {
    setup(kid);
    expect(screen.queryByText(/disabled in demo mode/)).toBeNull();
  });

  it('crops the chosen file for the person\u2019s own picture, and reports the new version', async () => {
    const user = userEvent.setup();
    const { onAvatar } = setup(kid);
    await choosePicture(user);
    expect(await screen.findByText('Cropping me.png for /api/me/avatar')).toBeTruthy();
    expect(onAvatar).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Crop done' }));
    expect(onAvatar).toHaveBeenCalledTimes(1);
    expect(onAvatar).toHaveBeenCalledWith(9);
    expect(screen.queryByText(/^Cropping/)).toBeNull();
  });

  it('changes nothing when the cropper is cancelled', async () => {
    const user = userEvent.setup();
    const { onAvatar } = setup(kid);
    await choosePicture(user);
    await user.click(await screen.findByRole('button', { name: 'Crop cancel' }));
    expect(screen.queryByText(/^Cropping/)).toBeNull();
    expect(onAvatar).not.toHaveBeenCalled();
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('removes the picture and reports that there is none', async () => {
    const user = userEvent.setup();
    const { onAvatar } = setup(kid);
    await user.click(screen.getByRole('button', { name: 'Remove picture' }));
    await waitFor(() => expect(onAvatar).toHaveBeenCalledWith(null));
    expect(callsTo(mocks.api, 'DELETE')).toEqual([['DELETE', '/api/me/avatar']]);
  });

  it('keeps the picture, and says why, when it cannot be removed', async () => {
    const user = userEvent.setup();
    mocks.api.mockRejectedValue(new ApiError(500, 'oops'));
    const { onAvatar } = setup(kid);
    await user.click(screen.getByRole('button', { name: 'Remove picture' }));
    expect(await screen.findByText('Could not remove the picture. Try again.')).toBeTruthy();
    expect(onAvatar).not.toHaveBeenCalled();
  });

  it('forgets that error when a new picture is chosen', async () => {
    const user = userEvent.setup();
    mocks.api.mockRejectedValue(new ApiError(500, 'oops'));
    setup(kid);
    await user.click(screen.getByRole('button', { name: 'Remove picture' }));
    await screen.findByText('Could not remove the picture. Try again.');
    await choosePicture(user);
    await screen.findByText(/^Cropping/);
    expect(screen.queryByText('Could not remove the picture. Try again.')).toBeNull();
  });
});

describe('MySettings: notifications', () => {
  async function openNotifications(me: Me = kid) {
    mocks.push.available = true;
    const user = userEvent.setup();
    setup(me);
    await user.click(section('Notifications'));
    return user;
  }
  const toggle = () => screen.getByRole('switch', { name: 'Push notifications' });
  const isOn = () => toggle().getAttribute('aria-checked') === 'true';

  it.each<[PushStatus, boolean]>([
    ['enabled', true],
    ['enabling', true],
    ['disabled', false],
    ['denied', false],
    ['error', false],
    ['unsupported', false],
  ])('shows the switch for "%s" as on = %s', async (status, on) => {
    await openNotifications();
    setPush(status);
    expect(isOn()).toBe(on);
  });

  it('cannot be pressed while it is still turning on', async () => {
    await openNotifications();
    setPush('enabling');
    expect((toggle() as HTMLButtonElement).disabled).toBe(true);
    setPush('enabled');
    expect((toggle() as HTMLButtonElement).disabled).toBe(false);
  });

  it('turns notifications on when the switch is turned on', async () => {
    const user = await openNotifications();
    setPush('disabled');
    await user.click(toggle());
    expect(mocks.push.enable).toHaveBeenCalledTimes(1);
    expect(mocks.push.disable).not.toHaveBeenCalled();
  });

  it('turns notifications off when the switch is turned off', async () => {
    const user = await openNotifications();
    setPush('enabled');
    await user.click(toggle());
    expect(mocks.push.disable).toHaveBeenCalledTimes(1);
    expect(mocks.push.enable).not.toHaveBeenCalled();
  });

  it('tells a parent and a kid about different alerts', async () => {
    await openNotifications(parent);
    setPush('enabled');
    expect(screen.getByText(/a kid finishes a chore/)).toBeTruthy();
    expect(screen.queryByText(/a parent approves or refuses/)).toBeNull();
  });

  it('tells a kid about the alerts a kid gets', async () => {
    await openNotifications(kid);
    setPush('enabled');
    expect(screen.getByText(/a parent approves or refuses/)).toBeTruthy();
    expect(screen.queryByText(/a kid finishes a chore/)).toBeNull();
  });

  it('says notifications are off on this phone when they are', async () => {
    await openNotifications();
    setPush('disabled');
    expect(screen.getByText('Push notifications are turned off on this phone.')).toBeTruthy();
  });

  it('explains how to unblock them when Android refused permission', async () => {
    await openNotifications();
    setPush('denied');
    expect(screen.getByText(/blocked in Android settings/)).toBeTruthy();
    expect(screen.queryByText(/turned off on this phone/)).toBeNull();
  });

  it('shows the error from the push bridge, and none when there is not one', async () => {
    await openNotifications();
    setPush('error', 'Could not turn on notifications. Try again.');
    expect(screen.getByText('Could not turn on notifications. Try again.')).toBeTruthy();
    setPush('disabled');
    expect(screen.queryByText('Could not turn on notifications. Try again.')).toBeNull();
  });

  it('follows the status while it is open', async () => {
    await openNotifications();
    setPush('enabling');
    expect(isOn()).toBe(true);
    setPush('denied');
    expect(isOn()).toBe(false);
    expect(within(document.body).getByText(/blocked in Android settings/)).toBeTruthy();
  });

  it('never shows the notification switch outside the Android app', () => {
    setup();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Notifications' })).toBeNull();
  });
});
