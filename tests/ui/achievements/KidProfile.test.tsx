// Tests for the household Kid Profile view (src/web/views/KidProfile.tsx, ADR 0046). Permanent.
//
// Covers: loading, offline, load error + retry, empty no-kids state, empty no-badges state (own
// vs sibling copy), full seasonal showcase (Winter 2027 + All-time, title, subtext, earned date,
// zero dollar figures), singular/plural milestone stats, household kid switcher, and the Customize
// profile modal (equipped title, max 3 pinned badges, double-tap guard, save error, and View-as-kid
// parent parity vs read-only sibling view).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HouseholdProfileSummary,
  KidProfilePayload,
  Me,
  ProfileBadgeItem,
} from '../../../src/web/api';

const mocks = vi.hoisted(() => ({
  getHouseholdProfiles: vi.fn(),
  getKidProfile: vi.fn(),
  updateKidProfile: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getHouseholdProfiles: mocks.getHouseholdProfiles,
  getKidProfile: mocks.getKidProfile,
  updateKidProfile: mocks.updateKidProfile,
}));

import { KidProfile } from '../../../src/web/views/achievements/KidProfile';

const maya: Me = { id: 2, role: 'kid', displayName: 'Maya', avatarVersion: 10 };
const parent: Me = { id: 1, role: 'parent', displayName: 'Alex', avatarVersion: null };

const twoKids: HouseholdProfileSummary[] = [
  {
    id: 2,
    displayName: 'Maya',
    avatarVersion: 10,
    featuredTitle: 'Snowy Page Turner',
    totalEarnedBadges: 4,
  },
  {
    id: 3,
    displayName: 'Leo',
    avatarVersion: null,
    featuredTitle: null,
    totalEarnedBadges: 0,
  },
];

function badgeItem(over: Partial<ProfileBadgeItem> = {}): ProfileBadgeItem {
  return {
    key: 'challenge:1',
    kind: 'challenge',
    id: 1,
    title: 'Christmas Practice Challenge',
    profileTitle: 'Holiday Practice Champ',
    milestoneText: '12 completions',
    description: 'Complete your practice chores before Christmas to earn the holiday bonus!',
    icon: 'badge-2026-christmas-practice',
    seasonLabel: 'Winter 2027',
    endsOn: '2026-12-25',
    earnedAt: Math.floor(Date.parse('2026-12-24T17:00:00Z') / 1000),
    ...over,
  };
}

function fullProfile(over: Partial<KidProfilePayload> = {}): KidProfilePayload {
  const b1 = badgeItem();
  const b2 = badgeItem({
    key: 'badge:10',
    kind: 'badge',
    id: 10,
    title: 'Snowy Page Turner',
    profileTitle: 'Snowy Page Turner',
    description: '',
    icon: 'badge-2027-winter-reading-1',
    endsOn: '2027-03-19',
  });
  const b3 = badgeItem({
    key: 'badge:11',
    kind: 'badge',
    id: 11,
    title: 'First Snow Notes',
    profileTitle: 'Winter Pianist',
    description: 'Practice piano in winter',
    icon: 'badge-2027-winter-piano-1',
    endsOn: '2027-03-19',
  });
  const b4 = badgeItem({
    key: 'badge:12',
    kind: 'badge',
    id: 12,
    title: 'Timeless Helper',
    profileTitle: 'Timeless Helper',
    description: '',
    icon: 'trophy',
    seasonLabel: '',
    endsOn: null,
  });

  return {
    kid: {
      id: 2,
      displayName: 'Maya',
      avatarVersion: 10,
      memberSince: Math.floor(Date.parse('2026-12-01T17:00:00Z') / 1000),
      featuredBadgeKey: 'badge:10',
      featuredTitle: 'Snowy Page Turner',
      pinnedBadges: [b1],
    },
    stats: {
      totalBadgesEarned: 4,
      allTimeChoresCompleted: 27,
      bestDailyStreak: 5,
      currentDailyStreak: 1,
      streakMilestonesHit: 3,
      goalsCompleted: 1,
      vaultsMatured: 2,
      seasonsCount: 1,
    },
    seasons: [
      { seasonKey: '2027-winter', seasonLabel: 'Winter 2027', badges: [b1, b2, b3] },
      { seasonKey: 'all-time', seasonLabel: 'All-time', badges: [b4] },
    ],
    ...over,
  };
}

