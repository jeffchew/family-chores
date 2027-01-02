// Tests for the kid's "Send money" dialog (src/web/views/SendMoneyModal.tsx), rendered in happy-dom
// (ADR 0039). Only `api` is replaced. The dialog asks a parent to move a kid's money to another
// kid, so these tests protect: the amount sent is the dollars typed as whole cents, the kid can
// only pick from the people the Worker listed, a failure always says something and leaves the
// dialog open, and the idempotency key (kept across a retry that may have gone through, replaced
// after a definite refusal or any change of choice, never used for two sends at once).
import { render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TransferRecipient } from '../../../src/web/api';
import { callsTo, openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));

import { ApiError } from '../../../src/web/api';
import { SendMoneyModal } from '../../../src/web/views/home/SendMoneyModal';

type Props = React.ComponentProps<typeof SendMoneyModal>;

const onDone = vi.fn();
const onClose = vi.fn();

const MAYA: TransferRecipient = { id: 4, displayName: 'Maya' };
const LEO: TransferRecipient = { id: 5, displayName: 'Leo' };

/** Answers the recipient list, and lets a test decide what the POST does. */
function serve(recipients: TransferRecipient[], post: () => Promise<unknown> = async () => ({})) {
  mocks.api.mockImplementation(async (method: string) =>
    method === 'GET' ? { recipients } : post(),
  );
}

/** Renders the dialog and waits for the recipient list to load. */
async function show(over: Partial<Props> = {}) {
  render(<SendMoneyModal onDone={onDone} onClose={onClose} {...over} />);
  const dialog = within(openDialog()!);
  await waitFor(() => expect(dialog.queryByText('Loading')).toBeNull());
  return dialog;
}

const sendButton = (dialog: ReturnType<typeof within>) =>
  dialog.getByRole('button', { name: 'Send money' }) as HTMLButtonElement;

/** The body of the nth POST. */
function postBody(n: number) {
  return callsTo(mocks.api, 'POST')[n]![2] as {
    clientId: string;
    toKidId: number;
    amountCents: number;
    comment?: string;
  };
}

/** Picks the recipient and types the amount, so only the send is left. */
async function fill(
  user: ReturnType<typeof userEvent.setup>,
  dialog: ReturnType<typeof within>,
  { to = 'Leo', amount = '5' }: { to?: string; amount?: string } = {},
) {
  await user.selectOptions(dialog.getByLabelText('Send to'), to);
  await user.type(dialog.getByLabelText('Amount ($)'), amount);
}

beforeEach(() => {
  vi.clearAllMocks();
  serve([MAYA, LEO]);
});

describe('SendMoneyModal loading', () => {
  it('shows progress while the people load, then the form', async () => {
    let finish: (v: { recipients: TransferRecipient[] }) => void = () => {};
    mocks.api.mockReturnValue(new Promise((r) => (finish = r)));
    render(<SendMoneyModal onDone={onDone} onClose={onClose} />);
    const dialog = within(openDialog()!);
    expect(dialog.getByText('Loading')).toBeTruthy();
    expect(dialog.queryByLabelText('Send to')).toBeNull();
    expect(sendButton(dialog).disabled).toBe(true);
    finish({ recipients: [MAYA] });
    expect(await dialog.findByLabelText('Send to')).toBeTruthy();
    expect(dialog.queryByText('Loading')).toBeNull();
  });

  it("asks for the kid's own recipients and lists every name, never any money", async () => {
    const dialog = await show();
    expect(mocks.api).toHaveBeenCalledWith('GET', '/api/me/transfer-recipients');
    const options = within(dialog.getByLabelText('Send to')).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Choose a person', 'Maya', 'Leo']);
    expect(dialog.queryByText(/\$\d/)).toBeNull();
  });

  it('starts on "Choose a person" when there are several people', async () => {
    const dialog = await show();
    expect((dialog.getByLabelText('Send to') as HTMLSelectElement).value).toBe('');
  });

  it('picks the only person already', async () => {
    serve([MAYA]);
    const user = userEvent.setup();
    const dialog = await show();
    expect((dialog.getByLabelText('Send to') as HTMLSelectElement).value).toBe('4');
    await user.type(dialog.getByLabelText('Amount ($)'), '2');
    expect(sendButton(dialog).disabled).toBe(false);
  });

  it('says there is nobody to send to and offers no form', async () => {
    serve([]);
    const dialog = await show();
    expect(dialog.getByText('There is nobody else to send money to.')).toBeTruthy();
    expect(dialog.queryByLabelText('Send to')).toBeNull();
    expect(dialog.queryByLabelText('Amount ($)')).toBeNull();
    expect(sendButton(dialog).disabled).toBe(true);
  });

  it('says so when the people cannot be loaded, and cannot be submitted', async () => {
    mocks.api.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<SendMoneyModal onDone={onDone} onClose={onClose} />);
    const dialog = within(openDialog()!);
    expect(
      await dialog.findByText('Could not load who you can send to. Close this and try again.'),
    ).toBeTruthy();
    expect(dialog.queryByText('Loading')).toBeNull();
    expect(dialog.queryByLabelText('Send to')).toBeNull();
    expect(sendButton(dialog).disabled).toBe(true);
  });

  it('says a parent may need to approve it', async () => {
    const dialog = await show();
    expect(
      dialog.getByText('A parent may need to approve it before the money moves.'),
    ).toBeTruthy();
  });
});

