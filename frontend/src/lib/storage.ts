/** Preference persistence. Every access is guarded: private mode throws. */

import { DEFAULT_FPS, DEFAULT_QUALITY, DEFAULT_RESOLUTION, type Facing } from './capture';
import type { Lang } from '../i18n/dictionaries';
import type { ThemeId, ThemeMode } from '../theme/palettes';

export const STORAGE_KEY = 'browsecam.preferences.v1';

export interface Preferences {
  lang: Lang;
  theme: ThemeId;
  mode: ThemeMode;
  cameraName: string;
  autoJoin: boolean;
  fps: number;
  quality: number;
  resolution: string;
  facing: Facing;
  mirror: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  lang: 'ja',
  theme: 'ocean',
  mode: 'system',
  cameraName: '',
  autoJoin: true,
  fps: DEFAULT_FPS,
  quality: DEFAULT_QUALITY,
  resolution: DEFAULT_RESOLUTION,
  facing: 'environment',
  mirror: false,
};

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

/** Merge stored values over the defaults, discarding anything unrecognised. */
export function loadPreferences(store: Storage | null = safeStorage()): Preferences {
  const stored = readStorage(store);
  const merged: Preferences = { ...DEFAULT_PREFERENCES };
  for (const key of Object.keys(DEFAULT_PREFERENCES) as (keyof Preferences)[]) {
    const value = stored[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== typeof DEFAULT_PREFERENCES[key]) continue;
    (merged[key] as unknown) = value;
  }
  return merged;
}

export function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}
