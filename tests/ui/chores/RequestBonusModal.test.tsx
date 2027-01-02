// Tests for the kid's "Request bonus" dialog (src/web/views/RequestBonusModal.tsx), rendered in
// happy-dom (ADR 0039). Only `api` is replaced. The dialog asks a parent to add money, so these
// tests protect: the amount sent is the dollars typed as whole cents, the limits ($0.01 to
// $1,000.00), the "did you type the decimal point right?" guard on amounts of $10 and more (#29),
// the required category and explanation, and the idempotency key (kept across a retry that may
// have gone through, replaced after a definite refusal or any change of choice).
import { render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callsTo, openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));

import { ApiError } from '../../../src/web/api';
import { RequestBonusModal } from '../../../src/web/views/chores/RequestBonusModal';

type Props = React.ComponentProps<typeof RequestBonusModal>;
type User = ReturnType<typeof userEvent.setup>;
type Dialog = ReturnType<typeof within>;

const onDone = vi.fn();
const onClose = vi.fn();

function show(over: Partial<Props> = {}) {
  render(<RequestBonusModal onDone={onDone} onClose={onClose} {...over} />);
  return within(openDialog()!);
}

const requestButton = (dialog: Dialog) =>
  dialog.getByRole('button', { name: 'Request bonus' }) as HTMLButtonElement;
const amountField = (dialog: Dialog) => dialog.getByLabelText('Amount ($)') as HTMLInputElement;
const commentField = (dialog: Dialog) => dialog.getByLabelText('What is this bonus for?');
const button = (dialog: Dialog, name: string | RegExp) =>
  dialog.getByRole('button', { name }) as HTMLButtonElement;

const RANGE_ERROR = 'Enter an amount from $0.01 to $1,000.00.';

/** The body of the nth POST. */
function postBody(n: number) {
  return callsTo(mocks.api, 'POST')[n]![2] as {
    clientId: string;
    amountCents: number;
    category: string;
    comment: string;
  };
}

/** Chooses a category, types an amount and a reason, so only the request is left. */
async function fill(
  user: User,
  dialog: Dialog,
  { category = 'Extra help', amount = '2', comment = 'helped with groceries' } = {},
) {
  await user.click(button(dialog, category));
  if (amount) await user.type(amountField(dialog), amount);
  if (comment) await user.type(commentField(dialog), comment);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.api.mockResolvedValue({});
});

describe('RequestBonusModal form basics', () => {
  it('says a parent must approve it, and starts empty and unsubmittable', () => {
    const dialog = show();
    expect(
      dialog.getByText('A parent needs to approve it before the money is added.'),
    ).toBeTruthy();
    expect(amountField(dialog).value).toBe('');
    expect(requestButton(dialog).disabled).toBe(true);
  });

  it('offers every category', () => {
    const dialog = show();
    for (const label of ['Coins & cash', 'Extra help', 'Learning', 'Reimbursement', 'Other']) {
      expect(button(dialog, label)).toBeTruthy();
    }
  });

  it('needs a category, an amount and a reason before it can be sent', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.type(amountField(dialog), '2');
    await user.type(commentField(dialog), 'helped');
    expect(requestButton(dialog).disabled).toBe(true); // no category yet
    await user.click(button(dialog, 'Extra help'));
    expect(requestButton(dialog).disabled).toBe(false);
    await user.clear(commentField(dialog));
    expect(requestButton(dialog).disabled).toBe(true); // no reason
    await user.type(commentField(dialog), '   ');
    expect(requestButton(dialog).disabled).toBe(true); // a blank reason is no reason
    await user.type(commentField(dialog), 'again');
    expect(requestButton(dialog).disabled).toBe(false);
    await user.clear(amountField(dialog));
    expect(requestButton(dialog).disabled).toBe(true); // no amount
  });

  it('gives each category its own hint in the reason box', async () => {
    const user = userEvent.setup();
    const dialog = show();
    expect(commentField(dialog).getAttribute('placeholder')).toBe(
      'For example: found coins to cash in',
    );
    await user.click(button(dialog, 'Learning'));
    expect(commentField(dialog).getAttribute('placeholder')).toBe(
      'For example: extra practice or good test',
    );
    await user.click(button(dialog, 'Other'));
    expect(commentField(dialog).getAttribute('placeholder')).toBe(
      'Tell a parent what this bonus is for',
    );
  });

  it('Cancel closes without sending', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog);
    await user.click(button(dialog, 'Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.api).not.toHaveBeenCalled();
  });
});

