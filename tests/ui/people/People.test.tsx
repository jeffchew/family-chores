// Tests for the "Manage people" page (src/web/views/People.tsx), rendered in happy-dom (ADR 0039).
// Only `api` is replaced, and the picture cropper, which needs a real canvas that happy-dom lacks,
// is a stand-in that reports which file and which URL it was given. The real PersonModal,
// AvatarPicker, DeviceList and avatar hook are used. What these tests protect is that a parent can
// add, edit and set the picture of other people but not their own, that the demo account is read
// only, and that the devices dialog never shows one person's devices under another person's name.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Device, Person } from '../../../src/web/api';
import { callsTo, cardOf, cardOrder, openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));

vi.mock('../../../src/web/views/people/AvatarCropModal', () => ({
  AvatarCropModal: (p: {
    file: File;
    uploadPath: string;
    onClose: () => void;
    onDone: (version: number) => void;
  }) => (
    <div>
      <p>
        Cropping {p.file.name} for {p.uploadPath}
      </p>
      <button onClick={p.onClose}>Crop cancel</button>
      <button onClick={() => p.onDone(9)}>Crop done</button>
    </div>
  ),
}));

import { ApiError } from '../../../src/web/api';
import { People } from '../../../src/web/views/people/People';

const DAD: Person = {
  id: 1,
  role: 'parent',
  displayName: 'Dad',
  email: 'dad@example.com',
  active: true,
  avatarVersion: null,
};
const MAYA: Person = {
  id: 4,
  role: 'kid',
  displayName: 'Maya',
  email: 'maya@example.com',
  active: true,
  avatarVersion: 3,
};
const SAM: Person = {
  id: 5,
  role: 'kid',
  displayName: 'Sam',
  email: 'sam@example.com',
  active: false,
  avatarVersion: null,
};

const PHONE: Device = { id: 'sess/1 a', deviceLabel: 'Maya phone', createdAt: 1, lastSeenAt: 2 };
const TABLET: Device = {
  id: 'sess-2',
  deviceLabel: 'Maya tablet',
  createdAt: 1,
  lastSeenAt: 2,
  current: true,
};
const LAPTOP: Device = { id: 'sess-3', deviceLabel: 'Sam laptop', createdAt: 1, lastSeenAt: 2 };

// What the pretend server holds, and which requests it answers late or with an error.
let people: Person[];
let sessions: Record<number, Device[]>;
let failing: Set<string>;
let held: Map<string, Promise<void>>;

const GET_PEOPLE = 'GET /api/admin/people';

