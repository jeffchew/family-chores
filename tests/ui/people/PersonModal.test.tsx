// Tests for the add and edit person dialog (src/web/views/PersonModal.tsx), rendered in happy-dom
// (ADR 0039). Only `api` is replaced. This dialog is how a new person gets into the household, so
// what these tests protect is that the save button stays off until the name and email are valid,
// that the trimmed values and the chosen role are what is sent, that editing never sends a role,
// and that a failed save says why and lets the parent try again.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Person } from '../../../src/web/api';
import { callsTo, openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));

import { ApiError } from '../../../src/web/api';
import { PersonModal } from '../../../src/web/views/people/PersonModal';

const MAYA: Person = {
  id: 4,
  role: 'kid',
  displayName: 'Maya',
  email: 'maya@example.com',
  active: true,
  avatarVersion: null,
};

function renderModal(person?: Person) {
  const fns = { onClose: vi.fn(), onDone: vi.fn() };
  render(<PersonModal person={person} {...fns} />);
  return fns;
}

const user = () => userEvent.setup();
type User = ReturnType<typeof user>;

const dialog = () => within(openDialog()!);
const nameBox = () => dialog().getByLabelText('Name') as HTMLInputElement;
const emailBox = () => dialog().getByLabelText('Email address') as HTMLInputElement;
const roleBox = () => dialog().getByLabelText('Role') as HTMLSelectElement;
const primary = (name: 'Add person' | 'Save') =>
  dialog().getByRole('button', { name }) as HTMLButtonElement;

async function fill(u: User, name: string, email: string) {
  await u.clear(nameBox());
  if (name) await u.type(nameBox(), name);
  await u.clear(emailBox());
  if (email) await u.type(emailBox(), email);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.api.mockResolvedValue({});
});

