// Tests for the reward and achievement sounds in src/web/sounds.ts. Permanent.
//
// Why: a reward or achievement plays a short sound (ADR 0010, ADR 0036). The sound must never
// break a purchase or a claim: a browser that blocks audio, has no Web Audio, or refuses an MP3
// has to fall back quietly. These tests run the real module in workerd with the browser parts
// (`window`, `Audio`, `AudioContext` and the build-time file list) replaced by fakes.
//
// The module keeps one shared AudioContext, so every test loads a fresh copy of it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGACY_SOUND_MAP } from '../../src/web/lib/legacySounds';

type SoundsModule = typeof import('../../src/web/lib/sounds');

interface FakeOscillator {
  type: string;
  started: number | null;
  stopped: number | null;
  connectedTo: unknown;
}

// One fake AudioContext per `new`. Records every oscillator so a test can count the notes.
class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static nextState: 'running' | 'suspended' | 'closed' = 'running';
  static throwOnConstruct = false;
  static resumeRejects = false;

  state: 'running' | 'suspended' | 'closed';
  currentTime = 0;
  destination = { name: 'destination' };
  oscillators: FakeOscillator[] = [];
  resumeCalls = 0;

  constructor() {
    if (FakeAudioContext.throwOnConstruct) throw new Error('audio blocked');
    this.state = FakeAudioContext.nextState;
    FakeAudioContext.instances.push(this);
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    return FakeAudioContext.resumeRejects
      ? Promise.reject(new Error('no gesture'))
      : Promise.resolve();
  }

  createOscillator() {
    const osc: FakeOscillator = { type: '', started: null, stopped: null, connectedTo: null };
    this.oscillators.push(osc);
    return {
      get type() {
        return osc.type;
      },
      set type(value: string) {
        osc.type = value;
      },
      frequency: { setValueAtTime: vi.fn() },
      connect: (target: unknown) => {
        osc.connectedTo = target;
      },
      start: (when: number) => {
        osc.started = when;
      },
      stop: (when: number) => {
        osc.stopped = when;
      },
    };
  }

  createGain() {
    return {
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
    };
  }

  static reset(): void {
    FakeAudioContext.instances = [];
    FakeAudioContext.nextState = 'running';
    FakeAudioContext.throwOnConstruct = false;
    FakeAudioContext.resumeRejects = false;
  }
}

// A fake `new Audio(url).play()` that records the URLs, pause calls, and can be told to refuse.
const audioUrls: string[] = [];
const audioInstances: FakeAudio[] = [];
let playRejects = false;
class FakeAudio {
  url: string;
  currentTime = 1;
  pauseCalls = 0;
  constructor(url: string) {
    this.url = url;
    audioUrls.push(url);
    audioInstances.push(this);
  }
  pause(): void {
    this.pauseCalls += 1;
  }
  play(): Promise<void> {
    return playRejects ? Promise.reject(new Error('autoplay blocked')) : Promise.resolve();
  }
}

// Notes in each built-in chime. If a recipe is edited on purpose, update the number here.
const NOTES = { coin: 3, treasure: 5, fanfare: 6, celebrate: 6 } as const;

/** Loads a fresh copy of the module so its shared AudioContext starts empty. */
async function loadSounds(files?: string[]): Promise<SoundsModule> {
  vi.resetModules();
  if (files) vi.stubGlobal('__CUSTOM_SOUND_FILES__', files);
  return import('../../src/web/lib/sounds');
}

/** Lets the rejected `play()` promise and its `.catch` run. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  FakeAudioContext.reset();
  audioUrls.length = 0;
  playRejects = false;
  vi.stubGlobal('window', { AudioContext: FakeAudioContext });
  vi.stubGlobal('Audio', FakeAudio);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** All oscillators created across the fake contexts. */
function allNotes(): FakeOscillator[] {
  return FakeAudioContext.instances.flatMap((c) => c.oscillators);
}