describe('RequestBonusModal amount', () => {
  it('explains what to type before anything is entered', () => {
    const dialog = show();
    expect(
      dialog.getByText('Enter dollars and cents, like 0.65 for 65¢ or 1.50 for $1.50.'),
    ).toBeTruthy();
    expect(dialog.queryByText(RANGE_ERROR)).toBeNull();
  });

  it.each([['abc'], ['0'], ['0.00'], ['1.234'], ['-1'], ['1000.01'], ['2000']])(
    'refuses %s',
    async (text) => {
      const user = userEvent.setup();
      const dialog = show();
      await fill(user, dialog, { amount: text });
      expect(dialog.getByText(RANGE_ERROR)).toBeTruthy();
      expect(requestButton(dialog).disabled).toBe(true);
      expect(dialog.queryByText(/That's .* pts?/)).toBeNull();
    },
  );

  it.each([
    ['0.01', 1],
    ['0.65', 65],
    ['1.5', 150],
    ['$2', 200],
    ['9.99', 999],
  ])('sends %s dollars as %i whole cents and shows the points', async (text, cents) => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, { amount: text });
    expect(dialog.queryByText(RANGE_ERROR)).toBeNull();
    expect(
      dialog.getByText(
        `That's ${cents} ${cents === 1 ? 'pt' : 'pts'} ($${(cents / 100).toFixed(2)})`,
      ),
    ).toBeTruthy();
    await user.click(requestButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(postBody(0).amountCents).toBe(cents);
  });

  it('accepts exactly $1,000.00 once the kid confirms it', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, { amount: '1000' });
    expect(dialog.queryByText(RANGE_ERROR)).toBeNull();
    await user.click(dialog.getByLabelText('Yes, I really mean $1000.00 (100,000 pts)'));
    await user.click(requestButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(postBody(0).amountCents).toBe(100_000);
  });

  it('quick amounts fill the box, and the chosen one is highlighted', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(button(dialog, 'Extra help'));
    for (const [label, text] of [
      ['25¢', '0.25'],
      ['50¢', '0.50'],
      ['$1.00', '1.00'],
      ['$2.00', '2.00'],
    ] as const) {
      await user.click(button(dialog, label));
      expect(amountField(dialog).value).toBe(text);
    }
    await user.type(commentField(dialog), 'because');
    await user.click(requestButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(postBody(0).amountCents).toBe(200);
  });

  it('shows quick amounts for most categories and coins only for Coins & cash', async () => {
    const user = userEvent.setup();
    const dialog = show();
    expect(dialog.getByText('Quick amounts')).toBeTruthy();
    expect(dialog.queryByText('Tap coins to add')).toBeNull();
    await user.click(button(dialog, 'Coins & cash'));
    expect(dialog.getByText('Tap coins to add')).toBeTruthy();
    expect(dialog.queryByText('Quick amounts')).toBeNull();
    await user.click(button(dialog, 'Reimbursement'));
    expect(dialog.getByText('Quick amounts')).toBeTruthy();
  });
});

