// Tests for ProfileMenu.tsx (ADR 0025): who is shown, which choices each role gets, and that a
// choice is reported once and closes the panel. App.tsx owns the state, so these are callbacks.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { HouseholdProfileSummary, Me } from '../../../src/web/api';
import { ProfileMenu } from '../../../src/web/components/ProfileMenu';
import type { PreviewKid } from '../../../src/web/views/people/ViewAsKid';

const parent: Me = { id: 1, role: 'parent', displayName: 'Alex', avatarVersion: null };
const kid: Me = { id: 2, role: 'kid', displayName: 'Maya', avatarVersion: null };
const kids: PreviewKid[] = [
  { id: 2, displayName: 'Maya', avatarVersion: null },
  { id: 3, displayName: 'Leo', avatarVersion: 7 },
];
const siblings: HouseholdProfileSummary[] = [
  {
    id: 3,
    displayName: 'Leo',
    avatarVersion: 7,
    featuredTitle: 'Winter Mozart',
    totalEarnedBadges: 2,
  },
];

function setup(
  me: Me,
  previewable: PreviewKid[] = [],
  siblingProfiles: HouseholdProfileSummary[] = [],
) {
  const handlers = {
    onTheme: vi.fn(),
    onOpenProfile: vi.fn(),
    onMySettings: vi.fn(),
    onSignOut: vi.fn(),
    onViewAs: vi.fn(),
  };
  render(
    <ProfileMenu
      me={me}
      kids={previewable}
      siblingProfiles={siblingProfiles}
      themeSetting="dark"
      {...handlers}
    />,
  );
  return handlers;
}

const trigger = () => screen.getByLabelText('Profile menu');
const isOpen = () => trigger().getAttribute('aria-expanded') === 'true';
const item = (name: string | RegExp) => screen.getByText(name).closest('button') as HTMLElement;

describe('ProfileMenu', () => {
  it('starts closed and toggles from the avatar button', async () => {
    const user = userEvent.setup();
    setup(parent);
    expect(isOpen()).toBe(false);
    await user.click(trigger());
    expect(isOpen()).toBe(true);
    await user.click(trigger());
    expect(isOpen()).toBe(false);
  });

  it("shows the signed-in person's name and role", () => {
    setup(parent);
    expect(screen.getByText('Alex')).toBeTruthy();
    expect(screen.getByText('Parent')).toBeTruthy();
  });

  it('labels a kid as a kid', () => {
    setup(kid);
    expect(screen.getByText('Maya')).toBeTruthy();
    expect(screen.getByText('Kid')).toBeTruthy();
    expect(screen.queryByText('Parent')).toBeNull();
  });

  it('reports My settings once and closes', async () => {
    const user = userEvent.setup();
    const h = setup(parent);
    await user.click(trigger());
    await user.click(item('My settings'));
    expect(h.onMySettings).toHaveBeenCalledTimes(1);
    expect(h.onSignOut).not.toHaveBeenCalled();
    expect(isOpen()).toBe(false);
  });

  it('reports Sign out once and closes', async () => {
    const user = userEvent.setup();
    const h = setup(kid);
    await user.click(trigger());
    await user.click(item('Sign out'));
    expect(h.onSignOut).toHaveBeenCalledTimes(1);
    expect(h.onMySettings).not.toHaveBeenCalled();
    expect(isOpen()).toBe(false);
  });

  it('lists one "View as" per kid for a parent and reports the kid that was picked', async () => {
    const user = userEvent.setup();
    const h = setup(parent, kids);
    await user.click(trigger());
    expect(screen.getByText('View as Maya')).toBeTruthy();
    expect(screen.getByText('View as Leo')).toBeTruthy();
    await user.click(item('View as Leo'));
    expect(h.onViewAs).toHaveBeenCalledTimes(1);
    expect(h.onViewAs).toHaveBeenCalledWith(kids[1]);
    expect(isOpen()).toBe(false);
  });

  it('has no "View as" for a parent with no active kids', () => {
    setup(parent, []);
    expect(screen.queryByText(/^View as /)).toBeNull();
  });

  it('never shows "View as" to a kid, even when given kids', () => {
    setup(kid, kids);
    expect(screen.queryByText(/^View as /)).toBeNull();
  });

  it('reports the theme that was picked, for each of the other two choices', async () => {
    const user = userEvent.setup();
    const h = setup(parent);
    await user.click(trigger());
    // happy-dom has no layout, so Carbon's tooltips leave the names of these buttons empty for a
    // role query. They are found by their aria-label instead.
    await user.click(screen.getByLabelText('Light'));
    await user.click(screen.getByLabelText('System'));
    expect(h.onTheme.mock.calls.map((c) => c[0])).toEqual(['light', 'system']);
  });

  it('marks the saved theme as the selected switch', () => {
    setup(parent);
    const selected = screen
      .getAllByRole('tab', { hidden: true })
      .filter((t) => t.getAttribute('aria-selected') === 'true');
    expect(selected.map((t) => t.getAttribute('aria-label'))).toEqual(['Dark']);
  });

  it('offers My profile and sibling profile shortcuts to a kid (ADR 0046)', async () => {
    const user = userEvent.setup();
    const h = setup(kid, [], siblings);
    await user.click(trigger());
    await user.click(item('My profile'));
    expect(h.onOpenProfile).toHaveBeenCalledWith(kid.id);
    expect(isOpen()).toBe(false);

    await user.click(trigger());
    await user.click(item("Leo's profile"));
    expect(h.onOpenProfile).toHaveBeenCalledWith(3);
    expect(isOpen()).toBe(false);
  });

  it('hides Kid profiles for a parent with no active kids', () => {
    setup(parent, []);
    expect(screen.queryByText('Kid profiles')).toBeNull();
  });

  it('offers Kid profiles to a parent when active kids exist', async () => {
    const user = userEvent.setup();
    const h = setup(parent, kids);
    await user.click(trigger());
    await user.click(item('Kid profiles'));
    expect(h.onOpenProfile).toHaveBeenCalledWith(kids[0]!.id);
  });

  it('shows the kid equipped title under their name instead of Kid when set', () => {
    render(
      <ProfileMenu
        me={kid}
        kids={[]}
        featuredTitle="Fireside Bookworm"
        themeSetting="dark"
        onTheme={vi.fn()}
        onMySettings={vi.fn()}
        onSignOut={vi.fn()}
        onViewAs={vi.fn()}
      />,
    );
    expect(screen.getByText('Fireside Bookworm')).toBeTruthy();
    expect(screen.queryByText('Kid')).toBeNull();
  });
});