describe('SOUND_CHOICES', () => {
  it('offers only the four built-in sounds when no custom files are bundled', async () => {
    vi.stubGlobal('__CUSTOM_SOUND_FILES__', undefined);
    const { SOUND_CHOICES } = await loadSounds();
    expect(SOUND_CHOICES.map((c) => c.key)).toEqual(['coin', 'treasure', 'fanfare', 'celebrate']);
    expect(SOUND_CHOICES.every((c) => c.url === undefined)).toBe(true);
  });

  it('adds custom files and lets a bundled file replace a built-in chime', async () => {
    const { SOUND_CHOICES } = await loadSounds(['coin.mp3', 'custom-happy-horn.mp3', 'notes.txt']);
    expect(SOUND_CHOICES.find((c) => c.key === 'coin')?.url).toBe('/sounds/coin.mp3');
    const custom = SOUND_CHOICES.find((c) => c.key === 'custom-happy-horn');
    expect(custom).toMatchObject({ label: 'Happy horn', url: '/sounds/custom-happy-horn.mp3' });
    expect(SOUND_CHOICES.some((c) => c.key === 'notes')).toBe(false);
  });
});

describe('soundChoice', () => {
  it('finds a stored key and ignores empty, random and unknown keys', async () => {
    const { soundChoice } = await loadSounds([]);
    expect(soundChoice('treasure')?.key).toBe('treasure');
    expect(soundChoice(null)).toBeUndefined();
    expect(soundChoice(undefined)).toBeUndefined();
    expect(soundChoice('')).toBeUndefined();
    expect(soundChoice('random')).toBeUndefined();
    expect(soundChoice('no-such-sound')).toBeUndefined();
  });

  it('resolves every legacy key to its built-in slot (an empty map in the template)', async () => {
    const { soundChoice } = await loadSounds([]);
    for (const [legacyKey, { slot }] of Object.entries(LEGACY_SOUND_MAP)) {
      expect(soundChoice(legacyKey)?.key).toBe(slot);
    }
  });
});

describe('playSynthesizedSound', () => {
  it.each(Object.entries(NOTES))('schedules every note of the %s chime', async (slot, count) => {
    const { playSynthesizedSound } = await loadSounds([]);
    playSynthesizedSound(slot as keyof typeof NOTES);
    const notes = allNotes();
    expect(notes).toHaveLength(count);
    for (const note of notes) {
      expect(note.connectedTo).toBeDefined();
      expect(note.started).not.toBeNull();
      expect(note.stopped).toBeGreaterThan(note.started ?? Infinity);
    }
  });

  it('reuses one AudioContext across calls so repeated taps stay crisp', async () => {
    const { playSynthesizedSound } = await loadSounds([]);
    playSynthesizedSound('coin');
    playSynthesizedSound('coin');
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(allNotes()).toHaveLength(NOTES.coin * 2);
  });

  it('opens a new AudioContext when the shared one was closed', async () => {
    const { playSynthesizedSound } = await loadSounds([]);
    playSynthesizedSound('coin');
    const first = FakeAudioContext.instances[0];
    if (first) first.state = 'closed';
    playSynthesizedSound('coin');
    expect(FakeAudioContext.instances).toHaveLength(2);
  });

  it('resumes a suspended context, and ignores a refused resume', async () => {
    FakeAudioContext.nextState = 'suspended';
    FakeAudioContext.resumeRejects = true;
    const { playSynthesizedSound } = await loadSounds([]);
    expect(() => playSynthesizedSound('coin')).not.toThrow();
    await flush();
    expect(FakeAudioContext.instances[0]?.resumeCalls).toBe(1);
    expect(allNotes()).toHaveLength(NOTES.coin);
  });

  it('uses the prefixed AudioContext on browsers that only have that one', async () => {
    vi.stubGlobal('window', { webkitAudioContext: FakeAudioContext });
    const { playSynthesizedSound } = await loadSounds([]);
    playSynthesizedSound('fanfare');
    expect(allNotes()).toHaveLength(NOTES.fanfare);
  });

  it('does nothing without a window or without Web Audio', async () => {
    const { playSynthesizedSound } = await loadSounds([]);
    vi.stubGlobal('window', {});
    expect(() => playSynthesizedSound('coin')).not.toThrow();
    vi.unstubAllGlobals();
    vi.stubGlobal('window', undefined);
    expect(() => playSynthesizedSound('coin')).not.toThrow();
    expect(FakeAudioContext.instances).toHaveLength(0);
  });

  it('never throws when the browser blocks audio', async () => {
    FakeAudioContext.throwOnConstruct = true;
    const { playSynthesizedSound } = await loadSounds([]);
    expect(() => playSynthesizedSound('coin')).not.toThrow();
  });
});

