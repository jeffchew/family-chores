// Pure catalog of built-in and custom reward/achievement sound keys. Permanent.
//
// Why shared: both the browser sound player (`src/web/lib/sounds.ts`) and the Worker reward
// validator (`src/worker/routes/rewards.ts`) depend on the same canonical sound keys, custom
// key pattern, and legacy alias map. Keeping this in `src/shared/` guarantees zero DOM or Worker
// globals and prevents the two sides from drifting.
import { LEGACY_SOUND_MAP } from './legacySounds';

export const BUILTIN_SOUND_KEYS = ['coin', 'treasure', 'fanfare', 'celebrate'] as const;
export type BuiltinSoundKey = (typeof BUILTIN_SOUND_KEYS)[number];

export interface SoundChoice {
  // Stored in the database (lower-case kebab-case).
  key: string;
  // Plain name shown in the parent reward picker.
  label: string;
  // Optional MP3 URL served from `public/sounds/` when a custom file is bundled.
  url?: string;
}

// A stored key that is not a single sound. Each purchase picks one of SOUND_CHOICES at random.
export const RANDOM_SOUND = 'random';

// Celebration sounds for claiming weekly/monthly streak bonuses, chore badges, and countdown
// challenges (ADR 0036).
export const ACHIEVEMENT_SOUND_KEYS: readonly BuiltinSoundKey[] = [
  'treasure',
  'fanfare',
  'celebrate',
];

// Optional legacy private MP3 filename per built-in slot, derived from `legacySounds.ts`.
const LEGACY_FILE_BY_SLOT: Partial<Record<BuiltinSoundKey, string>> = Object.fromEntries(
  Object.values(LEGACY_SOUND_MAP).map(({ slot, legacyFile }) => [slot, legacyFile]),
);

const BUILTIN_DEFAULTS: readonly { key: BuiltinSoundKey; label: string }[] = [
  { key: 'coin', label: 'Coin chime' },
  { key: 'treasure', label: 'Treasure sparkle' },
  { key: 'fanfare', label: 'Victory fanfare' },
  { key: 'celebrate', label: 'Celebration' },
];

export const CUSTOM_SOUND_KEY_RE = /^custom-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Formats a custom file stem like `"custom-happy-horn"` into `"Happy horn"`. */
function labelFromCustomKey(key: string): string {
  const words = key
    .replace(/^custom-/, '')
    .split('-')
    .filter(Boolean);
  if (words.length === 0) return 'Custom sound';
  const [first = '', ...rest] = words;
  return `${first.charAt(0).toUpperCase()}${first.slice(1)}${rest.length ? ` ${rest.join(' ')}` : ''}`;
}

/** Builds the list of reward sound choices, combining built-in chimes and any `custom-*.mp3` files. */
export function buildSoundChoices(files: readonly string[]): SoundChoice[] {
  const fileSet = new Set(files.map((f) => f.toLowerCase()));
  const choices: SoundChoice[] = BUILTIN_DEFAULTS.map((item) => {
    const directFile = `${item.key}.mp3`;
    const legacyFile = LEGACY_FILE_BY_SLOT[item.key];
    const matched = fileSet.has(directFile)
      ? directFile
      : legacyFile && fileSet.has(legacyFile)
        ? legacyFile
        : undefined;
    return matched
      ? { key: item.key, label: item.label, url: `/sounds/${matched}` }
      : { key: item.key, label: item.label };
  });

  for (const rawFile of [...fileSet].sort()) {
    if (!rawFile.endsWith('.mp3')) continue;
    const stem = rawFile.slice(0, -4);
    if (!CUSTOM_SOUND_KEY_RE.test(stem)) continue;
    choices.push({ key: stem, label: labelFromCustomKey(stem), url: `/sounds/${rawFile}` });
  }
  return choices;
}

/** Normalizes legacy sound keys to their canonical slot so edit forms display cleanly. */
export function normalizeSoundKey(key: string | null | undefined): string | null {
  if (!key) return null;
  if (key === RANDOM_SOUND) return RANDOM_SOUND;
  return LEGACY_SOUND_MAP[key]?.slot ?? key;
}
