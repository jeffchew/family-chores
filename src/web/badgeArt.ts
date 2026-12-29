// Catalog and lookup helpers for custom illustrated achievement & challenge badge art. Permanent.
//
// Why this exists: per-chore badge tiers and seasonal countdown challenges store a short kebab-case
// `icon` key (ADR 0009, ADR 0036). Keys starting with `badge-` resolve here to custom enamel-pin
// artwork under `public/badges/`, while all other keys fall back to Carbon icons in `icons.ts`.
// No database migration is needed because `chore_badges.icon` and `countdown_challenges.icon`
// already accept kebab-case keys up to 40 characters per tier.

export interface BadgeArtChoice {
  /** Stored in `chore_badges.icon` or `countdown_challenges.icon` (kebab-case, <= 40 chars). */
  key: string;
  /** Human-readable name for the picker tooltip and screen readers. */
  label: string;
  /** Public URL under `/badges/...`. */
  src: string;
  /** Grouping heading shown in the parent badge artwork picker. */
  group: string;
}

export const CHRISTMAS_CHALLENGE_BADGE_KEY = 'badge-2026-christmas-practice';

export const BADGE_ART_CHOICES: readonly BadgeArtChoice[] = [
  {
    key: CHRISTMAS_CHALLENGE_BADGE_KEY,
    label: '2026 Christmas Practice Challenge',
    src: '/badges/badge-2026-christmas-practice.webp',
    group: '2026 Holiday challenges',
  },
  // 2027 Winter — Reading
  {
    key: 'badge-2027-winter-reading-1',
    label: '2027 Winter Reading · Tier 1 (Snowy Page Turner)',
    src: '/badges/badge-2027-winter-reading-1.webp',
    group: '2027 Winter · Reading',
  },
  {
    key: 'badge-2027-winter-reading-2',
    label: '2027 Winter Reading · Tier 2 (Fireside Bookworm)',
    src: '/badges/badge-2027-winter-reading-2.webp',
    group: '2027 Winter · Reading',
  },
  {
    key: 'badge-2027-winter-reading-3',
    label: '2027 Winter Reading · Tier 3 (Winter Chapter Champ)',
    src: '/badges/badge-2027-winter-reading-3.webp',
    group: '2027 Winter · Reading',
  },
  {
    key: 'badge-2027-winter-reading-4',
    label: '2027 Winter Reading · Tier 4 (Frosty Library Legend)',
    src: '/badges/badge-2027-winter-reading-4.webp',
    group: '2027 Winter · Reading',
  },
  // 2027 Winter — Piano
  {
    key: 'badge-2027-winter-piano-1',
    label: '2027 Winter Piano · Tier 1 (First Snow Notes)',
    src: '/badges/badge-2027-winter-piano-1.webp',
    group: '2027 Winter · Piano',
  },
  {
    key: 'badge-2027-winter-piano-2',
    label: '2027 Winter Piano · Tier 2 (Jingle Melody Maker)',
    src: '/badges/badge-2027-winter-piano-2.webp',
    group: '2027 Winter · Piano',
  },
  {
    key: 'badge-2027-winter-piano-3',
    label: '2027 Winter Piano · Tier 3 (Frosty Pianist)',
    src: '/badges/badge-2027-winter-piano-3.webp',
    group: '2027 Winter · Piano',
  },
  {
    key: 'badge-2027-winter-piano-4',
    label: '2027 Winter Piano · Tier 4 (Winter Mozart)',
    src: '/badges/badge-2027-winter-piano-4.webp',
    group: '2027 Winter · Piano',
  },
  // 2027 Winter — Typing
  {
    key: 'badge-2027-winter-typing-1',
    label: '2027 Winter Typing · Tier 1 (Frosty Key Rookie)',
    src: '/badges/badge-2027-winter-typing-1.webp',
    group: '2027 Winter · Typing',
  },
  {
    key: 'badge-2027-winter-typing-2',
    label: '2027 Winter Typing · Tier 2 (Blizzard Typist)',
    src: '/badges/badge-2027-winter-typing-2.webp',
    group: '2027 Winter · Typing',
  },
  {
    key: 'badge-2027-winter-typing-3',
    label: '2027 Winter Typing · Tier 3 (Ice Keyboard Ninja)',
    src: '/badges/badge-2027-winter-typing-3.webp',
    group: '2027 Winter · Typing',
  },
  {
    key: 'badge-2027-winter-typing-4',
    label: '2027 Winter Typing · Tier 4 (Winter Typing Wizard)',
    src: '/badges/badge-2027-winter-typing-4.webp',
    group: '2027 Winter · Typing',
  },
  // 2027 Winter — Dishes
  {
    key: 'badge-2027-winter-dishes-1',
    label: '2027 Winter Dishes · Tier 1 (Bubble Rookie)',
    src: '/badges/badge-2027-winter-dishes-1.webp',
    group: '2027 Winter · Dishes',
  },
  {
    key: 'badge-2027-winter-dishes-2',
    label: '2027 Winter Dishes · Tier 2 (Dish Defender)',
    src: '/badges/badge-2027-winter-dishes-2.svg',
    group: '2027 Winter · Dishes',
  },
  {
    key: 'badge-2027-winter-dishes-3',
    label: '2027 Winter Dishes · Tier 3 (Hot Water Hero)',
    src: '/badges/badge-2027-winter-dishes-3.webp',
    group: '2027 Winter · Dishes',
  },
  {
    key: 'badge-2027-winter-dishes-4',
    label: '2027 Winter Dishes · Tier 4 (Winter Suds Legend)',
    src: '/badges/badge-2027-winter-dishes-4.svg',
    group: '2027 Winter · Dishes',
  },
  // 2027 Winter — Trash & recycling
  {
    key: 'badge-2027-winter-trash-1',
    label: '2027 Winter Trash · Tier 1 (Snowy Bag Bandit)',
    src: '/badges/badge-2027-winter-trash-1.svg',
    group: '2027 Winter · Trash & recycling',
  },
  {
    key: 'badge-2027-winter-trash-2',
    label: '2027 Winter Trash · Tier 2 (Frostbite Hauler)',
    src: '/badges/badge-2027-winter-trash-2.svg',
    group: '2027 Winter · Trash & recycling',
  },
  {
    key: 'badge-2027-winter-trash-3',
    label: '2027 Winter Trash · Tier 3 (Blizzard Bin Captain)',
    src: '/badges/badge-2027-winter-trash-3.svg',
    group: '2027 Winter · Trash & recycling',
  },
  {
    key: 'badge-2027-winter-trash-4',
    label: '2027 Winter Trash · Tier 4 (Winter Lord of the Bins)',
    src: '/badges/badge-2027-winter-trash-4.webp',
    group: '2027 Winter · Trash & recycling',
  },
];

