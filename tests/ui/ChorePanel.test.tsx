// Tests for the chore form (src/web/views/ChorePanel.tsx), the side panel a parent uses to add or
// edit a chore, rendered in happy-dom (ADR 0039). Only the network is replaced: `api` is a mock.
// The form decides what a kid is paid and what bonus a streak earns, so what these tests protect is
// that the dollars a parent types become the right whole cents in the right request, that a typo
// is caught before it is sent, and that editing a chore shows what is stored and sends it back.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chore, Person } from '../../src/web/api';
import { callsTo } from './helpers';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));

vi.mock('../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/web/api')>()),
  api: apiMock,
}));

import { ApiError } from '../../src/web/api';
import { ChorePanel } from '../../src/web/views/ChorePanel';

const maya: Person = {
  id: 1,
  role: 'kid',
  displayName: 'Maya',
  email: 'maya@example.com',
  active: true,
  avatarVersion: null,
};
const sam: Person = { ...maya, id: 2, displayName: 'Sam', email: 'sam@example.com' };

function stored(over: Partial<Chore> = {}): Chore {
  return {
    id: 4,
    title: 'Laundry',
    description: 'Sort first',
    valueCents: 100,
    maxPerPeriod: 2,
    icon: null,
    category: null,
    kind: 'recurring',
    cadence: { type: 'daily' },
    endsOn: null,
    dueOn: null,
    kids: [{ id: 1, name: 'Maya' }],
    ...over,
  };
}

function renderPanel(props: { chore?: Chore | null; kids?: Person[] } = {}) {
  const fns = { onClose: vi.fn(), onArchive: vi.fn(), onSaved: vi.fn() };
  render(<ChorePanel chore={props.chore ?? null} kids={props.kids ?? [maya, sam]} {...fns} />);
  return fns;
}

const user = () => userEvent.setup();
type User = ReturnType<typeof user>;

/** One "chip" button by its text. */
const chip = (name: string) => screen.getByRole('button', { name });
/** The fieldset with this legend, so `$1.00` in the value row is not confused with the bonus row. */
function group(legend: string): HTMLElement {
  const found = screen
    .getAllByText(legend)
    .map((l) => l.closest('fieldset'))
    .find((f): f is HTMLFieldSetElement => f !== null);
  if (!found) throw new Error(`No group called "${legend}"`);
  return found;
}
const pressed = (el: HTMLElement) => el.getAttribute('aria-pressed') === 'true';
const textbox = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const save = (u: User) => u.click(screen.getByRole('button', { name: 'Save' }));

async function replace(u: User, label: string, text: string) {
  await u.clear(textbox(label));
  if (text !== '') await u.type(textbox(label), text);
}

/** The smallest valid new chore: a name, one kid and 50 cents. */
async function fillValid(u: User, over: { name?: string; kid?: string } = {}) {
  await u.type(textbox('Name'), over.name ?? 'Dishes');
  await u.click(chip(over.kid ?? 'Maya'));
  await u.click(within(group('Value')).getByRole('button', { name: '$0.50' }));
}

/** What a plain new daily chore sends. Tests change only what they are about. */
const baseBody = {
  title: 'Dishes',
  description: '',
  valueCents: 50,
  icon: null,
  category: null,
  requireNote: false,
  tiers: null,
  weeklyTargetDays: null,
  monthlyTargetWeeks: null,
  weeklyBonusCents: 0,
  streakTheme: null,
  maxPerPeriod: 1,
  kidIds: [1],
  kind: 'recurring',
  cadence: { type: 'daily' },
};

const lastBody = () => (callsTo(apiMock, 'POST')[0] ?? callsTo(apiMock, 'PUT')[0])?.[2];

beforeEach(() => {
  apiMock.mockReset();
  apiMock.mockResolvedValue({});
});

