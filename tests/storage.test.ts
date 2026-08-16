import { beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_PREFERENCES,
  STORAGE_KEY,
  loadPreferences,
  readStorage,
  safeStorage,
  writeStorage,
} from '../src/lib/storage';
import { formatBytes, formatClock, formatResolution, percent, relativeTime, snapshotFilename } from '../src/lib/format';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  throwOnWrite = false;
  throwOnRead = false;

  get length(): number {
    return this.data.size;
  }

  clear(): void {
    this.data.clear();
  }

  getItem(key: string): string | null {
    if (this.throwOnRead) throw new Error('blocked');
    return this.data.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.throwOnWrite) throw new Error('quota exceeded');
    this.data.set(key, value);
  }
}

let store: MemoryStorage;

beforeEach(() => {
  store = new MemoryStorage();
});

describe('preferences', () => {
  it('start from Japanese with detection on', () => {
    expect(loadPreferences(store)).toEqual(DEFAULT_PREFERENCES);
    expect(DEFAULT_PREFERENCES.lang).toBe('ja');
    expect(DEFAULT_PREFERENCES.analysis).toBe('motion');
    expect(DEFAULT_PREFERENCES.seenIntro).toBe(false);
  });

  it('round-trip a full preference set', () => {
    const prefs = { ...DEFAULT_PREFERENCES, lang: 'en' as const, theme: 'forest' as const, fps: 12 };
    expect(writeStorage(prefs, store)).toBe(true);
    expect(loadPreferences(store)).toEqual(prefs);
  });

  it('are stored under a versioned key', () => {
    writeStorage(DEFAULT_PREFERENCES, store);
    expect(STORAGE_KEY).toContain('v2');
    expect(store.getItem(STORAGE_KEY)).toContain('"lang"');
  });

  it('ignore values of the wrong type', () => {
    store.setItem(STORAGE_KEY, JSON.stringify({ fps: 'fast', seenIntro: 'yes', theme: 'forest' }));
    const prefs = loadPreferences(store);
    expect(prefs.fps).toBe(DEFAULT_PREFERENCES.fps);
    expect(prefs.seenIntro).toBe(false);
    expect(prefs.theme).toBe('forest');
  });

  it('ignore unknown keys', () => {
    store.setItem(STORAGE_KEY, JSON.stringify({ rootkit: true }));
    expect(loadPreferences(store)).toEqual(DEFAULT_PREFERENCES);
  });

  it.each([
    ['not json', 'not json at all'],
    ['an array', '[1,2,3]'],
    ['null', 'null'],
    ['a string', '"hello"'],
  ])('survive %s in storage', (_label, raw) => {
    store.setItem(STORAGE_KEY, raw);
    expect(loadPreferences(store)).toEqual(DEFAULT_PREFERENCES);
  });

  it('survive a storage that refuses to write', () => {
    store.throwOnWrite = true;
    expect(writeStorage(DEFAULT_PREFERENCES, store)).toBe(false);
  });

  it('survive a storage that refuses to read', () => {
    store.throwOnRead = true;
    expect(readStorage(store)).toEqual({});
  });

  it('degrade gracefully with no storage at all', () => {
    expect(readStorage(null)).toEqual({});
    expect(writeStorage(DEFAULT_PREFERENCES, null)).toBe(false);
    expect(loadPreferences(null)).toEqual(DEFAULT_PREFERENCES);
  });

  it('find the real localStorage in a browser context', () => {
    expect(safeStorage()).toBe(window.localStorage);
  });
});

describe('format helpers', () => {
  it('formats byte counts', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(20480)).toBe('20 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('formats resolutions', () => {
    expect(formatResolution(640, 480)).toBe('640×480');
    expect(formatResolution(0, 0)).toBe('—');
  });

  it('formats percentages within bounds', () => {
    expect(percent(0.5)).toBe('50%');
    expect(percent(2)).toBe('100%');
    expect(percent(-1)).toBe('0%');
  });

  it('formats a clock time', () => {
    const at = new Date(2024, 0, 2, 9, 5, 3).getTime() / 1000;
    expect(formatClock(at)).toBe('09:05:03');
  });

  it('bucketizes relative time', () => {
    const now = 1_000_000_000_000;
    const seconds = now / 1000;
    expect(relativeTime(seconds - 5, now)).toEqual({ value: 5, unit: 'second' });
    expect(relativeTime(seconds - 120, now)).toEqual({ value: 2, unit: 'minute' });
    expect(relativeTime(seconds - 7200, now)).toEqual({ value: 2, unit: 'hour' });
    expect(relativeTime(seconds - 172800, now)).toEqual({ value: 2, unit: 'day' });
  });

  it('never reports negative elapsed time', () => {
    expect(relativeTime(Date.now() / 1000 + 60).value).toBe(0);
  });

  it('builds a safe snapshot filename', () => {
    const at = new Date(2024, 4, 6, 7, 8, 9);
    expect(snapshotFilename('Front Door', at)).toBe('browsecam_Front_Door_20240506-070809.jpg');
    expect(snapshotFilename('../etc/passwd', at)).toContain('etc_passwd');
    expect(snapshotFilename('', at)).toContain('camera');
    expect(snapshotFilename('玄関', at)).toMatch(/^browsecam_.+\.jpg$/);
  });
});
