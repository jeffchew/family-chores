// Household-specific legacy reward sound keys. Permanent (ADR 0038).
//
// The private household deployment maps old stored sound keys here. A new household has none, so
// this map is empty. Add `old-key`: { slot, legacyFile } entries only if you rename stored keys.
// Pure data with no DOM or Worker globals, so the web catalog and the Worker reward validator can
// both import it from `src/shared/`.
import type { BuiltinSoundKey } from './soundCatalog';

export interface LegacySound {
  // Built-in slot that the old key now maps to.
  slot: BuiltinSoundKey;
  // Optional private MP3 in `public/sounds/` that still overrides the synthesized chime.
  legacyFile: string;
}

export const LEGACY_SOUND_MAP: Readonly<Record<string, LegacySound>> = {};