describe('playSound', () => {
  it('plays nothing for an empty or unknown key', async () => {
    const { playSound } = await loadSounds([]);
    playSound(null);
    playSound(undefined);
    playSound('no-such-sound');
    expect(allNotes()).toHaveLength(0);
    expect(audioUrls).toEqual([]);
  });

  it('synthesizes a built-in sound when no MP3 is bundled', async () => {
    const { playSound } = await loadSounds([]);
    playSound('treasure');
    expect(allNotes()).toHaveLength(NOTES.treasure);
    expect(audioUrls).toEqual([]);
  });

  it('plays the bundled MP3 instead of the chime', async () => {
    const { playSound } = await loadSounds(['coin.mp3']);
    playSound('coin');
    await flush();
    expect(audioUrls).toEqual(['/sounds/coin.mp3']);
    expect(allNotes()).toHaveLength(0);
  });

  it('stops and rewinds the previous MP3 before playing the next sound', async () => {
    audioInstances.length = 0;
    const { playSound } = await loadSounds(['coin.mp3', 'treasure.mp3']);
    playSound('coin');
    playSound('treasure');
    await flush();
    expect(audioInstances).toHaveLength(2);
    expect(audioInstances[0]!.pauseCalls).toBe(1);
    expect(audioInstances[0]!.currentTime).toBe(0);
    expect(audioInstances[1]!.pauseCalls).toBe(0);
  });

  it('falls back to the chime when the browser refuses the MP3', async () => {
    playRejects = true;
    const { playSound } = await loadSounds(['coin.mp3']);
    playSound('coin');
    await flush();
    expect(audioUrls).toEqual(['/sounds/coin.mp3']);
    expect(allNotes()).toHaveLength(NOTES.coin);
  });

  it('stays quiet when a custom MP3 is refused, because it has no chime to fall back to', async () => {
    playRejects = true;
    const { playSound } = await loadSounds(['custom-happy-horn.mp3']);
    playSound('custom-happy-horn');
    await flush();
    expect(audioUrls).toEqual(['/sounds/custom-happy-horn.mp3']);
    expect(allNotes()).toHaveLength(0);
  });

  it('picks from the available sounds for the random key', async () => {
    const { playSound, SOUND_CHOICES } = await loadSounds([]);
    const first = SOUND_CHOICES[0]?.key as keyof typeof NOTES;
    const last = SOUND_CHOICES[SOUND_CHOICES.length - 1]?.key as keyof typeof NOTES;
    const random = vi.spyOn(Math, 'random');
    random.mockReturnValue(0);
    playSound('random');
    expect(allNotes()).toHaveLength(NOTES[first]);
    random.mockReturnValue(0.999);
    playSound('random');
    expect(allNotes()).toHaveLength(NOTES[first] + NOTES[last]);
  });
});

describe('playAchievementSound', () => {
  it.each([
    [0, 'treasure'],
    [0.4, 'fanfare'],
    [0.99, 'celebrate'],
  ] as const)('with the dice at %s plays the %s chime', async (dice, slot) => {
    vi.spyOn(Math, 'random').mockReturnValue(dice);
    const { playAchievementSound } = await loadSounds([]);
    playAchievementSound();
    expect(allNotes()).toHaveLength(NOTES[slot]);
  });
});
