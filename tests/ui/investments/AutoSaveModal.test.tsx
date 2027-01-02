// Tests for the Auto-save rule dialog (src/web/views/AutoSaveModal.tsx), rendered in happy-dom
// (ADR 0039). Only the one network call is replaced. The rule it saves decides how much of every
// approved chore goes straight into Savings, so these tests protect: the rule that is sent is the
// rule on screen (percent as a whole number, cushion in cents), a rule that cannot be valid cannot be
// saved, the example amount matches the server's sweep math, and a failed save keeps the dialog open.
import { render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetAutoSaveResponse } from '../../../src/web/api';
import { openDialog } from '../helpers';

const mocks = vi.hoisted(() => ({ setKidAutoSave: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  setKidAutoSave: mocks.setKidAutoSave,
}));

import { AutoSaveModal } from '../../../src/web/views/investments/AutoSaveModal';

type Props = React.ComponentProps<typeof AutoSaveModal>;

const onClose = vi.fn();
const onDone = vi.fn();

function show(over: Partial<Props> = {}) {
  render(
    <AutoSaveModal
      current={{ mode: 'off', value: 0 }}
      availableCents={500}
      onClose={onClose}
      onDone={onDone}
      {...over}
    />,
  );
  return within(openDialog()!);
}

const PERCENT_LABEL = /Percent of each approved chore\/bonus/;
const KEEP_LABEL = /Keep up to this much in Spendable/;

function saved(autoSave: SetAutoSaveResponse['autoSave']): SetAutoSaveResponse {
  return { autoSave } as SetAutoSaveResponse;
}