const BY_KEY = new Map<string, BadgeArtChoice>(BADGE_ART_CHOICES.map((b) => [b.key, b]));

/**
 * Exact-title fallback for 2027 Winter preset badges created before custom artwork existed.
 * Only applies when the badge does not already carry an explicit custom `badge-*` key and its
 * season label is either empty or matches 2027 Winter.
 */
const WINTER_2027_TITLE_TO_KEY: Readonly<Record<string, string>> = {
  'snowy page turner': 'badge-2027-winter-reading-1',
  'fireside bookworm': 'badge-2027-winter-reading-2',
  'winter chapter champ': 'badge-2027-winter-reading-3',
  'frosty library legend': 'badge-2027-winter-reading-4',
  'first snow notes': 'badge-2027-winter-piano-1',
  'jingle melody maker': 'badge-2027-winter-piano-2',
  'frosty pianist': 'badge-2027-winter-piano-3',
  'winter mozart': 'badge-2027-winter-piano-4',
  'frosty key rookie': 'badge-2027-winter-typing-1',
  'blizzard typist': 'badge-2027-winter-typing-2',
  'ice keyboard ninja': 'badge-2027-winter-typing-3',
  'winter typing wizard': 'badge-2027-winter-typing-4',
  'bubble rookie': 'badge-2027-winter-dishes-1',
  'dish defender': 'badge-2027-winter-dishes-2',
  'hot water hero': 'badge-2027-winter-dishes-3',
  'winter suds legend': 'badge-2027-winter-dishes-4',
  'snowy bag bandit': 'badge-2027-winter-trash-1',
  'frostbite hauler': 'badge-2027-winter-trash-2',
  'blizzard bin captain': 'badge-2027-winter-trash-3',
  'winter lord of the bins': 'badge-2027-winter-trash-4',
};

/** Looks up custom illustrated badge artwork by stored icon key. */
export function badgeArt(key: string | null | undefined): BadgeArtChoice | undefined {
  return key ? BY_KEY.get(key) : undefined;
}

/**
 * Returns the custom badge key for a seasonal preset tier when artwork exists for that
 * year, season, chore preset, and 0-based tier index; otherwise null.
 */
export function seasonalPresetBadgeKey(
  year: number,
  season: string,
  chorePreset: string,
  tierIndex: number,
): string | null {
  if (!chorePreset) return null;
  const candidate = `badge-${year}-${season.toLowerCase()}-${chorePreset.toLowerCase()}-${tierIndex + 1}`;
  return BY_KEY.has(candidate) ? candidate : null;
}

/**
 * Resolves custom badge art for a badge or countdown challenge.
 * 1. An explicit `badge-*` icon key always wins.
 * 2. Otherwise, matches known 2027 Winter preset titles or the 2026 Christmas Practice Challenge
 *    so badges/challenges created before custom art shipped automatically display their artwork.
 */
export function resolveBadgeArt(params: {
  icon?: string | null;
  title?: string | null;
  seasonLabel?: string | null;
  endsOn?: string | null;
}): BadgeArtChoice | undefined {
  const explicit = badgeArt(params.icon);
  if (explicit) return explicit;

  const cleanTitle = params.title?.trim().toLowerCase() ?? '';
  if (!cleanTitle) return undefined;

  const season = params.seasonLabel?.trim().toLowerCase() ?? '';
  const winterKey = WINTER_2027_TITLE_TO_KEY[cleanTitle];
  if (winterKey && (season === '' || (season.includes('2027') && season.includes('winter')))) {
    return BY_KEY.get(winterKey);
  }

  if (
    cleanTitle.includes('christmas') &&
    (params.endsOn?.startsWith('2026-') || season.includes('2026'))
  ) {
    return BY_KEY.get(CHRISTMAS_CHALLENGE_BADGE_KEY);
  }

  return undefined;
}