/** Makes the next requests with this key wait. Returns the function that lets them through. */
function hold(key: string): () => void {
  let release!: () => void;
  held.set(
    key,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  return release;
}

beforeEach(() => {
  vi.clearAllMocks();
  people = [DAD, MAYA, SAM].map((p) => ({ ...p }));
  sessions = { 4: [PHONE, TABLET], 5: [LAPTOP] };
  failing = new Set();
  held = new Map();
  mocks.api.mockImplementation(async (method: string, path: string, body?: unknown) => {
    const key = `${method} ${path}`;
    await held.get(key);
    if (failing.has(key)) throw new ApiError(500, 'boom');
    if (key === GET_PEOPLE) return { people: people.map((p) => ({ ...p })) };
    if (key === 'POST /api/admin/people') {
      const b = body as { displayName: string; email: string; role: Person['role'] };
      people.push({ id: 9, active: true, avatarVersion: null, ...b });
      return {};
    }
    const person = /^\/api\/admin\/people\/(\d+)(\/.*)?$/.exec(path);
    const target = people.find((p) => p.id === Number(person?.[1]));
    if (method === 'PATCH' && target && !person?.[2]) {
      Object.assign(target, body);
      return {};
    }
    if (method === 'DELETE' && target && person?.[2] === '/avatar') {
      target.avatarVersion = null;
      return {};
    }
    if (target && person?.[2] === '/sessions' && method === 'GET') {
      return { sessions: (sessions[target.id] ?? []).map((s) => ({ ...s })) };
    }
    const revoke = /^\/sessions\/(.+)$/.exec(person?.[2] ?? '');
    if (method === 'DELETE' && target && revoke) {
      const id = decodeURIComponent(revoke[1]!);
      sessions[target.id] = (sessions[target.id] ?? []).filter((s) => s.id !== id);
      return {};
    }
    return {};
  });
});

const user = () => userEvent.setup();

async function renderPeople(props: { meId?: number; isDemo?: boolean } = {}) {
  render(<People meId={props.meId ?? DAD.id} isDemo={props.isDemo} />);
  await screen.findByText('Dad');
}

/** A named button inside one person's card. */
const inCard = (name: string, button: string | RegExp) =>
  within(cardOf(name)).getByRole('button', { name: button }) as HTMLButtonElement;
const queryInCard = (name: string, button: string | RegExp) =>
  within(cardOf(name)).queryByRole('button', { name: button });

const dialog = () => within(openDialog()!);
const getCalls = (path: string) => callsTo(mocks.api, 'GET').filter((c) => c[1] === path);

describe('People list', () => {
  it('shows a loading note until the household arrives, then the cards', async () => {
    const release = hold(GET_PEOPLE);
    render(<People meId={1} />);
    expect(screen.getByText('Loading people')).toBeTruthy();
    expect(screen.queryByText('Dad')).toBeNull();
    release();
    await screen.findByText('Dad');
    expect(screen.queryByText('Loading people')).toBeNull();
    expect(document.querySelector('.cds--inline-notification--error')).toBeNull();
  });

  it('says so, with no cards and no loading note, when the household cannot be loaded', async () => {
    failing.add(GET_PEOPLE);
    render(<People meId={1} />);
    const message = await screen.findByText('Could not load people. Try again.');
    expect(message.closest('.cds--inline-notification--error')).not.toBeNull();
    expect(screen.queryByText('Loading people')).toBeNull();
    expect(document.querySelectorAll('.cds--card')).toHaveLength(0);
  });

  it('lists the people in the order the server sent them, with name and email', async () => {
    await renderPeople();
    expect(cardOrder(['Dad', 'Maya', 'Sam'])).toEqual(['Dad', 'Maya', 'Sam']);
    expect(within(cardOf('Maya')).getByText('maya@example.com')).toBeTruthy();
    expect(getCalls('/api/admin/people')).toHaveLength(1);
  });

  it('keeps the server order when it is not alphabetical', async () => {
    people = [SAM, DAD, MAYA];
    await renderPeople();
    expect(cardOrder(['Dad', 'Maya', 'Sam'])).toEqual(['Sam', 'Dad', 'Maya']);
  });

  it('tags each person as Parent or Kid', async () => {
    await renderPeople();
    expect(within(cardOf('Dad')).getByText('Parent')).toBeTruthy();
    expect(within(cardOf('Dad')).queryByText('Kid')).toBeNull();
    expect(within(cardOf('Maya')).getByText('Kid')).toBeTruthy();
    expect(within(cardOf('Maya')).queryByText('Parent')).toBeNull();
  });

  it('marks only a person who cannot sign in', async () => {
    await renderPeople();
    expect(within(cardOf('Sam')).getByText('Sign-in off')).toBeTruthy();
    expect(within(cardOf('Maya')).queryByText('Sign-in off')).toBeNull();
    expect(within(cardOf('Dad')).queryByText('Sign-in off')).toBeNull();
  });

  it("shows a person's picture from the parent-only route with the id and version", async () => {
    await renderPeople();
    const img = cardOf('Maya').querySelector('img');
    expect(img?.getAttribute('src')).toBe('/api/admin/people/4/avatar?u=4&v=3');
  });

  it('shows initials instead when there is no picture', async () => {
    await renderPeople();
    expect(cardOf('Sam').querySelector('img')).toBeNull();
    expect(cardOf('Sam').querySelector('.avatar-initials')?.getAttribute('data-initials')).toBe(
      'S',
    );
  });

  it('falls back to initials when the picture fails to load', async () => {
    await renderPeople();
    const img = cardOf('Maya').querySelector('img')!;
    fireEvent.error(img);
    expect(cardOf('Maya').querySelector('img')).toBeNull();
    expect(cardOf('Maya').querySelector('.avatar-initials')?.getAttribute('data-initials')).toBe(
      'M',
    );
  });
});

describe('People pictures', () => {
  it('offers Add picture when there is none, and Change and Remove when there is', async () => {
    await renderPeople();
    expect(inCard('Sam', 'Add picture')).toBeTruthy();
    expect(queryInCard('Sam', 'Remove picture')).toBeNull();
    expect(inCard('Maya', 'Change picture')).toBeTruthy();
    expect(inCard('Maya', 'Remove picture')).toBeTruthy();
    expect(queryInCard('Maya', 'Add picture')).toBeNull();
  });

  it('leaves your own picture to My settings, so your own card has no picture buttons', async () => {
    await renderPeople();
    expect(queryInCard('Dad', /picture/)).toBeNull();
    expect(cardOf('Dad').querySelector('input[type="file"]')).toBeNull();
  });

  it('opens the file chooser of that person only when the picture button is pressed', async () => {
    await renderPeople();
    const click = vi.spyOn(HTMLInputElement.prototype, 'click');
    await user().click(inCard('Sam', 'Add picture'));
    const clicked = click.mock.contexts.filter((c) => (c as HTMLInputElement).type === 'file');
    expect(clicked.map((c) => (c as HTMLInputElement).id)).toEqual(['person-5-file']);
    click.mockRestore();
  });

  it('accepts only jpeg, png and webp pictures', async () => {
    await renderPeople();
    expect(cardOf('Sam').querySelector('input[type="file"]')?.getAttribute('accept')).toBe(
      'image/jpeg,image/png,image/webp',
    );
  });

  it('removes a picture with a DELETE for that person, then reads the list again', async () => {
    await renderPeople();
    await user().click(inCard('Maya', 'Remove picture'));
    await waitFor(() => {
      expect(inCard('Maya', 'Add picture')).toBeTruthy();
    });
    expect(callsTo(mocks.api, 'DELETE')).toEqual([['DELETE', '/api/admin/people/4/avatar']]);
    expect(getCalls('/api/admin/people')).toHaveLength(2);
    expect(cardOf('Maya').querySelector('img')).toBeNull();
  });

  it('says so when the picture cannot be removed, and does not reload the list', async () => {
    failing.add('DELETE /api/admin/people/4/avatar');
    await renderPeople();
    await user().click(inCard('Maya', 'Remove picture'));
    await screen.findByText('Could not remove the picture. Try again.');
    expect(getCalls('/api/admin/people')).toHaveLength(1);
    expect(inCard('Maya', 'Remove picture')).toBeTruthy();
  });

  it('clears that message on the next attempt', async () => {
    failing.add('DELETE /api/admin/people/4/avatar');
    await renderPeople();
    const u = user();
    await u.click(inCard('Maya', 'Remove picture'));
    await screen.findByText('Could not remove the picture. Try again.');
    failing.clear();
    await u.click(inCard('Maya', 'Remove picture'));
    await waitFor(() => {
      expect(screen.queryByText('Could not remove the picture. Try again.')).toBeNull();
    });
    await waitFor(() => {
      expect(inCard('Maya', 'Add picture')).toBeTruthy();
    });
  });

  it('clears that message when a new picture is chosen', async () => {
    failing.add('DELETE /api/admin/people/4/avatar');
    await renderPeople();
    const u = user();
    await u.click(inCard('Maya', 'Remove picture'));
    await screen.findByText('Could not remove the picture. Try again.');
    await u.upload(
      cardOf('Sam').querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['x'], 'sam.png', { type: 'image/png' }),
    );
    await screen.findByText('Cropping sam.png for /api/admin/people/5/avatar');
    expect(screen.queryByText('Could not remove the picture. Try again.')).toBeNull();
  });

  it('crops a chosen file for that person, and changes nothing when the crop is cancelled', async () => {
    await renderPeople();
    const u = user();
    await u.upload(
      cardOf('Maya').querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['x'], 'face.png', { type: 'image/png' }),
    );
    await screen.findByText('Cropping face.png for /api/admin/people/4/avatar');
    await u.click(screen.getByRole('button', { name: 'Crop cancel' }));
    expect(screen.queryByText(/Cropping/)).toBeNull();
    expect(getCalls('/api/admin/people')).toHaveLength(1);
    expect(callsTo(mocks.api, 'DELETE')).toHaveLength(0);
    expect(cardOf('Maya').querySelector('img')?.getAttribute('src')).toBe(
      '/api/admin/people/4/avatar?u=4&v=3',
    );
  });

  it('lets the same file be chosen again after the crop is cancelled', async () => {
    await renderPeople();
    const u = user();
    const file = new File(['x'], 'face.png', { type: 'image/png' });
    const input = () => cardOf('Maya').querySelector<HTMLInputElement>('input[type="file"]')!;
    await u.upload(input(), file);
    await screen.findByText('Cropping face.png for /api/admin/people/4/avatar');
    await u.click(screen.getByRole('button', { name: 'Crop cancel' }));
    await u.upload(input(), file);
    await screen.findByText('Cropping face.png for /api/admin/people/4/avatar');
  });

  it('does nothing when the file chooser is closed without a choice', async () => {
    await renderPeople();
    const input = cardOf('Maya').querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [] } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/Cropping/)).toBeNull();
    expect(screen.queryByText('Could not open picture cropper.')).toBeNull();
    expect(screen.getByText('Maya')).toBeTruthy();
  });
  it('reads the list again when the crop is saved, which brings the new picture', async () => {
    await renderPeople();
    const u = user();
    await u.upload(
      cardOf('Sam').querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['x'], 'sam.webp', { type: 'image/webp' }),
    );
    await screen.findByText('Cropping sam.webp for /api/admin/people/5/avatar');
    people.find((p) => p.id === 5)!.avatarVersion = 9;
    await u.click(screen.getByRole('button', { name: 'Crop done' }));
    await waitFor(() => {
      expect(cardOf('Sam').querySelector('img')?.getAttribute('src')).toBe(
        '/api/admin/people/5/avatar?u=5&v=9',
      );
    });
    expect(screen.queryByText(/Cropping/)).toBeNull();
    expect(getCalls('/api/admin/people')).toHaveLength(2);
  });
});

