// Unit tests for custom seasonal achievement & holiday challenge badge artwork catalog. Permanent.
//
// Why this exists: ensures every custom badge key stays compatible with the Worker's ICON_KEY
// validation (<= 40 chars, kebab-case), verifies 2027 Winter preset tier progression mapping, and
// checks fallback matching for badges/challenges created before custom art was added.
import { describe, expect, it } from 'vitest';
import {
  BADGE_ART_CHOICES,
  CHRISTMAS_CHALLENGE_BADGE_KEY,
  badgeArt,
  resolveBadgeArt,
  seasonalPresetBadgeKey,
} from '../../../src/web/lib/badgeArt';
import { ICON_KEY, MAX_ICON_LENGTH } from '../../../src/worker/routes/adminChores';

describe('badgeArt catalog', () => {
  it('uses valid kebab-case icon keys within the Worker length limit', () => {
    const keys = new Set<string>();
    for (const choice of BADGE_ART_CHOICES) {
      expect(choice.key.length).toBeLessThanOrEqual(MAX_ICON_LENGTH);
      expect(ICON_KEY.test(choice.key)).toBe(true);
      expect(choice.src.startsWith('/badges/')).toBe(true);
      expect(/\.(webp|svg)$/.test(choice.src)).toBe(true);
      expect(keys.has(choice.key)).toBe(false);
      keys.add(choice.key);
    }
    expect(badgeArt(CHRISTMAS_CHALLENGE_BADGE_KEY)?.src).toBe(
      '/badges/badge-2026-christmas-practice.webp',
    );
    for (let tier = 1; tier <= 4; tier += 1) {
      expect(badgeArt(`badge-2027-winter-typing-${tier}`)?.src).toBe(
        `/badges/badge-2027-winter-typing-${tier}.webp`,
      );
    }
  });

  it('maps every 2027 Winter preset tier (5 chores x 4 tiers) to custom artwork', () => {
    const presets = ['reading', 'piano', 'typing', 'dishes', 'trash'] as const;
    for (const preset of presets) {
      for (let tier = 0; tier < 4; tier += 1) {
        const key = seasonalPresetBadgeKey(2027, 'Winter', preset, tier);
        expect(key).toBe(`badge-2027-winter-${preset}-${tier + 1}`);
        expect(badgeArt(key)).toBeDefined();
      }
    }
    // Seasons without custom art yet gracefully return null so Carbon icons are used.
    expect(seasonalPresetBadgeKey(2027, 'Spring', 'reading', 0)).toBeNull();
    expect(seasonalPresetBadgeKey(2027, 'Winter', '', 0)).toBeNull();
  });

  it('resolves explicit badge keys first and falls back for existing 2027 Winter & 2026 Christmas records', () => {
    // Explicit key always wins even if title differs.
    expect(
      resolveBadgeArt({
        icon: 'badge-2027-winter-piano-4',
        title: 'Snowy Page Turner',
        seasonLabel: '2027 Winter',
      })?.key,
    ).toBe('badge-2027-winter-piano-4');

    // Existing 2027 Winter preset badge with no custom icon yet resolves by title + season.
    expect(
      resolveBadgeArt({
        icon: 'book',
        title: 'Frosty Library Legend',
        seasonLabel: '2027 Winter',
      })?.key,
    ).toBe('badge-2027-winter-reading-4');

    // Existing 2026 Christmas Practice Challenge created with Carbon "trophy" icon resolves to Christmas art.
    expect(
      resolveBadgeArt({
        icon: 'trophy',
        title: 'Christmas Practice Challenge',
        endsOn: '2026-12-25',
      })?.key,
    ).toBe(CHRISTMAS_CHALLENGE_BADGE_KEY);

    // Unrelated season or custom badge returns undefined so Carbon icon renders normally.
    expect(
      resolveBadgeArt({
        icon: 'trophy',
        title: 'Frosty Library Legend',
        seasonLabel: '2028 Winter',
      }),
    ).toBeUndefined();
    expect(
      resolveBadgeArt({
        icon: 'trophy',
        title: 'Reading Starter',
        seasonLabel: '2027 Winter',
      }),
    ).toBeUndefined();
  });
});
