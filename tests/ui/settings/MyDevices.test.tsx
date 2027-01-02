// Tests for MyDevices.tsx: the signed-in person's own sessions and the sign-out per other device
// (spec section 5). Only `api` is faked. The table itself is the real DeviceList.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type Device } from '../../../src/web/api';
import { callsTo } from '../helpers';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));

import { MyDevices } from '../../../src/web/views/settings/MyDevices';

const PHONE: Device = { id: 'sess/1 a', deviceLabel: 'Maya phone', createdAt: 1, lastSeenAt: 2 };
const TABLET: Device = {
  id: 'sess-2',
  deviceLabel: 'Maya tablet',
  createdAt: 1,
  lastSeenAt: 2,
  current: true,
};
const LAPTOP: Device = { id: 'sess-3', deviceLabel: 'Old laptop', createdAt: 1, lastSeenAt: 2 };

let sessions: Device[];

beforeEach(() => {
  sessions = [PHONE, TABLET, LAPTOP];
  mocks.api.mockReset();
  mocks.api.mockImplementation(async (method: string, path: string) => {
    if (method === 'GET' && path === '/api/me/sessions') return { sessions };
    if (method === 'DELETE' && path.startsWith('/api/me/sessions/')) {
      const id = decodeURIComponent(path.slice('/api/me/sessions/'.length));
      sessions = sessions.filter((d) => d.id !== id);
      return { ok: true };
    }
    throw new Error(`unexpected request ${method} ${path}`);
  });
});

const row = (label: string) => screen.getByText(new RegExp(label)).closest('tr') as HTMLElement;

describe('MyDevices', () => {
  it('shows a loading state, then one row per device', async () => {
    render(<MyDevices />);
    expect(screen.getByText('Loading devices')).toBeTruthy();
    expect(await screen.findByText('Maya phone')).toBeTruthy();
    expect(screen.queryByText('Loading devices')).toBeNull();
    const body = screen.getAllByRole('row').slice(1);
    expect(body).toHaveLength(3);
  });

  it('marks this device and offers no sign-out for it, only for the others', async () => {
    render(<MyDevices />);
    await screen.findByText('Maya phone');
    expect(screen.getByText('Maya tablet (This device)')).toBeTruthy();
    expect(within(row('Maya tablet')).queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(within(row('Maya phone')).getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(within(row('Old laptop')).getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Sign out' })).toHaveLength(2);
  });

  it('shows an empty table, not an error or a spinner, when there are no devices', async () => {
    sessions = [];
    render(<MyDevices />);
    await waitFor(() => expect(screen.queryByText('Loading devices')).toBeNull());
    expect(screen.getByRole('table', { name: 'Signed-in devices' })).toBeTruthy();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  it('says so, and shows no list or spinner, when the devices cannot be loaded', async () => {
    mocks.api.mockRejectedValue(new ApiError(500, 'oops'));
    render(<MyDevices />);
    expect(await screen.findByText('Could not load or change devices. Try again.')).toBeTruthy();
    expect(screen.queryByText('Loading devices')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('signs a device out with its id escaped in the URL, then reloads so the row is gone', async () => {
    const user = userEvent.setup();
    render(<MyDevices />);
    await screen.findByText('Maya phone');
    await user.click(within(row('Maya phone')).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.queryByText('Maya phone')).toBeNull());
    expect(callsTo(mocks.api, 'DELETE').map((c) => c[1])).toEqual([
      '/api/me/sessions/sess%2F1%20a',
    ]);
    expect(callsTo(mocks.api, 'GET')).toHaveLength(2);
    expect(screen.getByText('Old laptop')).toBeTruthy();
    expect(screen.getByText(/Maya tablet/)).toBeTruthy();
  });

  it('keeps the row, says why, and does not reload when the sign-out fails', async () => {
    const user = userEvent.setup();
    render(<MyDevices />);
    await screen.findByText('Maya phone');
    mocks.api.mockImplementation(async (method: string) => {
      if (method === 'DELETE') throw new TypeError('Failed to fetch');
      return { sessions };
    });
    await user.click(within(row('Maya phone')).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Could not load or change devices. Try again.')).toBeTruthy();
    expect(screen.getByText('Maya phone')).toBeTruthy();
    expect(callsTo(mocks.api, 'GET')).toHaveLength(1);
  });

  it('clears the error once a later sign-out works', async () => {
    const user = userEvent.setup();
    render(<MyDevices />);
    await screen.findByText('Maya phone');
    mocks.api.mockRejectedValueOnce(new ApiError(500, 'oops'));
    await user.click(within(row('Maya phone')).getByRole('button', { name: 'Sign out' }));
    await screen.findByText('Could not load or change devices. Try again.');
    await user.click(within(row('Old laptop')).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.queryByText('Old laptop')).toBeNull());
    expect(screen.queryByText('Could not load or change devices. Try again.')).toBeNull();
  });
});