describe('ChorePanel opening', () => {
  it('opens as an empty "Add chore" form with no Archive button', () => {
    renderPanel();
    expect(screen.getAllByText('Add chore').length).toBeGreaterThan(0);
    expect(textbox('Name').value).toBe('');
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    // A new chore repeats every day, once a day, until the parent says otherwise.
    expect(pressed(chip('Every day'))).toBe(true);
    expect(screen.getByText('Times per day')).toBeTruthy();
  });

  it('opens an existing chore as "Edit chore" with an Archive button that asks the list to archive', async () => {
    const u = user();
    const { onArchive } = renderPanel({ chore: stored() });
    expect(screen.getAllByText('Edit chore').length).toBeGreaterThan(0);
    await u.click(screen.getByRole('button', { name: 'Archive' }));
    expect(onArchive).toHaveBeenCalledTimes(1);
  });

  it('closes without sending anything on Cancel', async () => {
    const u = user();
    const { onClose, onSaved } = renderPanel();
    await u.type(textbox('Name'), 'Half typed');
    await u.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('tells a household with no kids to add one, and refuses to save', async () => {
    const u = user();
    renderPanel({ kids: [] });
    expect(screen.getByText('No active kids yet. Add one in Manage people.')).toBeTruthy();
    await u.type(textbox('Name'), 'Dishes');
    await u.click(within(group('Value')).getByRole('button', { name: '$0.50' }));
    await save(u);
    expect(screen.getByText('Pick at least one kid.')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('offers only the kids it is given', () => {
    renderPanel({ kids: [maya] });
    expect(chip('Maya')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sam' })).toBeNull();
  });
});

describe('ChorePanel checking the form before sending', () => {
  it('asks for a name', async () => {
    const u = user();
    renderPanel();
    await u.click(chip('Maya'));
    await u.click(within(group('Value')).getByRole('button', { name: '$0.50' }));
    await save(u);
    expect(screen.getByText('Enter a name for the chore.')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('does not accept a name of only spaces', async () => {
    const u = user();
    renderPanel();
    await fillValid(u, { name: '    ' });
    await save(u);
    expect(screen.getByText('Enter a name for the chore.')).toBeTruthy();
  });

  it('asks for at least one kid', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Dishes');
    await u.click(within(group('Value')).getByRole('button', { name: '$0.50' }));
    await save(u);
    expect(screen.getByText('Pick at least one kid.')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('asks for at least one day when the chore repeats on certain days', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Certain days'));
    await save(u);
    expect(screen.getByText('Pick at least one day.')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it.each(['', 'abc', '-1', '1.234', '1000.01', '1,50'])(
    'refuses %j as the value',
    async (text) => {
      const u = user();
      renderPanel();
      await u.type(textbox('Name'), 'Dishes');
      await u.click(chip('Maya'));
      await replace(u, 'Custom value in dollars', text);
      await save(u);
      expect(
        screen.getByText('Enter the value as dollars, for example 2.50. The most is $1,000.00.'),
      ).toBeTruthy();
      expect(apiMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['5', 500],
    ['$5', 500],
    ['2.5', 250],
    ['0', 0],
    ['0.07', 7],
    ['1000', 100000],
  ])('turns %j into %i cents', async (text, cents) => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Dishes');
    await u.click(chip('Maya'));
    await replace(u, 'Custom value in dollars', text);
    await save(u);
    expect(lastBody()).toMatchObject({ valueCents: cents });
  });

  it.each([0, 51])('refuses %i times per period', async (times) => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await replace(u, 'Times per day', String(times));
    await save(u);
    expect(screen.getByText('Times must be a whole number from 1 to 50.')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('lets a parent raise the times per period with the plus button', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(screen.getByLabelText('Increment number'));
    await save(u);
    expect(lastBody()).toMatchObject({ maxPerPeriod: 2 });
  });

  it('clears an earlier message when the next save is tried', async () => {
    const u = user();
    renderPanel();
    await save(u);
    expect(screen.getByText('Enter a name for the chore.')).toBeTruthy();
    await fillValid(u);
    await save(u);
    await waitFor(() => expect(screen.queryByText('Enter a name for the chore.')).toBeNull());
  });
});

describe('ChorePanel creating a chore', () => {
  it('sends a plain daily chore with the dollars as whole cents, and reports it saved', async () => {
    const u = user();
    const { onSaved, onClose } = renderPanel();
    await u.type(textbox('Name'), '  Dishes  ');
    await u.click(chip('Maya'));
    await replace(u, 'Custom value in dollars', '0.5');
    await save(u);
    expect(callsTo(apiMock, 'POST')).toEqual([['POST', '/api/admin/chores', baseBody]]);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('sets the value from a quick amount and shows which one is chosen', async () => {
    const u = user();
    renderPanel();
    const value = group('Value');
    await u.click(within(value).getByRole('button', { name: '$2.00' }));
    expect(textbox('Custom value in dollars').value).toBe('2.00');
    expect(pressed(within(value).getByRole('button', { name: '$2.00' }))).toBe(true);
    expect(pressed(within(value).getByRole('button', { name: '$0.50' }))).toBe(false);
    await replace(u, 'Custom value in dollars', '0.50');
    expect(pressed(within(value).getByRole('button', { name: '$0.50' }))).toBe(true);
    expect(pressed(within(value).getByRole('button', { name: '$2.00' }))).toBe(false);
  });

  it('sends the chosen icon, category and note requirement', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(screen.getByLabelText('Dishes'));
    await u.click(chip('Kitchen'));
    await u.click(screen.getByRole('checkbox', { name: 'Require a note from the kid' }));
    await save(u);
    expect(lastBody()).toEqual({
      ...baseBody,
      icon: 'restaurant-fine',
      category: 'kitchen',
      requireNote: true,
    });
  });

  it('lets a parent undo a category or an icon by choosing it again', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Kitchen'));
    await u.click(chip('Kitchen'));
    await u.click(screen.getByLabelText('Dishes'));
    await u.click(screen.getByLabelText('Dishes'));
    await save(u);
    expect(lastBody()).toMatchObject({ icon: null, category: null });
  });

  it('assigns the chore to every kid chosen, and not to one that was chosen then unchosen', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Sam'));
    await u.click(chip('Maya'));
    await u.click(chip('Maya'));
    await save(u);
    expect(lastBody()).toMatchObject({ kidIds: [2, 1] });
  });

  it.each([
    ['Every week', { type: 'weekly' }, 'Times per week'],
    ['Every month', { type: 'monthly' }, 'Times per month'],
  ])('sends a %s chore with its cadence', async (label, cadence, perLabel) => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip(label));
    expect(screen.getByText(perLabel)).toBeTruthy();
    await save(u);
    expect(lastBody()).toEqual({ ...baseBody, cadence });
  });

  it('sends the chosen weekdays in calendar order, whatever order they were tapped', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Certain days'));
    expect(screen.getByText('Times per day')).toBeTruthy();
    const days = group('Days');
    for (const d of ['Fri', 'Mon', 'Wed', 'Sun']) {
      await u.click(within(days).getByRole('button', { name: d }));
    }
    await u.click(within(days).getByRole('button', { name: 'Wed' }));
    await save(u);
    expect(lastBody()).toEqual({ ...baseBody, cadence: { type: 'weekdays', days: [1, 5, 7] } });
  });

  it('sends a one-time chore with its due date, and no cadence or times-per box', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('One time'));
    expect(screen.queryByText(/^Times per/)).toBeNull();
    fireDate('2026-12-24');
    await save(u);
    const body = lastBody() as Record<string, unknown>;
    expect(body).toMatchObject({ kind: 'adhoc', dueOn: '2026-12-24' });
    expect(body.cadence).toBeUndefined();
  });

  it('sends a one-time chore with no deadline when the date is left blank', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('One time'));
    await save(u);
    const body = lastBody() as Record<string, unknown>;
    expect(body.kind).toBe('adhoc');
    expect('dueOn' in body).toBe(false);
  });

  function fireDate(value: string) {
    const input = textbox('Due date (optional)');
    // A date input has no typing, so set it the way the browser does.
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
});

describe('ChorePanel size tiers', () => {
  async function turnOnTiers(u: User) {
    await u.click(
      screen.getByRole('checkbox', { name: 'Size / effort tiers (e.g., Small / Medium / Large)' }),
    );
  }

  it('swaps the single value for three starter sizes', async () => {
    const u = user();
    renderPanel();
    await turnOnTiers(u);
    expect(screen.queryByLabelText('Custom value in dollars')).toBeNull();
    expect(textbox('Size 1 label').value).toBe('Small');
    expect(textbox('Size 2 label').value).toBe('Medium');
    expect(textbox('Size 3 label').value).toBe('Large');
    const values = screen.getAllByLabelText('Value ($)') as HTMLInputElement[];
    expect(values.map((v) => v.value)).toEqual(['0.25', '0.50', '1.00']);
  });

  it('sends the tiers in cents, and the cheapest one as the chore’s value', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Garden');
    await u.click(chip('Maya'));
    await turnOnTiers(u);
    await save(u);
    expect(lastBody()).toEqual({
      ...baseBody,
      title: 'Garden',
      valueCents: 25,
      tiers: [
        { label: 'Small', valueCents: 25 },
        { label: 'Medium', valueCents: 50 },
        { label: 'Large', valueCents: 100 },
      ],
    });
  });

  it('uses the cheapest tier as the value even when it is not listed first', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Garden');
    await u.click(chip('Maya'));
    await turnOnTiers(u);
    const values = screen.getAllByLabelText('Value ($)') as HTMLInputElement[];
    await u.clear(values[0] as HTMLInputElement);
    await u.type(values[0] as HTMLInputElement, '3');
    await u.clear(values[1] as HTMLInputElement);
    await u.type(values[1] as HTMLInputElement, '0.10');
    await save(u);
    expect(lastBody()).toMatchObject({ valueCents: 10 });
  });

  it('switches between the two starter sets', async () => {
    const u = user();
    renderPanel();
    await turnOnTiers(u);
    await u.click(screen.getByRole('button', { name: 'Small / Large' }));
    expect(screen.queryByLabelText('Size 3 label')).toBeNull();
    expect(textbox('Size 2 label').value).toBe('Large');
    await u.click(screen.getByRole('button', { name: 'Small / Medium / Large' }));
    expect(textbox('Size 3 label').value).toBe('Large');
  });

  it('allows between two and five sizes', async () => {
    const u = user();
    renderPanel();
    await turnOnTiers(u);
    await u.click(screen.getByRole('button', { name: 'Add size' }));
    await u.click(screen.getByRole('button', { name: 'Add size' }));
    expect(screen.getAllByLabelText(/^Size \d label$/)).toHaveLength(5);
    expect(screen.queryByRole('button', { name: 'Add size' })).toBeNull();

    await u.click(screen.getByRole('button', { name: 'Small / Large' }));
    expect(screen.queryByLabelText(/^Remove size/)).toBeNull();
  });

  it('removes the size that was asked for', async () => {
    const u = user();
    renderPanel();
    await turnOnTiers(u);
    await u.click(screen.getByLabelText('Remove size 2'));
    expect(textbox('Size 1 label').value).toBe('Small');
    expect(textbox('Size 2 label').value).toBe('Large');
    expect(screen.queryByLabelText('Size 3 label')).toBeNull();
  });

  it('asks for a label on every size', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Garden');
    await u.click(chip('Maya'));
    await turnOnTiers(u);
    await u.clear(textbox('Size 2 label'));
    await save(u);
    expect(screen.getByText('Enter a short label (1–30 characters) for size 2.')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('refuses two sizes with the same label, ignoring capitals and spaces around it', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Garden');
    await u.click(chip('Maya'));
    await turnOnTiers(u);
    await replace(u, 'Size 3 label', ' SMALL ');
    await save(u);
    expect(
      screen.getByText('Each size tier needs a unique label ("SMALL" is repeated).'),
    ).toBeTruthy();
  });

  it.each(['abc', '', '1000.01', '-2'])('refuses %j as a size’s value', async (text) => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Garden');
    await u.click(chip('Maya'));
    await turnOnTiers(u);
    const values = screen.getAllByLabelText('Value ($)') as HTMLInputElement[];
    await u.clear(values[1] as HTMLInputElement);
    if (text) await u.type(values[1] as HTMLInputElement, text);
    await save(u);
    expect(
      screen.getByText('Enter "Medium" value as dollars, for example 0.50. The most is $1,000.00.'),
    ).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('is not combined with a different amount per kid', async () => {
    const u = user();
    renderPanel();
    await u.click(chip('Maya'));
    await u.click(chip('Sam'));
    expect(screen.getByRole('checkbox', { name: 'Different amount per kid' })).toBeTruthy();
    await turnOnTiers(u);
    expect(screen.queryByRole('checkbox', { name: 'Different amount per kid' })).toBeNull();
  });

  it('turning tiers off keeps a usable value', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Garden');
    await u.click(chip('Maya'));
    await turnOnTiers(u);
    await turnOnTiers(u);
    // No value had been typed, so the form falls back to the first size's value.
    expect(textbox('Custom value in dollars').value).toBe('0.25');
    await save(u);
    expect(lastBody()).toMatchObject({ valueCents: 25, tiers: null });
  });

  it('turning tiers off leaves an already typed value alone', async () => {
    const u = user();
    renderPanel();
    await replace(u, 'Custom value in dollars', '3');
    await turnOnTiers(u);
    await turnOnTiers(u);
    expect(textbox('Custom value in dollars').value).toBe('3');
  });
});

describe('ChorePanel a different amount per kid', () => {
  const toggleName = 'Different amount per kid';

  it('is offered only when two or more kids are picked', async () => {
    const u = user();
    renderPanel();
    expect(screen.queryByRole('checkbox', { name: toggleName })).toBeNull();
    await u.click(chip('Maya'));
    expect(screen.queryByRole('checkbox', { name: toggleName })).toBeNull();
    await u.click(chip('Sam'));
    expect(screen.getByRole('checkbox', { name: toggleName })).toBeTruthy();
  });

  it('starts every kid at the current value, then pays each kid what they were given', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Mow lawn');
    await u.click(chip('Maya'));
    await u.click(chip('Sam'));
    await replace(u, 'Custom value in dollars', '2');
    await u.click(screen.getByRole('checkbox', { name: toggleName }));
    expect(screen.queryByLabelText('Custom value in dollars')).toBeNull();
    expect(textbox("Maya's value in dollars").value).toBe('2');
    expect(textbox("Sam's value in dollars").value).toBe('2');

    await replace(u, "Sam's value in dollars", '1.5');
    await save(u);
    expect(lastBody()).toMatchObject({
      valueCents: 200,
      kidValues: { 1: 200, 2: 150 },
    });
  });

  it('sends no per-kid amounts when every kid ends up with the same amount', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Mow lawn');
    await u.click(chip('Maya'));
    await u.click(chip('Sam'));
    await replace(u, 'Custom value in dollars', '2');
    await u.click(screen.getByRole('checkbox', { name: toggleName }));
    await save(u);
    const body = lastBody() as Record<string, unknown>;
    expect(body.valueCents).toBe(200);
    expect(body.kidValues).toBeUndefined();
  });

  it('can use a quick amount for one kid', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Mow lawn');
    await u.click(chip('Maya'));
    await u.click(chip('Sam'));
    await replace(u, 'Custom value in dollars', '1');
    await u.click(screen.getByRole('checkbox', { name: toggleName }));
    await u.click(within(group("Sam's value")).getByRole('button', { name: '$5.00' }));
    expect(textbox("Sam's value in dollars").value).toBe('5.00');
    expect(textbox("Maya's value in dollars").value).toBe('1');
  });

  it('names the kid whose amount is not a valid amount', async () => {
    const u = user();
    renderPanel();
    await u.type(textbox('Name'), 'Mow lawn');
    await u.click(chip('Maya'));
    await u.click(chip('Sam'));
    await replace(u, 'Custom value in dollars', '2');
    await u.click(screen.getByRole('checkbox', { name: toggleName }));
    await replace(u, "Sam's value in dollars", 'lots');
    await save(u);
    expect(
      screen.getByText("Enter Sam's value as dollars, for example 2.50. The most is $1,000.00."),
    ).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('goes back to one amount, keeping the first kid’s, when the box is unticked', async () => {
    const u = user();
    renderPanel();
    await u.click(chip('Maya'));
    await u.click(chip('Sam'));
    await replace(u, 'Custom value in dollars', '2');
    await u.click(screen.getByRole('checkbox', { name: toggleName }));
    await replace(u, "Maya's value in dollars", '3');
    await u.click(screen.getByRole('checkbox', { name: toggleName }));
    expect(textbox('Custom value in dollars').value).toBe('3');
  });

  it('goes back to one amount, keeping the remaining kid’s, when only one kid is left', async () => {
    const u = user();
    renderPanel();
    await u.click(chip('Maya'));
    await u.click(chip('Sam'));
    await replace(u, 'Custom value in dollars', '2');
    await u.click(screen.getByRole('checkbox', { name: toggleName }));
    await replace(u, "Sam's value in dollars", '4');
    await u.click(chip('Maya'));
    expect(screen.queryByRole('checkbox', { name: toggleName })).toBeNull();
    expect(textbox('Custom value in dollars').value).toBe('4');
  });

  it('gives a kid added later the value that is typed now', async () => {
    const u = user();
    const kids = [maya, sam, { ...maya, id: 3, displayName: 'Lee' }];
    render(
      <ChorePanel
        chore={null}
        kids={kids}
        onClose={vi.fn()}
        onArchive={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    await u.click(chip('Maya'));
    await u.click(chip('Sam'));
    await replace(u, 'Custom value in dollars', '2.50');
    await u.click(screen.getByRole('checkbox', { name: toggleName }));
    await u.click(chip('Lee'));
    expect(textbox("Lee's value in dollars").value).toBe('2.50');
  });
});

describe('ChorePanel streak bonus', () => {
  const habitToggle = () => screen.getByRole('checkbox', { name: 'Weekly streak goal (Mon–Sun)' });

  it('is off by default and sends no streak', async () => {
    const u = user();
    renderPanel();
    expect((habitToggle() as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText('Days per week to earn bonus')).toBeNull();
    await fillValid(u);
    await save(u);
    expect(lastBody()).toMatchObject({
      weeklyTargetDays: null,
      monthlyTargetWeeks: null,
      weeklyBonusCents: 0,
      streakTheme: null,
    });
    expect((lastBody() as Record<string, unknown>).habitKidIds).toBeUndefined();
  });

  it('starts at four days a week and a one dollar bonus, for the chosen kid', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(habitToggle());
    expect(
      pressed(within(group('Days per week to earn bonus')).getByRole('button', { name: '4 days' })),
    ).toBe(true);
    expect(textbox('Weekly bonus in dollars').value).toBe('1.00');
    await save(u);
    expect(lastBody()).toEqual({
      ...baseBody,
      weeklyTargetDays: 4,
      monthlyTargetWeeks: null,
      weeklyBonusCents: 100,
      streakTheme: null,
      habitKidIds: [1],
    });
  });

  it('sends the chosen days, bonus and artwork', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(habitToggle());
    await u.click(
      within(group('Days per week to earn bonus')).getByRole('button', { name: '6 days' }),
    );
    await u.click(within(group('End-of-week bonus')).getByRole('button', { name: '$2.00' }));
    await u.click(within(group('Streak illustration')).getByRole('button', { name: 'Piano' }));
    await save(u);
    expect(lastBody()).toMatchObject({
      weeklyTargetDays: 6,
      weeklyBonusCents: 200,
      streakTheme: 'piano',
    });
  });

  it('refuses a bonus that is not a valid amount', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(habitToggle());
    await replace(u, 'Weekly bonus in dollars', '1.999');
    await save(u);
    expect(
      screen.getByText(
        'Enter the weekly streak bonus as dollars, for example 1.00. The most is $1,000.00.',
      ),
    ).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('does not check the bonus when the streak is off', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(habitToggle());
    await replace(u, 'Weekly bonus in dollars', 'nonsense');
    await u.click(habitToggle());
    await save(u);
    expect(lastBody()).toMatchObject({ weeklyBonusCents: 0, weeklyTargetDays: null });
  });

  it('becomes a monthly streak for a weekly chore', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Every week'));
    await u.click(screen.getByRole('checkbox', { name: 'Monthly streak goal (calendar month)' }));
    expect(screen.getByText('Weeks per month to earn bonus')).toBeTruthy();
    expect(screen.queryByText('Days per week to earn bonus')).toBeNull();
    expect(
      pressed(
        within(group('Weeks per month to earn bonus')).getByRole('button', {
          name: 'Every week (4–5)',
        }),
      ),
    ).toBe(true);
    await u.click(
      within(group('Weeks per month to earn bonus')).getByRole('button', { name: '3 weeks' }),
    );
    await save(u);
    expect(lastBody()).toMatchObject({
      cadence: { type: 'weekly' },
      weeklyTargetDays: null,
      monthlyTargetWeeks: 3,
      weeklyBonusCents: 100,
    });
  });

  it('asks which kids the streak applies to when several kids have the chore', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Sam'));
    await u.click(habitToggle());
    const who = group('Apply weekly streak to');
    expect(pressed(within(who).getByRole('button', { name: 'Maya' }))).toBe(true);
    expect(pressed(within(who).getByRole('button', { name: 'Sam' }))).toBe(true);
    await u.click(within(who).getByRole('button', { name: 'Sam' }));
    await save(u);
    expect(lastBody()).toMatchObject({ kidIds: [1, 2], habitKidIds: [1] });
  });

  it('refuses a streak that applies to no kid', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Sam'));
    await u.click(habitToggle());
    const who = group('Apply weekly streak to');
    await u.click(within(who).getByRole('button', { name: 'Maya' }));
    await u.click(within(who).getByRole('button', { name: 'Sam' }));
    await save(u);
    expect(screen.getByText('Pick at least one kid for the weekly streak.')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('pays each kid their own streak bonus when asked to', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Sam'));
    await u.click(habitToggle());
    await u.click(screen.getByRole('checkbox', { name: 'Different bonus per kid' }));
    expect(screen.queryByLabelText('Weekly bonus in dollars')).toBeNull();
    expect(textbox("Maya's weekly bonus in dollars").value).toBe('1.00');
    await replace(u, "Sam's weekly bonus in dollars", '2.50');
    await save(u);
    expect(lastBody()).toMatchObject({
      weeklyBonusCents: 100,
      habitKidIds: [1, 2],
      kidWeeklyBonuses: { 1: 100, 2: 250 },
    });
  });

  it('sends no per-kid bonuses when every kid gets the same bonus', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Sam'));
    await u.click(habitToggle());
    await u.click(screen.getByRole('checkbox', { name: 'Different bonus per kid' }));
    await save(u);
    expect((lastBody() as Record<string, unknown>).kidWeeklyBonuses).toBeUndefined();
    expect(lastBody()).toMatchObject({ weeklyBonusCents: 100 });
  });

  it('names the kid whose streak bonus is not a valid amount', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Sam'));
    await u.click(habitToggle());
    await u.click(screen.getByRole('checkbox', { name: 'Different bonus per kid' }));
    await replace(u, "Sam's weekly bonus in dollars", 'x');
    await save(u);
    expect(
      screen.getByText(
        "Enter Sam's weekly bonus as dollars, for example 1.00. The most is $1,000.00.",
      ),
    ).toBeTruthy();
  });

  it('says "monthly" for a per-kid bonus on a monthly streak', async () => {
    const u = user();
    renderPanel();
    await fillValid(u);
    await u.click(chip('Sam'));
    await u.click(chip('Every week'));
    await u.click(screen.getByRole('checkbox', { name: 'Monthly streak goal (calendar month)' }));
    await u.click(screen.getByRole('checkbox', { name: 'Different bonus per kid' }));
    expect(textbox("Maya's monthly bonus in dollars")).toBeTruthy();
  });
});

describe('ChorePanel editing a chore', () => {
  it('shows what is stored', () => {
    renderPanel({
      chore: stored({
        title: 'Laundry',
        valueCents: 125,
        maxPerPeriod: 3,
        icon: 'layers',
        category: 'household',
        requireNote: true,
      }),
    });
    expect(textbox('Name').value).toBe('Laundry');
    expect(textbox('Custom value in dollars').value).toBe('1.25');
    expect((screen.getByLabelText(/^Times per day/) as HTMLInputElement).value).toBe('3');
    expect(pressed(screen.getByLabelText('Folded laundry'))).toBe(true);
    expect(pressed(chip('Household'))).toBe(true);
    expect(pressed(chip('Maya'))).toBe(true);
    expect(pressed(chip('Sam'))).toBe(false);
    expect(
      (screen.getByRole('checkbox', { name: 'Require a note from the kid' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
  });

  it('sends back what was there, with only the change, to that chore’s own address', async () => {
    const u = user();
    const { onSaved } = renderPanel({ chore: stored({ endsOn: '2027-01-31' }) });
    await replace(u, 'Name', 'Laundry day');
    await save(u);
    expect(callsTo(apiMock, 'PUT')).toEqual([
      [
        'PUT',
        '/api/admin/chores/4',
        {
          title: 'Laundry day',
          description: 'Sort first',
          valueCents: 100,
          icon: null,
          category: null,
          requireNote: false,
          tiers: null,
          weeklyTargetDays: null,
          monthlyTargetWeeks: null,
          weeklyBonusCents: 0,
          streakTheme: null,
          maxPerPeriod: 2,
          kidIds: [1],
          kind: 'recurring',
          cadence: { type: 'daily' },
          endsOn: '2027-01-31',
        },
      ],
    ]);
    expect(callsTo(apiMock, 'POST')).toHaveLength(0);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('shows a certain-days chore with its days chosen', async () => {
    const u = user();
    renderPanel({ chore: stored({ cadence: { type: 'weekdays', days: [2, 4] } }) });
    const days = group('Days');
    expect(pressed(within(days).getByRole('button', { name: 'Tue' }))).toBe(true);
    expect(pressed(within(days).getByRole('button', { name: 'Thu' }))).toBe(true);
    expect(pressed(within(days).getByRole('button', { name: 'Mon' }))).toBe(false);
    await save(u);
    expect(lastBody()).toMatchObject({ cadence: { type: 'weekdays', days: [2, 4] } });
  });

  it('shows a one-time chore with its due date', async () => {
    const u = user();
    renderPanel({ chore: stored({ kind: 'adhoc', cadence: null, dueOn: '2026-12-24' }) });
    expect(pressed(chip('One time'))).toBe(true);
    expect(textbox('Due date (optional)').value).toBe('2026-12-24');
    await save(u);
    expect(lastBody()).toMatchObject({ kind: 'adhoc', dueOn: '2026-12-24' });
  });

  it('shows the amount the one assigned kid is paid, not the chore’s base value', () => {
    renderPanel({
      chore: stored({ valueCents: 100, kids: [{ id: 1, name: 'Maya', valueCents: 300 }] }),
    });
    expect(textbox('Custom value in dollars').value).toBe('3.00');
  });

  it('shows different amounts per kid when the kids are paid differently', async () => {
    const u = user();
    renderPanel({
      chore: stored({
        valueCents: 100,
        kids: [
          { id: 1, name: 'Maya', valueCents: 100 },
          { id: 2, name: 'Sam', valueCents: 250 },
        ],
      }),
    });
    expect(
      (screen.getByRole('checkbox', { name: 'Different amount per kid' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(textbox("Maya's value in dollars").value).toBe('1.00');
    expect(textbox("Sam's value in dollars").value).toBe('2.50');
    await save(u);
    expect(lastBody()).toMatchObject({ valueCents: 100, kidValues: { 1: 100, 2: 250 } });
  });

  it('shows one amount when several kids are paid the same', () => {
    renderPanel({
      chore: stored({
        valueCents: 100,
        kids: [
          { id: 1, name: 'Maya', valueCents: 100 },
          { id: 2, name: 'Sam' },
        ],
      }),
    });
    expect(
      (screen.getByRole('checkbox', { name: 'Different amount per kid' }) as HTMLInputElement)
        .checked,
    ).toBe(false);
    expect(textbox('Custom value in dollars').value).toBe('1.00');
  });

  it('shows a tiered chore with its sizes', async () => {
    const u = user();
    renderPanel({
      chore: stored({
        valueCents: 25,
        tiers: [
          { label: 'Quick', valueCents: 25 },
          { label: 'Deep clean', valueCents: 300 },
        ],
      }),
    });
    expect(textbox('Size 1 label').value).toBe('Quick');
    expect(
      (screen.getAllByLabelText('Value ($)') as HTMLInputElement[]).map((v) => v.value),
    ).toEqual(['0.25', '3.00']);
    await save(u);
    expect(lastBody()).toMatchObject({
      valueCents: 25,
      tiers: [
        { label: 'Quick', valueCents: 25 },
        { label: 'Deep clean', valueCents: 300 },
      ],
    });
  });

  it('shows a streak chore with its goal, bonus and artwork', async () => {
    const u = user();
    renderPanel({
      chore: stored({
        weeklyTargetDays: 5,
        weeklyBonusCents: 150,
        streakTheme: 'flame',
      }),
    });
    expect(
      (screen.getByRole('checkbox', { name: 'Weekly streak goal (Mon–Sun)' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(
      pressed(within(group('Days per week to earn bonus')).getByRole('button', { name: '5 days' })),
    ).toBe(true);
    expect(textbox('Weekly bonus in dollars').value).toBe('1.50');
    expect(
      pressed(within(group('Streak illustration')).getByRole('button', { name: 'Flame' })),
    ).toBe(true);
    await save(u);
    expect(lastBody()).toMatchObject({
      weeklyTargetDays: 5,
      weeklyBonusCents: 150,
      streakTheme: 'flame',
      habitKidIds: [1],
    });
  });

  it('shows a streak that only some kids are enrolled in, with their own bonuses', async () => {
    const u = user();
    renderPanel({
      chore: stored({
        weeklyTargetDays: 3,
        weeklyBonusCents: 100,
        kids: [
          { id: 1, name: 'Maya', weeklyBonusCents: 100 },
          { id: 2, name: 'Sam', weeklyBonusCents: 400 },
        ],
      }),
    });
    expect(
      (screen.getByRole('checkbox', { name: 'Different bonus per kid' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(textbox("Sam's weekly bonus in dollars").value).toBe('4.00');
    await save(u);
    expect(lastBody()).toMatchObject({ kidWeeklyBonuses: { 1: 100, 2: 400 } });
  });

  it('shows a monthly streak on a weekly chore', () => {
    renderPanel({
      chore: stored({
        cadence: { type: 'weekly' },
        monthlyTargetWeeks: 4,
        weeklyBonusCents: 500,
      }),
    });
    expect(
      pressed(
        within(group('Weeks per month to earn bonus')).getByRole('button', { name: '4 weeks' }),
      ),
    ).toBe(true);
    expect(textbox('Monthly bonus in dollars').value).toBe('5.00');
  });
});

describe('ChorePanel saving', () => {
  it('shows Saving and ignores a second tap while the request is out', async () => {
    const u = user();
    let finish: () => void = () => undefined;
    apiMock.mockReturnValue(new Promise<void>((r) => (finish = r)));
    const { onSaved } = renderPanel();
    await fillValid(u);
    await save(u);
    const saving = await screen.findByRole('button', { name: 'Saving' });
    expect((saving as HTMLButtonElement).disabled).toBe(true);
    await u.click(saving);
    expect(callsTo(apiMock, 'POST')).toHaveLength(1);
    finish();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('saves when Enter is pressed in a text box', async () => {
    const u = user();
    const { onSaved } = renderPanel();
    await fillValid(u);
    await u.type(textbox('Name'), '{Enter}');
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(callsTo(apiMock, 'POST')).toHaveLength(1);
  });

  it.each([
    [new ApiError(409, 'invalid_kid'), 'One of the kids cannot get chores. Refresh and try.'],
    [new ApiError(404, 'not_found'), 'That chore no longer exists.'],
    [
      new ApiError(400, 'invalid_body'),
      'Could not save that chore. Check the name, value and dates.',
    ],
    [new TypeError('offline'), 'Could not save that chore. Check the name, value and dates.'],
  ])(
    'explains a failed save (%#) and leaves the form ready to try again',
    async (error, message) => {
      const u = user();
      apiMock.mockRejectedValueOnce(error);
      const { onSaved } = renderPanel();
      await fillValid(u);
      await save(u);
      expect(await screen.findByText(message)).toBeTruthy();
      expect(onSaved).not.toHaveBeenCalled();
      // The typed values are still there and Save works again.
      expect(textbox('Name').value).toBe('Dishes');
      const again = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
      expect(again.disabled).toBe(false);
      await u.click(again);
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(callsTo(apiMock, 'POST')).toHaveLength(2);
    },
  );
});