describe('People add and edit', () => {
  it('opens an empty dialog for a new person, and sends nothing when it is cancelled', async () => {
    await renderPeople();
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Add a person' }));
    expect(dialog().getByText('Add a person')).toBeTruthy();
    await u.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(openDialog()).toBeNull();
    expect(callsTo(mocks.api, 'POST')).toHaveLength(0);
    expect(getCalls('/api/admin/people')).toHaveLength(1);
  });

  it('adds a person, closes the dialog and shows the new card from a fresh read', async () => {
    await renderPeople();
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Add a person' }));
    await u.type(dialog().getByLabelText('Name'), 'Zed');
    await u.type(dialog().getByLabelText('Email address'), 'zed@example.com');
    await u.click(dialog().getByRole('button', { name: 'Add person' }));
    await screen.findByText('Zed');
    expect(callsTo(mocks.api, 'POST')).toEqual([
      ['POST', '/api/admin/people', { displayName: 'Zed', email: 'zed@example.com', role: 'kid' }],
    ]);
    expect(openDialog()).toBeNull();
    expect(getCalls('/api/admin/people')).toHaveLength(2);
  });

  it('keeps the dialog open and the list unread when adding fails', async () => {
    failing.add('POST /api/admin/people');
    await renderPeople();
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Add a person' }));
    await u.type(dialog().getByLabelText('Name'), 'Zed');
    await u.type(dialog().getByLabelText('Email address'), 'zed@example.com');
    await u.click(dialog().getByRole('button', { name: 'Add person' }));
    await dialog().findByText('Could not save that person. Check the name and email.');
    expect(getCalls('/api/admin/people')).toHaveLength(1);
  });

  it('edits a person with the name and email filled in, and shows the change', async () => {
    await renderPeople();
    const u = user();
    await u.click(inCard('Maya', 'Edit'));
    expect(dialog().getByText('Edit Maya')).toBeTruthy();
    expect((dialog().getByLabelText('Name') as HTMLInputElement).value).toBe('Maya');
    expect((dialog().getByLabelText('Email address') as HTMLInputElement).value).toBe(
      'maya@example.com',
    );
    await u.clear(dialog().getByLabelText('Name'));
    await u.type(dialog().getByLabelText('Name'), 'Maya R');
    await u.click(dialog().getByRole('button', { name: 'Save' }));
    await screen.findByText('Maya R');
    expect(callsTo(mocks.api, 'PATCH')).toEqual([
      ['PATCH', '/api/admin/people/4', { displayName: 'Maya R', email: 'maya@example.com' }],
    ]);
    expect(openDialog()).toBeNull();
    expect(getCalls('/api/admin/people')).toHaveLength(2);
  });

  it('lets you edit your own card, because only the picture is left to My settings', async () => {
    await renderPeople();
    const edit = inCard('Dad', 'Edit');
    expect(edit.disabled).toBe(false);
    await user().click(edit);
    expect(dialog().getByText('Edit Dad')).toBeTruthy();
  });

  it('sends nothing when an edit is cancelled', async () => {
    await renderPeople();
    const u = user();
    await u.click(inCard('Sam', 'Edit'));
    await u.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(openDialog()).toBeNull();
    expect(callsTo(mocks.api, 'PATCH')).toHaveLength(0);
    expect(getCalls('/api/admin/people')).toHaveLength(1);
  });
});

