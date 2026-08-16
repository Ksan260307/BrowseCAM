/** Preference persistence. Every access is guarded: private mode throws. */

import {
  DEFAULT_FPS,
  DEFAULT_QUALITY,
  DEFAULT_RESOLUTION,
  RESOLUTIONS,
  clampFps,
  clampQuality,
  type Facing,
} from './capture';
import { ANALYSIS_MODES, type AnalysisMode } from './analysis/pipeline';
import { isLang, type Lang } from '../i18n/dictionaries';
import { isThemeId, isThemeMode, type ThemeId, type ThemeMode } from '../theme/palettes';

export const STORAGE_KEY = 'browsecam.preferences.v2';

export interface Preferences {
  lang: Lang;
  theme: ThemeId;
  mode: ThemeMode;
  deviceName: string;
  fps: number;
  quality: number;
  resolution: string;
  facing: Facing;
  mirror: boolean;
  analysis: AnalysisMode;
  /** Skip the role chooser once the user has picked before. */
  seenIntro: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  lang: 'ja',
  theme: 'ocean',
  mode: 'system',
  deviceName: '',
  fps: DEFAULT_FPS,
  quality: DEFAULT_QUALITY,
  resolution: DEFAULT_RESOLUTION,
  facing: 'environment',
  mirror: false,
  analysis: 'motion',
  seenIntro: false,
};

export function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readStorage(store: Storage | null = safeStorage()): Partial<Preferences> {
  if (!store) return {};
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Partial<Preferences>;
  } catch {
    return {};
  }
}

export function writeStorage(prefs: Preferences, store: Storage | null = safeStorage()): boolean {
  if (!store) return false;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

/**
 * Per-field validation for stored preferences.
 *
 * A matching primitive type is not enough: `theme: "rootkit"` is a string like
 * any other, and letting it through would put an unknown value in front of
 * every consumer. Each field states what it will actually accept.
 */
const VALIDATORS: { [K in keyof Preferences]: (value: unknown) => Preferences[K] | undefined } = {
  lang: (value) => (isLang(value) ? value : undefined),
  theme: (value) => (isThemeId(value) ? (value as ThemeId) : undefined),
  mode: (value) => (isThemeMode(value) ? (value as ThemeMode) : undefined),
  deviceName: (value) => (typeof value === 'string' ? sanitiseStoredName(value) : undefined),
  fps: (value) => (typeof value === 'number' && Number.isFinite(value) ? clampFps(value) : undefined),
  quality: (value) => (typeof value === 'number' && Number.isFinite(value) ? clampQuality(value) : undefined),
  resolution: (value) =>
    typeof value === 'string' && RESOLUTIONS.some((preset) => preset.id === value) ? value : undefined,
  facing: (value) => (value === 'user' || value === 'environment' ? (value as Facing) : undefined),
  mirror: (value) => (typeof value === 'boolean' ? value : undefined),
  analysis: (value) =>
    typeof value === 'string' && (ANALYSIS_MODES as string[]).includes(value)
      ? (value as AnalysisMode)
      : undefined,
  seenIntro: (value) => (typeof value === 'boolean' ? value : undefined),
};

/** Strip control characters and clamp; a stored name still reaches the UI. */
function sanitiseStoredName(value: string): string {
  return Array.from(value)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .slice(0, 32);
}

/** Merge stored values over the defaults, discarding anything unrecognised. */
export function loadPreferences(store: Storage | null = safeStorage()): Preferences {
  const stored = readStorage(store);
  const merged: Preferences = { ...DEFAULT_PREFERENCES };
  for (const key of Object.keys(DEFAULT_PREFERENCES) as (keyof Preferences)[]) {
    // Only own keys count: a stored `__proto__` must never reach the merge.
    if (!Object.prototype.hasOwnProperty.call(stored, key)) continue;
    const accepted = VALIDATORS[key](stored[key]);
    if (accepted === undefined) continue;
    (merged[key] as unknown) = accepted;
  }
  return merged;
}