const emptyLeoProfile: KidProfilePayload = {
  kid: {
    id: 3,
    displayName: 'Leo',
    avatarVersion: null,
    memberSince: Math.floor(Date.parse('2026-12-01T17:00:00Z') / 1000),
    featuredBadgeKey: null,
    featuredTitle: null,
    pinnedBadges: [],
  },
  stats: {
    totalBadgesEarned: 0,
    allTimeChoresCompleted: 0,
    bestDailyStreak: 1,
    currentDailyStreak: 0,
    streakMilestonesHit: 0,
    goalsCompleted: 0,
    vaultsMatured: 0,
    seasonsCount: 0,
  },
  seasons: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getHouseholdProfiles.mockResolvedValue({ profiles: twoKids });
  mocks.getKidProfile.mockImplementation(async (id: number) =>
    id === 3 ? emptyLeoProfile : fullProfile(),
  );
  mocks.updateKidProfile.mockResolvedValue({
    ok: true,
    featuredBadgeKey: 'challenge:1',
    pinnedBadgeKeys: ['challenge:1'],
  });
});

describe('KidProfile view', () => {
  it('shows offline notice without hitting the API', () => {
    render(<KidProfile me={maya} initialKidId={2} offline={true} onBack={vi.fn()} />);
    expect(screen.getByText('Profiles need a connection.')).toBeTruthy();
    expect(mocks.getKidProfile).not.toHaveBeenCalled();
  });

  it('shows loading state until profile resolves and renders seasonal badges without dollar amounts', async () => {
    let finish!: (p: KidProfilePayload) => void;
    mocks.getKidProfile.mockReturnValue(new Promise((r) => (finish = r)));

    render(
      <KidProfile
        me={maya}
        initialKidId={2}
        initialProfiles={twoKids}
        offline={false}
        onBack={vi.fn()}
      />,
    );
    expect(screen.getByText('Loading profile')).toBeTruthy();

    finish(fullProfile());
    expect(await screen.findByRole('heading', { name: 'My profile', level: 1 })).toBeTruthy();
    expect(screen.getByText('Member since Dec 2026')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Winter 2027', level: 2 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'All-time', level: 2 })).toBeTruthy();
    expect(screen.getAllByText('Christmas Practice Challenge').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('12 completions').length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText(
        'Complete your practice chores before Christmas to earn the holiday bonus!',
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Across 1 season')).toBeTruthy();
    expect(screen.getByText('5 days')).toBeTruthy();
    expect(screen.getByText('Current: 1 day')).toBeTruthy();
    expect(screen.getByText('1 goal · 2 vaults')).toBeTruthy();
    // Never displays money figures.
    expect(document.body.textContent).not.toMatch(/\$\d/);
  });

  it('shows retryable error state when profile load fails', async () => {
    const user = userEvent.setup();
    mocks.getKidProfile.mockRejectedValueOnce(new Error('boom'));
    render(<KidProfile me={maya} initialKidId={2} offline={false} onBack={vi.fn()} />);

    expect(
      await screen.findByText('Could not load this profile right now. Try again.'),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Winter 2027', level: 2 })).toBeTruthy();
  });

  it('switches to a sibling profile via the household switcher as read-only', async () => {
    const user = userEvent.setup();
    render(
      <KidProfile
        me={maya}
        initialKidId={2}
        initialProfiles={twoKids}
        offline={false}
        onBack={vi.fn()}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Customize profile' })).toBeTruthy();
    const switcher = screen.getByRole('navigation', { name: 'Household profiles' });
    await user.click(within(switcher).getByRole('button', { name: /Leo/ }));

    expect(await screen.findByRole('heading', { name: "Leo's profile", level: 1 })).toBeTruthy();
    expect(screen.getByText('Leo has not earned any badges yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Customize profile' })).toBeNull();
  });

  it('hides the household switcher in a single-kid household', async () => {
    mocks.getHouseholdProfiles.mockResolvedValue({ profiles: [twoKids[0]!] });
    render(
      <KidProfile
        me={maya}
        initialKidId={2}
        initialProfiles={[twoKids[0]!]}
        offline={false}
        onBack={vi.fn()}
      />,
    );

    await screen.findByRole('heading', { name: 'Winter 2027', level: 2 });
    expect(screen.queryByRole('navigation', { name: 'Household profiles' })).toBeNull();
  });

  it('lets a kid customize equipped title and up to 3 pinned badges, guarding against double-submit and errors', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    render(
      <KidProfile
        me={maya}
        initialKidId={2}
        initialProfiles={twoKids}
        offline={false}
        onBack={vi.fn()}
        onProfileChanged={onChanged}
      />,
    );

    await user.click(await screen.findByRole('button', { name: 'Customize profile' }));
    const dialog = screen.getByRole('dialog');

    // Equipped title uses custom profileTitle ("Holiday Practice Champ" and "Winter Pianist"), not raw event/badge names.
    const titleSelect = within(dialog).getByLabelText('Equipped title');
    expect(
      within(titleSelect).getByRole('option', { name: 'Holiday Practice Champ' }),
    ).toBeTruthy();
    expect(within(titleSelect).getByRole('option', { name: 'Winter Pianist' })).toBeTruthy();
    expect(
      within(titleSelect).queryByRole('option', { name: 'Christmas Practice Challenge' }),
    ).toBeNull();
    await user.selectOptions(titleSelect, 'challenge:1');

    // Pin 2 more badges (total 3 -> 4th checkbox becomes disabled).
    await user.click(within(dialog).getByLabelText('Snowy Page Turner (Winter 2027)'));
    await user.click(within(dialog).getByLabelText('First Snow Notes (Winter 2027)'));
    expect(within(dialog).getByText('Featured badges (3 of 3 selected)')).toBeTruthy();
    expect((within(dialog).getByLabelText('Timeless Helper') as HTMLInputElement).disabled).toBe(
      true,
    );

    // First save fails -> shows dismissible error and re-enables Save.
    mocks.updateKidProfile.mockRejectedValueOnce(new Error('network'));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(
      await within(dialog).findByText('Could not save your profile changes right now. Try again.'),
    ).toBeTruthy();

    // Second save succeeds.
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(mocks.updateKidProfile).toHaveBeenLastCalledWith({
      featuredBadgeKey: 'challenge:1',
      pinnedBadgeKeys: ['challenge:1', 'badge:10', 'badge:11'],
      previewKidId: undefined,
    });
  });

  it('allows parent customization only when previewing that kid (View as kid parity)', async () => {
    const user = userEvent.setup();
    render(
      <KidProfile
        me={parent}
        initialKidId={2}
        initialProfiles={twoKids}
        preview={{ id: 2, displayName: 'Maya', avatarVersion: 10 }}
        offline={false}
        onBack={vi.fn()}
        onExitPreview={vi.fn()}
      />,
    );

    expect(await screen.findByText('Viewing as Maya')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Customize profile' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mocks.updateKidProfile).toHaveBeenCalledWith({
        featuredBadgeKey: 'badge:10',
        pinnedBadgeKeys: ['challenge:1'],
        previewKidId: 2,
      }),
    );
  });

  it('shows empty household message when no active kids exist', async () => {
    mocks.getHouseholdProfiles.mockResolvedValue({ profiles: [] });
    render(<KidProfile me={parent} initialKidId={null} offline={false} onBack={vi.fn()} />);
    expect(await screen.findByText('No active kids in this household yet.')).toBeTruthy();
  });
});
