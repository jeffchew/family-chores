// Reward and achievement sounds: built-in Web Audio synthesized chimes plus optional custom MP3s.
// Permanent.
//
// Why this exists: rewards and achievements play a short celebration sound (ADR 0010, ADR 0036).
// Out of the box, every built-in sound synthesizes a crisp chime with the browser's Web Audio API
// so the open-source template ships zero copyrighted audio files and works 100% offline.
// Self-hosters can override any built-in sound by dropping `public/sounds/<key>.mp3` (for example
// `coin.mp3`), or add new custom sounds by dropping `public/sounds/custom-<name>.mp3` — Vite
// discovers them at build time with no code edits required.
// Run by: RewardPanel.tsx (picker & preview), Shop.tsx, Investments.tsx, and achievements views.
import {
  ACHIEVEMENT_SOUND_KEYS,
  buildSoundChoices,
  normalizeSoundKey,
  RANDOM_SOUND,
  type BuiltinSoundKey,
  type SoundChoice,
} from '../../shared/soundCatalog';

export { buildSoundChoices, normalizeSoundKey, RANDOM_SOUND };
export type { BuiltinSoundKey, SoundChoice };

// Injected by vite.config.ts from `public/sounds/*.mp3`. Falls back safely to `[]` if undefined.
declare const __CUSTOM_SOUND_FILES__: string[] | undefined;

const BUNDLED_SOUND_FILES =
  typeof __CUSTOM_SOUND_FILES__ !== 'undefined' ? __CUSTOM_SOUND_FILES__ : [];

export const SOUND_CHOICES: SoundChoice[] = buildSoundChoices(BUNDLED_SOUND_FILES);

// Looks a stored key up (accepting both canonical and legacy keys).
export function soundChoice(key: string | null | undefined): SoundChoice | undefined {
  const normalized = normalizeSoundKey(key);
  if (!normalized || normalized === RANDOM_SOUND) return undefined;
  return SOUND_CHOICES.find((c) => c.key === normalized);
}

// Lazy singleton AudioContext reused across clicks so repeated taps stay crisp and leak-free.
let sharedAudioContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new Ctor();
  }
  if (sharedAudioContext.state === 'suspended') {
    void sharedAudioContext.resume().catch(() => undefined);
  }
  return sharedAudioContext;
}

interface SynthNote {
  freq: number;
  start: number;
  duration: number;
  type: OscillatorType;
  gain: number;
}

const SYNTH_RECIPES: Record<BuiltinSoundKey, readonly SynthNote[]> = {
  // Crisp two-tone retro coin ding (B5 -> E6).
  coin: [
    { freq: 987.77, start: 0, duration: 0.08, type: 'triangle', gain: 0.24 },
    { freq: 1318.51, start: 0.075, duration: 0.28, type: 'triangle', gain: 0.24 },
    { freq: 2637.02, start: 0.075, duration: 0.2, type: 'sine', gain: 0.08 },
  ],
  // Warm ascending magical sparkle arpeggio (G4 -> B4 -> D5 -> G5 -> B5).
  treasure: [
    { freq: 392.0, start: 0, duration: 0.12, type: 'triangle', gain: 0.18 },
    { freq: 493.88, start: 0.08, duration: 0.12, type: 'triangle', gain: 0.18 },
    { freq: 587.33, start: 0.16, duration: 0.14, type: 'triangle', gain: 0.2 },
    { freq: 783.99, start: 0.24, duration: 0.22, type: 'triangle', gain: 0.22 },
    { freq: 987.77, start: 0.34, duration: 0.34, type: 'sine', gain: 0.2 },
  ],
  // Triumphant major triad fanfare (C5 -> E5 -> G5 -> C6 chord).
  fanfare: [
    { freq: 523.25, start: 0, duration: 0.11, type: 'triangle', gain: 0.22 },
    { freq: 659.25, start: 0.1, duration: 0.11, type: 'triangle', gain: 0.22 },
    { freq: 783.99, start: 0.2, duration: 0.13, type: 'triangle', gain: 0.24 },
    { freq: 1046.5, start: 0.32, duration: 0.38, type: 'triangle', gain: 0.24 },
    { freq: 523.25, start: 0.32, duration: 0.36, type: 'sine', gain: 0.12 },
    { freq: 783.99, start: 0.32, duration: 0.36, type: 'sine', gain: 0.1 },
  ],
  // Upbeat bouncy celebration melody (C5 -> E5 -> G5 -> A5 -> G5 -> C6).
  celebrate: [
    { freq: 523.25, start: 0, duration: 0.09, type: 'sine', gain: 0.22 },
    { freq: 659.25, start: 0.085, duration: 0.09, type: 'sine', gain: 0.22 },
    { freq: 783.99, start: 0.17, duration: 0.09, type: 'sine', gain: 0.22 },
    { freq: 880.0, start: 0.255, duration: 0.11, type: 'triangle', gain: 0.2 },
    { freq: 783.99, start: 0.36, duration: 0.09, type: 'sine', gain: 0.18 },
    { freq: 1046.5, start: 0.45, duration: 0.34, type: 'triangle', gain: 0.24 },
  ],
};

/** Synthesizes one of the built-in chimes using the Web Audio API (no audio files needed). */
export function playSynthesizedSound(slot: BuiltinSoundKey): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const base = ctx.currentTime + 0.01;
    for (const note of SYNTH_RECIPES[slot]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type;
      osc.frequency.setValueAtTime(note.freq, base + note.start);
      gain.gain.setValueAtTime(0.0001, base + note.start);
      gain.gain.exponentialRampToValueAtTime(note.gain, base + note.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, base + note.start + note.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(base + note.start);
      osc.stop(base + note.start + note.duration + 0.02);
    }
  } catch {
    // Browsers may block Web Audio before a user gesture; never fail a purchase or claim.
  }
}

/** Plays a random celebration sound when claiming an achievement, streak, or challenge bonus. */
export function playAchievementSound(): void {
  const key = ACHIEVEMENT_SOUND_KEYS[Math.floor(Math.random() * ACHIEVEMENT_SOUND_KEYS.length)];
  playSound(key);
}

// Currently playing MP3 element (if any), so rapid previews or clicks do not overlap.
let activeAudio: HTMLAudioElement | null = null;

function stopActiveAudio(): void {
  if (!activeAudio) return;
  try {
    activeAudio.pause();
    activeAudio.currentTime = 0;
  } catch {
    // Ignore errors from test fakes or unloaded audio elements.
  }
  activeAudio = null;
}

/**
 * Plays the sound for a stored key, if there is one. Uses a bundled custom MP3 from
 * `public/sounds/` when present and falls back to the built-in Web Audio chime otherwise.
 * Browser autoplay refusals are ignored so audio never breaks a purchase or claim.
 */
export function playSound(key: string | null | undefined): void {
  const choice =
    key === RANDOM_SOUND
      ? SOUND_CHOICES[Math.floor(Math.random() * SOUND_CHOICES.length)]
      : soundChoice(key);
  if (!choice) return;
  const builtinSlot = (choice.key in SYNTH_RECIPES ? choice.key : null) as BuiltinSoundKey | null;

  stopActiveAudio();

  if (choice.url) {
    const audio = new Audio(choice.url);
    activeAudio = audio;
    audio.addEventListener?.('ended', () => {
      if (activeAudio === audio) activeAudio = null;
    });
    audio.play().catch(() => {
      if (activeAudio !== audio) return;
      activeAudio = null;
      if (builtinSlot) playSynthesizedSound(builtinSlot);
    });
    return;
  }
  if (builtinSlot) {
    playSynthesizedSound(builtinSlot);
  }
}