describe('People devices', () => {
  it('cannot list your own devices here, since My settings marks the current one', async () => {
    await renderPeople();
    expect(inCard('Dad', 'Devices').disabled).toBe(true);
    expect(inCard('Maya', 'Devices').disabled).toBe(false);
    await user().click(inCard('Dad', 'Devices'));
    expect(openDialog()).toBeNull();
    expect(getCalls('/api/admin/people/1/sessions')).toHaveLength(0);
  });

  it("shows a loading note, then that person's devices", async () => {
    const release = hold('GET /api/admin/people/4/sessions');
    await renderPeople();
    await user().click(inCard('Maya', 'Devices'));
    expect(dialog().getByText('Devices for Maya')).toBeTruthy();
    expect(dialog().getByText('Loading devices')).toBeTruthy();
    release();
    await dialog().findByText('Maya phone');
    expect(dialog().queryByText('Loading devices')).toBeNull();
    expect(dialog().getByText(/Maya tablet/)).toBeTruthy();
    expect(getCalls('/api/admin/people/4/sessions')).toHaveLength(1);
  });

  it('gives the device in use no sign-out button, and every other device one', async () => {
    await renderPeople();
    await user().click(inCard('Maya', 'Devices'));
    await dialog().findByText('Maya phone');
    expect(dialog().getAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
    const phoneRow = dialog().getByText('Maya phone').closest('tr')!;
    expect(within(phoneRow).getByRole('button', { name: 'Sign out' })).toBeTruthy();
    const tabletRow = dialog()
      .getByText(/Maya tablet/)
      .closest('tr')!;
    expect(tabletRow.textContent).toContain('(This device)');
    expect(within(tabletRow).queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('says so when nobody is signed in', async () => {
    sessions[5] = [];
    await renderPeople();
    await user().click(inCard('Sam', 'Devices'));
    await dialog().findByText('No devices are signed in.');
    expect(dialog().queryByRole('table')).toBeNull();
  });

  it('closes the dialog and says why when the devices cannot be loaded', async () => {
    failing.add('GET /api/admin/people/4/sessions');
    await renderPeople();
    await user().click(inCard('Maya', 'Devices'));
    await screen.findByText('Could not load devices.');
    expect(openDialog()).toBeNull();
  });

  it("does not show the last person's devices while the next person's are loading", async () => {
    await renderPeople();
    const u = user();
    await u.click(inCard('Maya', 'Devices'));
    await dialog().findByText('Maya phone');
    await u.click(screen.getByLabelText('Close'));
    const release = hold('GET /api/admin/people/5/sessions');
    await u.click(inCard('Sam', 'Devices'));
    expect(dialog().getByText('Loading devices')).toBeTruthy();
    expect(dialog().queryByText('Maya phone')).toBeNull();
    release();
    await dialog().findByText('Sam laptop');
  });

  it('shows the page message rather than a picture message when both are set', async () => {
    failing.add('GET /api/admin/people/4/sessions');
    failing.add('DELETE /api/admin/people/4/avatar');
    await renderPeople();
    const u = user();
    await u.click(inCard('Maya', 'Devices'));
    await screen.findByText('Could not load devices.');
    await u.click(inCard('Maya', 'Remove picture'));
    await waitFor(() => {
      expect(callsTo(mocks.api, 'DELETE')).toHaveLength(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('Could not load devices.')).toBeTruthy();
    expect(screen.queryByText('Could not remove the picture. Try again.')).toBeNull();
  });
  it('closes the devices dialog with its close button', async () => {
    await renderPeople();
    const u = user();
    await u.click(inCard('Sam', 'Devices'));
    await dialog().findByText('Sam laptop');
    await u.click(screen.getByLabelText('Close'));
    expect(openDialog()).toBeNull();
  });

  it('signs a device out by its encoded id, then reads that list again', async () => {
    await renderPeople();
    const u = user();
    await u.click(inCard('Maya', 'Devices'));
    await dialog().findByText('Maya phone');
    await u.click(dialog().getByRole('button', { name: 'Sign out' }));
    await waitFor(() => {
      expect(dialog().queryByText('Maya phone')).toBeNull();
    });
    expect(callsTo(mocks.api, 'DELETE')).toEqual([
      ['DELETE', `/api/admin/people/4/sessions/${encodeURIComponent('sess/1 a')}`],
    ]);
    expect(getCalls('/api/admin/people/4/sessions')).toHaveLength(2);
    expect(dialog().getByText(/Maya tablet/)).toBeTruthy();
  });

  it('closes the dialog and says why when a device cannot be signed out, without reloading', async () => {
    failing.add(`DELETE /api/admin/people/4/sessions/${encodeURIComponent('sess/1 a')}`);
    await renderPeople();
    const u = user();
    await u.click(inCard('Maya', 'Devices'));
    await dialog().findByText('Maya phone');
    await u.click(dialog().getByRole('button', { name: 'Sign out' }));
    await screen.findByText('Could not sign that device out.');
    expect(openDialog()).toBeNull();
    expect(getCalls('/api/admin/people/4/sessions')).toHaveLength(1);
  });

  it("ignores a slow answer for the first person once the second person's dialog is open", async () => {
    const releaseMaya = hold('GET /api/admin/people/4/sessions');
    await renderPeople();
    const u = user();
    await u.click(inCard('Maya', 'Devices'));
    await u.click(inCard('Sam', 'Devices'));
    await dialog().findByText('Sam laptop');
    releaseMaya();
    await waitFor(() => {
      expect(getCalls('/api/admin/people/4/sessions')).toHaveLength(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dialog().getByText('Devices for Sam')).toBeTruthy();
    expect(dialog().getByText('Sam laptop')).toBeTruthy();
    expect(dialog().queryByText('Maya phone')).toBeNull();
  });

  it("ignores a slow failure for the first person once the second person's dialog is open", async () => {
    failing.add('GET /api/admin/people/4/sessions');
    const releaseMaya = hold('GET /api/admin/people/4/sessions');
    await renderPeople();
    const u = user();
    await u.click(inCard('Maya', 'Devices'));
    await u.click(inCard('Sam', 'Devices'));
    await dialog().findByText('Sam laptop');
    releaseMaya();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Could not load devices.')).toBeNull();
    expect(dialog().getByText('Devices for Sam')).toBeTruthy();
    expect(dialog().getByText('Sam laptop')).toBeTruthy();
  });
});

describe('People in demo mode', () => {
  it('explains that demo accounts are protected', async () => {
    await renderPeople({ isDemo: true });
    expect(screen.getByText('Demo accounts are protected.')).toBeTruthy();
  });

  it('does not show that notice for a real household', async () => {
    await renderPeople();
    expect(screen.queryByText('Demo accounts are protected.')).toBeNull();
  });

  it('has no Add a person button and no way to edit anyone', async () => {
    await renderPeople({ isDemo: true });
    expect(screen.queryByRole('button', { name: 'Add a person' })).toBeNull();
    for (const name of ['Dad', 'Maya', 'Sam']) {
      expect(inCard(name, 'Edit').disabled).toBe(true);
    }
  });

  it('has no picture buttons on any card', async () => {
    await renderPeople({ isDemo: true });
    expect(screen.queryAllByRole('button', { name: /picture/ })).toHaveLength(0);
    expect(document.querySelectorAll('input[type="file"]')).toHaveLength(0);
  });

  it("still lets you look at other people's devices", async () => {
    await renderPeople({ isDemo: true });
    expect(inCard('Maya', 'Devices').disabled).toBe(false);
    expect(inCard('Dad', 'Devices').disabled).toBe(true);
    await user().click(inCard('Maya', 'Devices'));
    await dialog().findByText('Maya phone');
  });

  it('offers the Add a person button and editing for a real household', async () => {
    await renderPeople();
    expect(screen.getByRole('button', { name: 'Add a person' })).toBeTruthy();
    expect(inCard('Maya', 'Edit').disabled).toBe(false);
  });
});