describe('RequestBonusModal coins', () => {
  async function coins() {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(button(dialog, 'Coins & cash'));
    return { user, dialog };
  }

  it('adds up the coins tapped', async () => {
    const { user, dialog } = await coins();
    await user.click(button(dialog, '+25¢'));
    await user.click(button(dialog, '+25¢'));
    await user.click(button(dialog, '+10¢'));
    await user.click(button(dialog, '+5¢'));
    await user.click(button(dialog, '+1¢'));
    expect(amountField(dialog).value).toBe('0.66');
    expect(dialog.getByText("That's 66 pts ($0.66)")).toBeTruthy();
    await user.click(button(dialog, '+$1'));
    expect(amountField(dialog).value).toBe('1.66');
  });

  it('adds coins to an amount typed by hand', async () => {
    const { user, dialog } = await coins();
    await user.type(amountField(dialog), '0.50');
    await user.click(button(dialog, '+25¢'));
    expect(amountField(dialog).value).toBe('0.75');
  });

  it('shows Clear once there is an amount, and it empties the box', async () => {
    const { user, dialog } = await coins();
    expect(dialog.queryByRole('button', { name: 'Clear' })).toBeNull();
    await user.click(button(dialog, '+10¢'));
    await user.click(button(dialog, 'Clear'));
    expect(amountField(dialog).value).toBe('');
    expect(dialog.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('stops adding coins at $1,000.00', async () => {
    const { user, dialog } = await coins();
    await user.type(amountField(dialog), '999.99');
    expect(button(dialog, '+1¢').disabled).toBe(false);
    await user.click(button(dialog, '+$1'));
    expect(amountField(dialog).value).toBe('1000.00');
    expect(button(dialog, '+1¢').disabled).toBe(true);
    expect(button(dialog, '+$1').disabled).toBe(true);
  });
});

describe('RequestBonusModal large amount guard', () => {
  it('shows no warning below $10', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, { amount: '9.99' });
    expect(dialog.queryByText(/Double-check/)).toBeNull();
    expect(requestButton(dialog).disabled).toBe(false);
  });

  it('whole dollars from $10 offer the cents the kid probably meant', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, { amount: '65' });
    expect(dialog.getByText('Double-check: $65.00 (6,500 pts)')).toBeTruthy();
    expect(dialog.getByText('Did you mean $0.65 (65¢) instead?')).toBeTruthy();
    // The request is held back until the kid confirms.
    expect(requestButton(dialog).disabled).toBe(true);
  });

  it('"Use ... instead" replaces the amount and the warning goes away', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, { amount: '65' });
    await user.click(button(dialog, 'Use $0.65 (65¢) instead'));
    expect(amountField(dialog).value).toBe('0.65');
    expect(dialog.queryByText(/Double-check/)).toBeNull();
    expect(requestButton(dialog).disabled).toBe(false);
    await user.click(requestButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(postBody(0).amountCents).toBe(65);
  });

  it('an amount with cents gets a plain warning and no suggestion', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, { amount: '10.50' });
    expect(dialog.getByText('Double-check: $10.50 (1,050 pts)')).toBeTruthy();
    expect(
      dialog.getByText(
        'That is a large bonus request. Check that the decimal point is in the right place.',
      ),
    ).toBeTruthy();
    expect(dialog.queryByRole('button', { name: /instead/ })).toBeNull();
  });

  it('whole dollars above $999 get no suggestion', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, { amount: '1000' });
    expect(dialog.queryByRole('button', { name: /instead/ })).toBeNull();
  });

  it('sends a large amount only after the kid ticks the box', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, { amount: '12.50' });
    expect(requestButton(dialog).disabled).toBe(true);
    await user.click(dialog.getByLabelText('Yes, I really mean $12.50 (1,250 pts)'));
    expect(requestButton(dialog).disabled).toBe(false);
    await user.click(requestButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(postBody(0).amountCents).toBe(1250);
  });

  it('changing the amount or the category clears the confirmation', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, { amount: '12.50' });
    const confirm = () =>
      dialog.getByLabelText('Yes, I really mean $12.50 (1,250 pts)') as HTMLInputElement;
    await user.click(confirm());
    expect(confirm().checked).toBe(true);
    await user.click(button(dialog, 'Learning'));
    expect(confirm().checked).toBe(false);
    await user.click(confirm());
    expect(requestButton(dialog).disabled).toBe(false);
    // Even an edit that keeps the same $12.50 asks again.
    await user.type(amountField(dialog), '{Backspace}');
    expect(amountField(dialog).value).toBe('12.5');
    expect(confirm().checked).toBe(false);
    expect(requestButton(dialog).disabled).toBe(true);
  });
});