/** A promise the test settles by hand, to look at the dialog while a save is in flight. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.setKidAutoSave.mockImplementation(async (config) => saved(config));
});

describe('AutoSaveModal opening', () => {
  it('opens as "Auto-save to Savings" for the kid, with the three rules and the first one picked', () => {
    const dialog = show();
    expect(dialog.getByText('Auto-save to Savings')).toBeTruthy();
    for (const label of ['Off', '% of earnings', 'Keep Spendable cushion']) {
      expect(dialog.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(dialog.getByRole('button', { name: 'Off' }).getAttribute('aria-pressed')).toBe('true');
    expect(dialog.getByRole('button', { name: '% of earnings' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
  });

  it('names the kid when a parent opens it from View as kid', () => {
    const dialog = show({ preview: { id: 7, displayName: 'Maya', avatarVersion: null } });
    expect(dialog.getByText('Auto-save for Maya')).toBeTruthy();
  });

  it('opens on the rule the kid already has', () => {
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    expect(dialog.getByRole('button', { name: '% of earnings' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect((dialog.getByLabelText(PERCENT_LABEL) as HTMLInputElement).value).toBe('30');
  });

  it('shows an existing cushion in dollars', () => {
    const dialog = show({ current: { mode: 'keep_spendable', value: 350 } });
    expect((dialog.getByLabelText(KEEP_LABEL) as HTMLInputElement).value).toBe('3.50');
  });

  it('shows no amount fields and no example while the rule is Off', () => {
    const dialog = show();
    expect(dialog.queryByLabelText(PERCENT_LABEL)).toBeNull();
    expect(dialog.queryByLabelText(KEEP_LABEL)).toBeNull();
    expect(dialog.queryByText(/^\+.* to Savings$/)).toBeNull();
  });

  it('starts a new percent rule at 50 and a new cushion at $2.00', async () => {
    const user = userEvent.setup();
    const dialog = show();
    await user.click(dialog.getByRole('button', { name: '% of earnings' }));
    expect((dialog.getByLabelText(PERCENT_LABEL) as HTMLInputElement).value).toBe('50');
    await user.click(dialog.getByRole('button', { name: 'Keep Spendable cushion' }));
    expect((dialog.getByLabelText(KEEP_LABEL) as HTMLInputElement).value).toBe('2.00');
  });

  it('starts at 50, not 0, when an old percent rule has no usable value', () => {
    const dialog = show({ current: { mode: 'percent', value: 0 } });
    expect((dialog.getByLabelText(PERCENT_LABEL) as HTMLInputElement).value).toBe('50');
  });

  it('keeps what was typed for one rule when the kid looks at another and comes back', async () => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    await user.click(dialog.getByRole('button', { name: 'Keep Spendable cushion' }));
    await user.click(dialog.getByRole('button', { name: '% of earnings' }));
    expect((dialog.getByLabelText(PERCENT_LABEL) as HTMLInputElement).value).toBe('30');
  });
});

describe('AutoSaveModal percent rule', () => {
  it('sends the percent as a whole number', async () => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    const input = dialog.getByLabelText(PERCENT_LABEL);
    await user.clear(input);
    await user.type(input, '40');
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith({ mode: 'percent', value: 40 }, undefined);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ mode: 'percent', value: 40 }));
  });

  it('has quick percentages that fill the field and mark the one in use', async () => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    for (const pct of [25, 50, 75, 100]) {
      expect(dialog.getByRole('button', { name: `${pct}%` })).toBeTruthy();
    }
    // 30 is not a preset, so none is marked.
    expect(dialog.getByRole('button', { name: '25%' }).className).toContain('tertiary');
    await user.click(dialog.getByRole('button', { name: '75%' }));
    expect((dialog.getByLabelText(PERCENT_LABEL) as HTMLInputElement).value).toBe('75');
    expect(dialog.getByRole('button', { name: '75%' }).className).toContain('primary');
    expect(dialog.getByRole('button', { name: '75%' }).className).not.toContain('tertiary');
    expect(dialog.getByRole('button', { name: '25%' }).className).toContain('tertiary');
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith({ mode: 'percent', value: 75 }, undefined);
  });

  it('ignores spaces around the number', async () => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    const input = dialog.getByLabelText(PERCENT_LABEL);
    await user.clear(input);
    await user.type(input, ' 40 ');
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith({ mode: 'percent', value: 40 }, undefined);
  });

  it.each(['1', '100'])('accepts %s as the lowest and highest percent', async (text) => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    const input = dialog.getByLabelText(PERCENT_LABEL);
    await user.clear(input);
    await user.type(input, text);
    const save = dialog.getByRole('button', { name: 'Save rule' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await user.click(save);
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith(
      { mode: 'percent', value: Number(text) },
      undefined,
    );
  });

  it.each(['0', '101', '999', '1000', '5.5', '-5', 'abc', '5%', '1 0'])(
    'will not save "%s" and says why',
    async (text) => {
      const user = userEvent.setup();
      const dialog = show({ current: { mode: 'percent', value: 30 } });
      const input = dialog.getByLabelText(PERCENT_LABEL);
      await user.clear(input);
      await user.type(input, text);
      expect(
        (dialog.getByRole('button', { name: 'Save rule' }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(dialog.getByText('Enter a whole number from 1 to 100.')).toBeTruthy();
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(dialog.queryByText(/Example: next/)).toBeNull();
    },
  );

  it('will not save a blank field, but does not scold for it', async () => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    await user.clear(dialog.getByLabelText(PERCENT_LABEL));
    expect((dialog.getByRole('button', { name: 'Save rule' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(dialog.queryByText('Enter a whole number from 1 to 100.')).toBeNull();
  });

  it('shows what the next $1.00 chore would move to Savings, rounded down to the cent', async () => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    expect(dialog.getByText('+$0.30 to Savings')).toBeTruthy();
    expect(
      dialog.getByText(
        'Moves 30% of each approved chore or bonus straight into Savings automatically.',
      ),
    ).toBeTruthy();
    const input = dialog.getByLabelText(PERCENT_LABEL);
    await user.clear(input);
    await user.type(input, '100');
    expect(dialog.getByText('+$1.00 to Savings')).toBeTruthy();
    await user.clear(input);
    await user.type(input, '1');
    expect(dialog.getByText('+$0.01 to Savings')).toBeTruthy();
  });

  it('shows the example for the percent even when Spendable is empty', () => {
    // The example adds the $1.00 chore to what is there, so the kid always has the $1.00 to sweep from.
    const dialog = show({ current: { mode: 'percent', value: 50 }, availableCents: 0 });
    expect(dialog.getByText('+$0.50 to Savings')).toBeTruthy();
  });
});

describe('AutoSaveModal cushion rule', () => {
  async function openCushion(user: ReturnType<typeof userEvent.setup>, over: Partial<Props> = {}) {
    const dialog = show({ current: { mode: 'keep_spendable', value: 200 }, ...over });
    return { dialog, input: dialog.getByLabelText(KEEP_LABEL) };
  }

  it('sends the cushion in cents', async () => {
    const user = userEvent.setup();
    const { dialog, input } = await openCushion(user);
    await user.clear(input);
    await user.type(input, '3.50');
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith(
      { mode: 'keep_spendable', value: 350 },
      undefined,
    );
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith({ mode: 'keep_spendable', value: 350 }),
    );
  });

  it('has quick amounts that fill the field and mark the one in use', async () => {
    const user = userEvent.setup();
    const { dialog, input } = await openCushion(user);
    for (const label of ['$0.00', '$1.00', '$2.00', '$5.00', '$10.00']) {
      expect(dialog.getByRole('button', { name: label })).toBeTruthy();
    }
    // The current $2.00 is marked, the rest are not.
    expect(dialog.getByRole('button', { name: '$2.00' }).className).not.toContain('tertiary');
    expect(dialog.getByRole('button', { name: '$5.00' }).className).toContain('tertiary');
    await user.click(dialog.getByRole('button', { name: '$5.00' }));
    expect((input as HTMLInputElement).value).toBe('5.00');
    expect(dialog.getByRole('button', { name: '$5.00' }).className).not.toContain('tertiary');
    expect(dialog.getByRole('button', { name: '$2.00' }).className).toContain('tertiary');
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith(
      { mode: 'keep_spendable', value: 500 },
      undefined,
    );
  });

  it('can keep nothing, which sweeps everything', async () => {
    const user = userEvent.setup();
    const { dialog } = await openCushion(user);
    await user.click(dialog.getByRole('button', { name: '$0.00' }));
    expect(dialog.getByText('+$6.00 to Savings')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith(
      { mode: 'keep_spendable', value: 0 },
      undefined,
    );
  });

  it.each([
    ['5', 500],
    ['$5', 500],
    ['5.5', 550],
    ['0.05', 5],
    ['1000', 100_000],
    ['1000.00', 100_000],
  ])('accepts "%s" as %i cents', async (text, cents) => {
    const user = userEvent.setup();
    const { dialog, input } = await openCushion(user);
    await user.clear(input);
    await user.type(input, text);
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith(
      { mode: 'keep_spendable', value: cents },
      undefined,
    );
  });

  it.each(['1000.01', '1001', '-1', '1.234', 'abc', '1,000'])(
    'will not save "%s" and says why',
    async (text) => {
      const user = userEvent.setup();
      const { dialog, input } = await openCushion(user);
      await user.clear(input);
      await user.type(input, text);
      expect(
        (dialog.getByRole('button', { name: 'Save rule' }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(dialog.getByText('Enter an amount from $0.00 to $1,000.00.')).toBeTruthy();
      expect(dialog.queryByText(/Example: next/)).toBeNull();
    },
  );

  it('will not save a blank field, but does not scold for it', async () => {
    const user = userEvent.setup();
    const { dialog, input } = await openCushion(user);
    await user.clear(input);
    expect((dialog.getByRole('button', { name: 'Save rule' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(dialog.queryByText('Enter an amount from $0.00 to $1,000.00.')).toBeNull();
  });

  it('shows what the next $1.00 chore would move, keeping the cushion in Spendable', () => {
    // $5.00 in Spendable plus the $1.00 chore is $6.00. Keeping $2.00 sweeps $4.00.
    const dialog = show({
      current: { mode: 'keep_spendable', value: 200 },
      availableCents: 500,
    });
    expect(dialog.getByText('+$4.00 to Savings')).toBeTruthy();
    expect(
      dialog.getByText(
        'Whenever a chore or bonus is approved, keeps up to $2.00 available in Spendable and sweeps the rest into Savings.',
      ),
    ).toBeTruthy();
  });

  it('shows nothing moving when Spendable is already under the cushion', () => {
    const dialog = show({
      current: { mode: 'keep_spendable', value: 1000 },
      availableCents: 0,
    });
    expect(dialog.getByText('+$0.00 to Savings')).toBeTruthy();
  });

  it('shows the example change when the amount is edited', async () => {
    const user = userEvent.setup();
    const { dialog, input } = await openCushion(user, { availableCents: 150 });
    // $1.50 + $1.00 = $2.50, keep $2.00 -> $0.50.
    expect(dialog.getByText('+$0.50 to Savings')).toBeTruthy();
    await user.clear(input);
    await user.type(input, '1');
    expect(dialog.getByText('+$1.50 to Savings')).toBeTruthy();
  });
});

describe('AutoSaveModal turning it off', () => {
  it('sends the Off rule with a zero value', async () => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    await user.click(dialog.getByRole('button', { name: 'Off' }));
    expect(dialog.queryByLabelText(PERCENT_LABEL)).toBeNull();
    expect(dialog.queryByText(/Example: next/)).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith({ mode: 'off', value: 0 }, undefined);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ mode: 'off', value: 0 }));
  });

  it('can still turn off while a typed value is invalid', async () => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    const input = dialog.getByLabelText(PERCENT_LABEL);
    await user.clear(input);
    await user.type(input, '500');
    expect((dialog.getByRole('button', { name: 'Save rule' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.click(dialog.getByRole('button', { name: 'Off' }));
    expect((dialog.getByRole('button', { name: 'Save rule' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe('AutoSaveModal saving', () => {
  it('saves the rule for the kid being viewed when a parent is previewing', async () => {
    const user = userEvent.setup();
    const dialog = show({
      current: { mode: 'percent', value: 30 },
      preview: { id: 7, displayName: 'Maya', avatarVersion: null },
    });
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledWith({ mode: 'percent', value: 30 }, 7);
  });

  it('hands the rule the server saved, not the one typed, to the screen behind', async () => {
    const user = userEvent.setup();
    mocks.setKidAutoSave.mockResolvedValue(saved({ mode: 'percent', value: 60 }));
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ mode: 'percent', value: 60 }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('locks the dialog while saving, and sends only once', async () => {
    const user = userEvent.setup();
    const pending = deferred<SetAutoSaveResponse>();
    mocks.setKidAutoSave.mockReturnValue(pending.promise);
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    const busy = dialog.getByRole('button', { name: 'Saving...' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect((dialog.getByLabelText(PERCENT_LABEL) as HTMLInputElement).disabled).toBe(true);
    expect((dialog.getByRole('button', { name: '25%' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(busy);
    expect(mocks.setKidAutoSave).toHaveBeenCalledTimes(1);
    // Cancel does nothing while the save is in flight, so the kid cannot walk away mid-save.
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).not.toHaveBeenCalled();
    pending.resolve(saved({ mode: 'percent', value: 30 }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('locks the cushion field and quick amounts while saving', async () => {
    const user = userEvent.setup();
    const pending = deferred<SetAutoSaveResponse>();
    mocks.setKidAutoSave.mockReturnValue(pending.promise);
    const dialog = show({ current: { mode: 'keep_spendable', value: 200 } });
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect((dialog.getByLabelText(KEEP_LABEL) as HTMLInputElement).disabled).toBe(true);
    expect((dialog.getByRole('button', { name: '$5.00' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    pending.resolve(saved({ mode: 'keep_spendable', value: 200 }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('keeps the dialog open with the rule intact when the save fails, and lets the kid retry', async () => {
    const user = userEvent.setup();
    mocks.setKidAutoSave.mockRejectedValueOnce(new Error('offline'));
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    expect(await dialog.findByText('Could not save your Auto-save rule. Try again.')).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect((dialog.getByLabelText(PERCENT_LABEL) as HTMLInputElement).value).toBe('30');
    const retry = dialog.getByRole('button', { name: 'Save rule' }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    await user.click(retry);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ mode: 'percent', value: 30 }));
    expect(mocks.setKidAutoSave).toHaveBeenCalledTimes(2);
    expect(dialog.queryByText('Could not save your Auto-save rule. Try again.')).toBeNull();
  });

  it('clears an old error when the kid picks a different rule', async () => {
    const user = userEvent.setup();
    mocks.setKidAutoSave.mockRejectedValueOnce(new Error('offline'));
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    await user.click(dialog.getByRole('button', { name: 'Save rule' }));
    await dialog.findByText('Could not save your Auto-save rule. Try again.');
    await user.click(dialog.getByRole('button', { name: 'Off' }));
    expect(dialog.queryByText('Could not save your Auto-save rule. Try again.')).toBeNull();
  });

  it('shows no error before anything was tried', () => {
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    expect(dialog.queryByText(/Could not save/)).toBeNull();
  });
});

describe('AutoSaveModal closing', () => {
  it('closes with Cancel without saving', async () => {
    const user = userEvent.setup();
    const dialog = show({ current: { mode: 'percent', value: 30 } });
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.setKidAutoSave).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('closes with Escape', async () => {
    const user = userEvent.setup();
    show({ current: { mode: 'percent', value: 30 } });
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
    expect(mocks.setKidAutoSave).not.toHaveBeenCalled();
  });
});
