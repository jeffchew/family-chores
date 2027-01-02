// Tests for HouseholdSettings.tsx: the one family-wide switch, whether kid-to-kid transfers skip
// parent approval (ADR 0021). Only `api` is faked. The point is that the switch shows what the
// server holds and only moves after the server has answered, because it decides whether money
// moves without a parent.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/web/api';
import { callsTo } from '../helpers';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));

import { HouseholdSettings } from '../../../src/web/views/settings/HouseholdSettings';

// When set, a PATCH waits until this is called, so a test can look at the switch in between.
let releasePatch: (() => void) | null;
let holdPatch: boolean;
let patchAnswer: (body: { autoApproveTransfers: boolean }) => unknown;

function serve(initial: boolean) {
  mocks.api.mockImplementation(async (method: string, _path: string, body?: unknown) => {
    if (method === 'GET') return { autoApproveTransfers: initial };
    if (method === 'PATCH') {
      if (holdPatch) await new Promise<void>((r) => (releasePatch = r));
      return patchAnswer(body as { autoApproveTransfers: boolean });
    }
    throw new Error(`unexpected ${method}`);
  });
}

const toggle = () => screen.getByRole('switch');
const isOn = () => toggle().getAttribute('aria-checked') === 'true';

beforeEach(() => {
  mocks.api.mockReset();
  releasePatch = null;
  holdPatch = false;
  patchAnswer = (body) => body;
});

describe('HouseholdSettings', () => {
  it('shows a loading state until the server answers', async () => {
    let answer: (v: unknown) => void = () => {};
    mocks.api.mockReturnValue(new Promise((r) => (answer = r)));
    render(<HouseholdSettings />);
    expect(screen.getByText('Loading settings')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    await act(async () => answer({ autoApproveTransfers: false }));
    expect(await screen.findByRole('switch')).toBeTruthy();
    expect(screen.queryByText('Loading settings')).toBeNull();
  });

  it('shows the switch off when transfers need approval', async () => {
    serve(false);
    render(<HouseholdSettings />);
    await screen.findByRole('switch');
    expect(isOn()).toBe(false);
    expect(screen.getByText(/you approve it first/)).toBeTruthy();
    expect(mocks.api).toHaveBeenCalledWith('GET', '/api/admin/settings');
  });

  it('shows the switch on when transfers go through without approval', async () => {
    serve(true);
    render(<HouseholdSettings />);
    await screen.findByRole('switch');
    expect(isOn()).toBe(true);
    expect(screen.getByText(/moves right away/)).toBeTruthy();
  });

  it('says so, and shows no switch and no spinner, when the settings cannot be loaded', async () => {
    mocks.api.mockRejectedValue(new ApiError(500, 'oops'));
    render(<HouseholdSettings />);
    expect(await screen.findByText('Could not load settings. Try again.')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText('Loading settings')).toBeNull();
  });

  it('turns approval off for transfers by sending exactly that, and then shows it on', async () => {
    const user = userEvent.setup();
    serve(false);
    render(<HouseholdSettings />);
    await screen.findByRole('switch');
    await user.click(toggle());
    await waitFor(() => expect(isOn()).toBe(true));
    expect(callsTo(mocks.api, 'PATCH')).toEqual([
      ['PATCH', '/api/admin/settings', { autoApproveTransfers: true }],
    ]);
  });

  it('turns it back on by sending false', async () => {
    const user = userEvent.setup();
    serve(true);
    render(<HouseholdSettings />);
    await screen.findByRole('switch');
    await user.click(toggle());
    await waitFor(() => expect(isOn()).toBe(false));
    expect(callsTo(mocks.api, 'PATCH')[0]?.[2]).toEqual({ autoApproveTransfers: false });
  });

  it('does not move the switch until the server has answered', async () => {
    const user = userEvent.setup();
    serve(false);
    holdPatch = true;
    render(<HouseholdSettings />);
    await screen.findByRole('switch');
    await user.click(toggle());
    await waitFor(() => expect(releasePatch).not.toBeNull());
    expect(isOn()).toBe(false);
    await act(async () => releasePatch?.());
    await waitFor(() => expect(isOn()).toBe(true));
  });

  it('shows what the server says, even if it differs from what was asked', async () => {
    const user = userEvent.setup();
    serve(false);
    patchAnswer = () => ({ autoApproveTransfers: false });
    render(<HouseholdSettings />);
    await screen.findByRole('switch');
    await user.click(toggle());
    await waitFor(() => expect(callsTo(mocks.api, 'PATCH')).toHaveLength(1));
    await waitFor(() => expect(isOn()).toBe(false));
  });

  it('leaves the switch where it was, and says why, when the save fails', async () => {
    const user = userEvent.setup();
    serve(false);
    patchAnswer = () => {
      throw new ApiError(500, 'oops');
    };
    render(<HouseholdSettings />);
    await screen.findByRole('switch');
    await user.click(toggle());
    expect(await screen.findByText('Could not save that change. Try again.')).toBeTruthy();
    expect(isOn()).toBe(false);
  });

  it('clears the error when the next save works', async () => {
    const user = userEvent.setup();
    serve(false);
    let fail = true;
    patchAnswer = (body) => {
      if (fail) throw new TypeError('Failed to fetch');
      return body;
    };
    render(<HouseholdSettings />);
    await screen.findByRole('switch');
    await user.click(toggle());
    await screen.findByText('Could not save that change. Try again.');
    fail = false;
    await user.click(toggle());
    await waitFor(() => expect(isOn()).toBe(true));
    expect(screen.queryByText('Could not save that change. Try again.')).toBeNull();
  });

  it('does not fail when it is closed before the server answers', async () => {
    let answer: (v: unknown) => void = () => {};
    mocks.api.mockReturnValue(new Promise((r) => (answer = r)));
    const { unmount } = render(<HouseholdSettings />);
    unmount();
    await act(async () => answer({ autoApproveTransfers: true }));
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('does not report an error for a load that failed after it was closed', async () => {
    let fail: (e: unknown) => void = () => {};
    mocks.api.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const { unmount } = render(<HouseholdSettings />);
    unmount();
    await act(async () => fail(new Error('late')));
    expect(screen.queryByText('Could not load settings. Try again.')).toBeNull();
  });
});