describe('PersonModal adding', () => {
  it('opens empty, as "Add a person", with the role set to Kid', () => {
    renderModal();
    expect(dialog().getByText('Add a person')).toBeTruthy();
    expect(openDialog()!.querySelector('.cds--inline-notification')).toBeNull();
    expect(nameBox().value).toBe('');
    expect(emailBox().value).toBe('');
    expect(roleBox().value).toBe('kid');
    expect(
      within(roleBox())
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Kid', 'Parent']);
  });

  it('keeps the button off until there is a name and an email', async () => {
    const u = user();
    renderModal();
    expect(primary('Add person').disabled).toBe(true);
    await u.type(nameBox(), 'Leo');
    expect(primary('Add person').disabled).toBe(true);
    await u.type(emailBox(), 'leo@example.com');
    expect(primary('Add person').disabled).toBe(false);
  });

  it.each([
    ['an empty name', '', 'leo@example.com'],
    ['a name of only spaces', '   ', 'leo@example.com'],
    ['an email with no @', 'Leo', 'leo.example.com'],
    ['an email with nothing before the @', 'Leo', '@example.com'],
    ['an email with nothing after the @', 'Leo', 'leo@'],
    ['an email with a space in it', 'Leo', 'le o@example.com'],
    ['an email with a space after the @', 'Leo', 'leo@exa mple.com'],
    ['an empty email', 'Leo', ''],
    ['an email of only spaces', 'Leo', '   '],
  ])('keeps the button off for %s', async (_what, name, email) => {
    const u = user();
    renderModal();
    await fill(u, name, email);
    expect(primary('Add person').disabled).toBe(true);
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('accepts an email with spaces around it, and a short one like a@b', async () => {
    const u = user();
    renderModal();
    await fill(u, 'Leo', '  a@b  ');
    expect(primary('Add person').disabled).toBe(false);
  });

  it('stops typing at 40 characters, and accepts exactly 40', async () => {
    const u = user();
    renderModal();
    await u.type(nameBox(), 'x'.repeat(45));
    expect(nameBox().value).toHaveLength(40);
    await u.type(emailBox(), 'leo@example.com');
    expect(primary('Add person').disabled).toBe(false);
  });

  it('sends the trimmed name and email, and the kid role, to the people list', async () => {
    const u = user();
    const { onDone } = renderModal();
    await fill(u, '  Leo  ', '  leo@example.com ');
    await u.click(primary('Add person'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.api).toHaveBeenCalledWith('POST', '/api/admin/people', {
      displayName: 'Leo',
      email: 'leo@example.com',
      role: 'kid',
    });
  });

  it('sends the parent role when Parent is chosen', async () => {
    const u = user();
    const { onDone } = renderModal();
    await fill(u, 'Dana', 'dana@example.com');
    await u.selectOptions(roleBox(), 'Parent');
    await u.click(primary('Add person'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(callsTo(mocks.api, 'POST')[0]![2]).toEqual({
      displayName: 'Dana',
      email: 'dana@example.com',
      role: 'parent',
    });
  });

  it('sends the kid role again when the parent switches back to Kid', async () => {
    const u = user();
    const { onDone } = renderModal();
    await fill(u, 'Leo', 'leo@example.com');
    await u.selectOptions(roleBox(), 'Parent');
    await u.selectOptions(roleBox(), 'Kid');
    await u.click(primary('Add person'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect((callsTo(mocks.api, 'POST')[0]![2] as { role: string }).role).toBe('kid');
  });
});

describe('PersonModal editing', () => {
  it('opens as "Edit" with the name and email filled in, and no role to change', () => {
    renderModal(MAYA);
    expect(dialog().getByText('Edit Maya')).toBeTruthy();
    expect(nameBox().value).toBe('Maya');
    expect(emailBox().value).toBe('maya@example.com');
    expect(dialog().queryByLabelText('Role')).toBeNull();
    expect(primary('Save').disabled).toBe(false);
  });

  it('sends only the name and email, to that person, and never a role', async () => {
    const u = user();
    const { onDone } = renderModal({ ...MAYA, role: 'parent' });
    await fill(u, ' Maya R ', ' maya.r@example.com ');
    await u.click(primary('Save'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.api).toHaveBeenCalledWith('PATCH', '/api/admin/people/4', {
      displayName: 'Maya R',
      email: 'maya.r@example.com',
    });
  });

  it('turns the button off when the name or email is cleared, and on again when it is fixed', async () => {
    const u = user();
    renderModal(MAYA);
    await u.clear(nameBox());
    expect(primary('Save').disabled).toBe(true);
    await u.type(nameBox(), 'M');
    expect(primary('Save').disabled).toBe(false);
    await u.clear(emailBox());
    expect(primary('Save').disabled).toBe(true);
  });

  it('keeps the button off for a stored name longer than 40 characters', () => {
    renderModal({ ...MAYA, displayName: 'x'.repeat(41) });
    expect(primary('Save').disabled).toBe(true);
  });

  it('counts the 40 characters without the spaces around a stored name', () => {
    renderModal({ ...MAYA, displayName: `  ${'x'.repeat(38)}   ` });
    expect(primary('Save').disabled).toBe(false);
  });

  it('sends a stored name and email trimmed, when they are saved as they are', async () => {
    const u = user();
    const { onDone } = renderModal({ ...MAYA, displayName: ' Maya ', email: ' maya@example.com ' });
    expect(primary('Save').disabled).toBe(false);
    await u.click(primary('Save'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.api).toHaveBeenCalledWith('PATCH', '/api/admin/people/4', {
      displayName: 'Maya',
      email: 'maya@example.com',
    });
  });
});

describe('PersonModal failures and closing', () => {
  it('says the email is in use when the Worker says so, and keeps the dialog and the typing', async () => {
    const u = user();
    mocks.api.mockRejectedValue(new ApiError(409, 'email_taken'));
    const { onDone } = renderModal();
    await fill(u, 'Leo', 'leo@example.com');
    await u.click(primary('Add person'));
    const message = await screen.findByText('That email is already in use.');
    expect(message.closest('.cds--inline-notification--error')).not.toBeNull();
    expect(onDone).not.toHaveBeenCalled();
    expect(nameBox().value).toBe('Leo');
    expect(emailBox().value).toBe('leo@example.com');
  });

  it.each([
    ['another error code', new ApiError(400, 'invalid')],
    ['a server error', new ApiError(500, 'unavailable')],
    ['a dropped connection', new Error('network')],
  ])('asks to check the name and email after %s', async (_what, error) => {
    const u = user();
    mocks.api.mockRejectedValue(error);
    renderModal();
    await fill(u, 'Leo', 'leo@example.com');
    await u.click(primary('Add person'));
    expect(
      await screen.findByText('Could not save that person. Check the name and email.'),
    ).toBeTruthy();
    expect(screen.queryByText('That email is already in use.')).toBeNull();
  });

  it('turns the button back on after a failure, and clears the message on the next try', async () => {
    const u = user();
    mocks.api.mockRejectedValueOnce(new ApiError(409, 'email_taken'));
    const { onDone } = renderModal();
    await fill(u, 'Leo', 'leo@example.com');
    await u.click(primary('Add person'));
    await screen.findByText('That email is already in use.');
    expect(primary('Add person').disabled).toBe(false);
    await u.click(primary('Add person'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('That email is already in use.')).toBeNull();
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });

  it('turns the button off while the save is out, so a double tap sends one request', async () => {
    const u = user();
    let finish: () => void = () => {};
    mocks.api.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const { onDone } = renderModal();
    await fill(u, 'Leo', 'leo@example.com');
    await u.click(primary('Add person'));
    await waitFor(() => expect(primary('Add person').disabled).toBe(true));
    await u.click(primary('Add person'));
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('closes without sending anything on Cancel', async () => {
    const u = user();
    const { onClose, onDone } = renderModal();
    await fill(u, 'Leo', 'leo@example.com');
    await u.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(mocks.api).not.toHaveBeenCalled();
  });
});
