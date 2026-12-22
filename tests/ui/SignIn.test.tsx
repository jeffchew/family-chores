// Tests for SignIn.tsx in both normal email-OTP mode and demo mode (ADR 0001, ADR 0037).
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type AuthModeResponse, type Me } from '../../src/web/api';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  getAuthMode: vi.fn(),
}));

vi.mock('../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/web/api')>()),
  api: mocks.api,
  getAuthMode: mocks.getAuthMode,
}));

import { SignIn } from '../../src/web/views/SignIn';

const DEMO_MODE_OPEN: AuthModeResponse = {
  demoMode: true,
  requiresCode: false,
  personas: [
    { key: 'parent', displayName: 'Alex', role: 'parent', description: 'Parent experience' },
    { key: 'kid_1', displayName: 'Maya', role: 'kid', description: 'Older kid experience' },
    { key: 'kid_2', displayName: 'Leo', role: 'kid', description: 'Younger kid experience' },
  ],
};

describe('SignIn', () => {
  beforeEach(() => {
    mocks.api.mockReset();
    mocks.getAuthMode.mockReset();
  });

  it('renders the normal two-step email OTP form when demoMode is false', async () => {
    const user = userEvent.setup();
    const onSignedIn = vi.fn();
    mocks.getAuthMode.mockResolvedValue({ demoMode: false, requiresCode: false, personas: [] });
    mocks.api.mockResolvedValueOnce({ ok: true });

    render(<SignIn onSignedIn={onSignedIn} />);

    const emailInput = await screen.findByLabelText('Email address');
    await user.type(emailInput, 'parent@example.com');
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    expect(await screen.findByLabelText('6-digit code')).toBeTruthy();
    expect(mocks.api).toHaveBeenCalledWith('POST', '/api/auth/request', {
      email: 'parent@example.com',
    });
  });

  it('renders one-click persona cards in demo mode and clears local session data before sign-in', async () => {
    const user = userEvent.setup();
    const onSignedIn = vi.fn();
    const onBeforeDemoSignIn = vi.fn().mockResolvedValue(undefined);
    const mayaMe: Me = {
      id: 2,
      role: 'kid',
      displayName: 'Maya',
      avatarVersion: null,
      isDemo: true,
      demoPersona: 'kid_1',
    };
    mocks.getAuthMode.mockResolvedValue(DEMO_MODE_OPEN);
    mocks.api.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(mayaMe);

    render(<SignIn onSignedIn={onSignedIn} onBeforeDemoSignIn={onBeforeDemoSignIn} />);

    expect(await screen.findByRole('button', { name: 'Sign in as Alex' })).toBeTruthy();
    expect(screen.queryByLabelText('Email address')).toBeNull();
    expect(screen.queryByLabelText('Demo access code')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Sign in as Maya' }));

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(mayaMe));
    expect(mocks.api).toHaveBeenCalledWith('POST', '/api/auth/demo', { persona: 'kid_1' });
    expect(onBeforeDemoSignIn).toHaveBeenCalledTimes(1);
  });

  it('requires an access code when requiresCode is true and shows an error on 401', async () => {
    const user = userEvent.setup();
    mocks.getAuthMode.mockResolvedValue({ ...DEMO_MODE_OPEN, requiresCode: true });
    mocks.api.mockRejectedValueOnce(new ApiError(401, 'invalid_code'));

    render(<SignIn onSignedIn={vi.fn()} />);

    const alexBtn = await screen.findByRole('button', { name: 'Sign in as Alex' });
    expect((alexBtn as HTMLButtonElement).disabled).toBe(true);

    await user.type(screen.getByLabelText('Demo access code'), 'wrong');
    expect((alexBtn as HTMLButtonElement).disabled).toBe(false);
    await user.click(alexBtn);

    expect(await screen.findByText("That access code didn't work. Try again.")).toBeTruthy();
    expect(mocks.api).toHaveBeenCalledWith('POST', '/api/auth/demo', {
      persona: 'parent',
      code: 'wrong',
    });
  });
});