describe('SendMoneyModal amount', () => {
  it('cannot be submitted until a person and an amount are chosen', async () => {
    const user = userEvent.setup();
    const dialog = await show();
    expect(sendButton(dialog).disabled).toBe(true);
    await user.selectOptions(dialog.getByLabelText('Send to'), 'Leo');
    expect(sendButton(dialog).disabled).toBe(true);
    await user.type(dialog.getByLabelText('Amount ($)'), '5');
    expect(sendButton(dialog).disabled).toBe(false);
  });

  it('cannot be submitted with an amount but no person', async () => {
    const user = userEvent.setup();
    const dialog = await show();
    await user.type(dialog.getByLabelText('Amount ($)'), '5');
    expect(sendButton(dialog).disabled).toBe(true);
  });

  it('shows no complaint before anything is typed', async () => {
    const dialog = await show();
    expect(dialog.queryByText('Enter an amount like 5 or 5.50.')).toBeNull();
  });

  it.each([['abc'], ['0'], ['0.00'], ['1.234'], ['-5'], ['5,50']])('refuses %s', async (text) => {
    const user = userEvent.setup();
    const dialog = await show();
    await fill(user, dialog, { amount: text });
    expect(dialog.getByText('Enter an amount like 5 or 5.50.')).toBeTruthy();
    expect(sendButton(dialog).disabled).toBe(true);
  });

  it.each([
    ['5', 500],
    ['5.5', 550],
    ['5.50', 550],
    ['$5', 500],
    ['0.01', 1],
    ['0.65', 65],
    ['120.99', 12_099],
  ])('sends %s dollars as %i whole cents', async (text, cents) => {
    const user = userEvent.setup();
    const dialog = await show();
    await fill(user, dialog, { amount: text });
    expect(dialog.queryByText('Enter an amount like 5 or 5.50.')).toBeNull();
    await user.click(sendButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(postBody(0).amountCents).toBe(cents);
  });
});

describe('SendMoneyModal sending', () => {
  it('posts the chosen person, amount and trimmed comment, then reports done', async () => {
    const user = userEvent.setup();
    const dialog = await show();
    await fill(user, dialog, { to: 'Leo', amount: '2.50' });
    await user.type(dialog.getByLabelText('Comment (optional)'), '  for the game  ');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.api).toHaveBeenCalledWith('POST', '/api/me/transfers', {
      clientId: expect.any(String),
      toKidId: 5,
      amountCents: 250,
      comment: 'for the game',
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('leaves the comment out when it is blank', async () => {
    const user = userEvent.setup();
    const dialog = await show();
    await fill(user, dialog);
    await user.type(dialog.getByLabelText('Comment (optional)'), '   ');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(postBody(0).comment).toBeUndefined();
  });

  it('limits the comment to 500 characters', async () => {
    const dialog = await show();
    expect(dialog.getByLabelText('Comment (optional)').getAttribute('maxlength')).toBe('500');
  });

  it('sends nothing when Cancel is pressed', async () => {
    const user = userEvent.setup();
    const dialog = await show();
    await fill(user, dialog);
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(callsTo(mocks.api, 'POST')).toHaveLength(0);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('sends once while the first send is still in flight', async () => {
    const user = userEvent.setup();
    let finish: (v: unknown) => void = () => {};
    serve([MAYA, LEO], () => new Promise((r) => (finish = r)));
    const dialog = await show();
    await fill(user, dialog);
    await user.click(sendButton(dialog));
    expect(sendButton(dialog).disabled).toBe(true);
    await user.click(sendButton(dialog));
    expect(callsTo(mocks.api, 'POST')).toHaveLength(1);
    expect(onDone).not.toHaveBeenCalled();
    finish({});
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(callsTo(mocks.api, 'POST')).toHaveLength(1);
  });
});

describe('SendMoneyModal parent preview', () => {
  const preview = { id: 9, displayName: 'Jo' };

  it("names the kid and uses the parent's routes for that kid", async () => {
    const user = userEvent.setup();
    const dialog = await show({ preview });
    expect(
      dialog.getByText('Sending for Jo. A parent may need to approve it before the money moves.'),
    ).toBeTruthy();
    expect(mocks.api).toHaveBeenCalledWith('GET', '/api/admin/kids/9/transfer-recipients');
    await fill(user, dialog);
    await user.click(sendButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.api).toHaveBeenCalledWith(
      'POST',
      '/api/admin/kids/9/transfers',
      expect.objectContaining({ toKidId: 5, amountCents: 500 }),
    );
    expect(mocks.api).not.toHaveBeenCalledWith('POST', '/api/me/transfers', expect.anything());
  });

  it("does not mention a kid's name outside a preview", async () => {
    const dialog = await show();
    expect(dialog.queryByText(/Sending for/)).toBeNull();
  });
});

describe('SendMoneyModal errors and retries', () => {
  it.each([
    [
      'insufficient',
      'You do not have that much available. Money held for a reward or another transfer cannot be sent.',
    ],
    ['not_found', 'That person cannot be sent money right now. Pick someone else.'],
    [
      'client_id_conflict',
      'That transfer may have already gone through. Close this and check your balance before trying again.',
    ],
    ['something_else', 'Could not send that. Try again.'],
  ])('a 409 %s is explained and the dialog stays open', async (code, message) => {
    const user = userEvent.setup();
    serve([MAYA, LEO], () => Promise.reject(new ApiError(409, code)));
    const dialog = await show();
    await fill(user, dialog);
    await user.click(sendButton(dialog));
    expect(await dialog.findByText(message)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(sendButton(dialog).disabled).toBe(false);
  });

  it('a network failure gets the generic message', async () => {
    const user = userEvent.setup();
    serve([MAYA, LEO], () => Promise.reject(new TypeError('Failed to fetch')));
    const dialog = await show();
    await fill(user, dialog);
    await user.click(sendButton(dialog));
    expect(await dialog.findByText('Could not send that. Try again.')).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('keeps what the kid typed after a failure', async () => {
    const user = userEvent.setup();
    serve([MAYA, LEO], () => Promise.reject(new ApiError(409, 'insufficient')));
    const dialog = await show();
    await fill(user, dialog, { to: 'Maya', amount: '7.25' });
    await user.click(sendButton(dialog));
    await dialog.findByText(/You do not have that much/);
    expect((dialog.getByLabelText('Send to') as HTMLSelectElement).value).toBe('4');
    expect((dialog.getByLabelText('Amount ($)') as HTMLInputElement).value).toBe('7.25');
  });

  it('clears the earlier message when the kid tries again', async () => {
    const user = userEvent.setup();
    let fail = true;
    serve([MAYA, LEO], () =>
      fail ? Promise.reject(new ApiError(409, 'insufficient')) : Promise.resolve({}),
    );
    const dialog = await show();
    await fill(user, dialog);
    await user.click(sendButton(dialog));
    await dialog.findByText(/You do not have that much/);
    fail = false;
    await user.click(sendButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(dialog.queryByText(/You do not have that much/)).toBeNull();
  });

  it('after a definite refusal the retry uses a new key', async () => {
    const user = userEvent.setup();
    serve([MAYA, LEO], () => Promise.reject(new ApiError(409, 'insufficient')));
    const dialog = await show();
    await fill(user, dialog);
    await user.click(sendButton(dialog));
    await dialog.findByText(/You do not have that much/);
    await user.click(sendButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(2));
    expect(postBody(1).clientId).not.toBe(postBody(0).clientId);
  });

  it.each([
    ['a lost connection', () => new TypeError('Failed to fetch')],
    ['a server error', () => new ApiError(503, 'unavailable')],
    ['a rate limit', () => new ApiError(429, 'too_many_requests')],
  ])('after %s the retry keeps the same key', async (_name, makeError) => {
    const user = userEvent.setup();
    serve([MAYA, LEO], () => Promise.reject(makeError()));
    const dialog = await show();
    await fill(user, dialog);
    await user.click(sendButton(dialog));
    await dialog.findByText('Could not send that. Try again.');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(2));
    expect(postBody(1).clientId).toBe(postBody(0).clientId);
  });

  it('a changed person, amount or comment gets a new key', async () => {
    const user = userEvent.setup();
    serve([MAYA, LEO], () => Promise.reject(new TypeError('Failed to fetch')));
    const dialog = await show();
    await fill(user, dialog, { to: 'Leo', amount: '5' });
    const send = async () => {
      await user.click(sendButton(dialog));
      await waitFor(() => expect(sendButton(dialog).disabled).toBe(false));
    };
    await send();
    await user.selectOptions(dialog.getByLabelText('Send to'), 'Maya');
    await send();
    await user.type(dialog.getByLabelText('Amount ($)'), '0');
    await send();
    await user.type(dialog.getByLabelText('Comment (optional)'), 'hi');
    await send();
    expect(postBody(1).toKidId).toBe(4);
    expect(postBody(2).amountCents).toBe(5000);
    expect(postBody(3).comment).toBe('hi');
    const keys = [0, 1, 2, 3].map((n) => postBody(n).clientId);
    expect(new Set(keys).size).toBe(4);
  });
});