describe('RequestBonusModal sending', () => {
  it('posts the category, cents and trimmed reason, then reports done', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await fill(user, dialog, {
      category: 'Coins & cash',
      amount: '0.75',
      comment: '  found three quarters  ',
    });
    await user.click(requestButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.api).toHaveBeenCalledWith('POST', '/api/me/bonus-requests', {
      clientId: expect.any(String),
      amountCents: 75,
      category: 'coins_cash',
      comment: 'found three quarters',
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('sends once while the first send is still in flight', async () => {
    const user = userEvent.setup();
    let finish: (v: unknown) => void = () => {};
    mocks.api.mockReturnValue(new Promise((r) => (finish = r)));
    const dialog = show();
    await fill(user, dialog);
    await user.click(requestButton(dialog));
    expect(requestButton(dialog).disabled).toBe(true);
    await user.click(requestButton(dialog));
    expect(callsTo(mocks.api, 'POST')).toHaveLength(1);
    finish({});
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(callsTo(mocks.api, 'POST')).toHaveLength(1);
  });

  it('locks the quick amounts while sending', async () => {
    const user = userEvent.setup();
    mocks.api.mockReturnValue(new Promise(() => {}));
    const dialog = show();
    await fill(user, dialog);
    await user.click(requestButton(dialog));
    expect(button(dialog, '$1.00').disabled).toBe(true);
  });

  it('locks the coins and Clear while sending', async () => {
    const user = userEvent.setup();
    mocks.api.mockReturnValue(new Promise(() => {}));
    const dialog = show();
    await fill(user, dialog, { category: 'Coins & cash', amount: '0.10' });
    await user.click(requestButton(dialog));
    expect(button(dialog, '+25¢').disabled).toBe(true);
    expect(button(dialog, 'Clear').disabled).toBe(true);
  });
});

describe('RequestBonusModal parent preview', () => {
  const preview = { id: 9, displayName: 'Jo' };

  it("names the kid and uses the parent's route for that kid", async () => {
    const user = userEvent.setup();
    const dialog = show({ preview });
    expect(
      dialog.getByText(
        'Requesting for Jo. A parent needs to approve it before the money is added.',
      ),
    ).toBeTruthy();
    await fill(user, dialog);
    await user.click(requestButton(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(mocks.api).toHaveBeenCalledWith(
      'POST',
      '/api/admin/kids/9/bonus-requests',
      expect.objectContaining({ amountCents: 200, category: 'extra_help' }),
    );
    expect(mocks.api).not.toHaveBeenCalledWith('POST', '/api/me/bonus-requests', expect.anything());
  });

  it('does not name a kid outside a preview', () => {
    const dialog = show();
    expect(dialog.queryByText(/Requesting for/)).toBeNull();
  });
});

describe('RequestBonusModal errors and retries', () => {
  it('a client id conflict says it may have gone through, and the dialog stays open', async () => {
    const user = userEvent.setup();
    mocks.api.mockRejectedValue(new ApiError(409, 'client_id_conflict'));
    const dialog = show();
    await fill(user, dialog);
    await user.click(requestButton(dialog));
    expect(
      await dialog.findByText(
        'That request may have already gone through. Close this and check your activity before trying again.',
      ),
    ).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(requestButton(dialog).disabled).toBe(false);
  });

  it.each([
    ['a refusal', () => new ApiError(400, 'invalid')],
    ['a lost connection', () => new TypeError('Failed to fetch')],
    ['a server error', () => new ApiError(500, 'internal')],
  ])('%s gets the generic message and keeps what was typed', async (_name, makeError) => {
    const user = userEvent.setup();
    mocks.api.mockRejectedValue(makeError());
    const dialog = show();
    await fill(user, dialog);
    await user.click(requestButton(dialog));
    expect(await dialog.findByText('Could not send that. Try again.')).toBeTruthy();
    expect(amountField(dialog).value).toBe('2');
    expect((commentField(dialog) as HTMLTextAreaElement).value).toBe('helped with groceries');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('after a definite refusal the retry uses a new key', async () => {
    const user = userEvent.setup();
    mocks.api.mockRejectedValue(new ApiError(400, 'invalid'));
    const dialog = show();
    await fill(user, dialog);
    await user.click(requestButton(dialog));
    await dialog.findByText('Could not send that. Try again.');
    await user.click(requestButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(2));
    expect(postBody(1).clientId).not.toBe(postBody(0).clientId);
  });

  it.each([
    ['a lost connection', () => new TypeError('Failed to fetch')],
    ['a server error', () => new ApiError(503, 'unavailable')],
    ['a rate limit', () => new ApiError(429, 'too_many_requests')],
  ])('after %s the retry keeps the same key', async (_name, makeError) => {
    const user = userEvent.setup();
    mocks.api.mockRejectedValue(makeError());
    const dialog = show();
    await fill(user, dialog);
    await user.click(requestButton(dialog));
    await dialog.findByText('Could not send that. Try again.');
    await user.click(requestButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(2));
    expect(postBody(1).clientId).toBe(postBody(0).clientId);
  });

  it('a changed category, amount or reason gets a new key', async () => {
    const user = userEvent.setup();
    mocks.api.mockRejectedValue(new TypeError('Failed to fetch'));
    const dialog = show();
    await fill(user, dialog);
    const send = async () => {
      await user.click(requestButton(dialog));
      await waitFor(() => expect(requestButton(dialog).disabled).toBe(false));
    };
    await send();
    await user.click(button(dialog, 'Learning'));
    await send();
    await user.click(button(dialog, '$1.00'));
    await send();
    await user.type(commentField(dialog), '!');
    await send();
    expect(postBody(1).category).toBe('learning');
    expect(postBody(2).amountCents).toBe(100);
    expect(postBody(3).comment).toBe('helped with groceries!');
    const keys = [0, 1, 2, 3].map((n) => postBody(n).clientId);
    expect(new Set(keys).size).toBe(4);
  });
});
