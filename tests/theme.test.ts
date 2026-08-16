import { describe, expect, it } from 'vitest';

import {
  DEFAULT_THEME,
  THEMES,
  THEME_MODES,
  applyTheme,
  colorsFor,
  isThemeId,
  isThemeMode,
  resolveScheme,
  themeById,
} from '../src/theme/palettes';

describe('theme registry', () => {
  it('ships five themes with a stable default', () => {
    expect(THEMES).toHaveLength(5);
    expect(THEMES.map((entry) => entry.id)).toContain(DEFAULT_THEME);
  });

  it('gives every theme a light and a dark ramp', () => {
    for (const theme of THEMES) {
      for (const scheme of ['light', 'dark'] as const) {
        const colors = theme[scheme];
        expect(Object.keys(colors).length).toBeGreaterThan(8);
        for (const [key, value] of Object.entries(colors)) {
          expect(value, `${theme.id}.${scheme}.${key}`).toMatch(/^(#|rgba?\()/);
        }
      }
    }
  });

  it('labels every theme in both languages', () => {
    for (const theme of THEMES) {
      expect(theme.label.ja).not.toBe('');
      expect(theme.label.en).not.toBe('');
    }
  });

  it('validates ids and modes', () => {
    expect(isThemeId('ocean')).toBe(true);
    expect(isThemeId('neon')).toBe(false);
    expect(isThemeMode('system')).toBe(true);
    expect(isThemeMode('auto')).toBe(false);
    expect(THEME_MODES).toEqual(['light', 'dark', 'system']);
  });

  it('falls back to the first theme for an unknown id', () => {
    expect(themeById('nope' as never).id).toBe(THEMES[0].id);
  });
});

describe('resolveScheme', () => {
  it('honours an explicit mode', () => {
    expect(resolveScheme('light', true)).toBe('light');
    expect(resolveScheme('dark', false)).toBe('dark');
  });

  it('follows the OS in system mode', () => {
    expect(resolveScheme('system', true)).toBe('dark');
    expect(resolveScheme('system', false)).toBe('light');
  });
});

describe('applyTheme', () => {
  it('writes kebab-cased custom properties', () => {
    const root = document.createElement('div');
    applyTheme(root, 'forest', 'dark');
    expect(root.style.getPropertyValue('--bc-accent')).toBe(colorsFor('forest', 'dark').accent);
    expect(root.style.getPropertyValue('--bc-surface-alt')).toBe(colorsFor('forest', 'dark').surfaceAlt);
    expect(root.style.getPropertyValue('--bc-text-muted')).toBe(colorsFor('forest', 'dark').textMuted);
  });

  it('records the theme and scheme as data attributes', () => {
    const root = document.createElement('div');
    applyTheme(root, 'sunset', 'light');
    expect(root.dataset.theme).toBe('sunset');
    expect(root.dataset.scheme).toBe('light');
  });

  it('switches cleanly between themes', () => {
    const root = document.createElement('div');
    applyTheme(root, 'ocean', 'light');
    const before = root.style.getPropertyValue('--bc-accent');
    applyTheme(root, 'violet', 'light');
    expect(root.style.getPropertyValue('--bc-accent')).not.toBe(before);
  });

  it('returns the applied palette', () => {
    const root = document.createElement('div');
    expect(applyTheme(root, 'mono', 'dark')).toEqual(colorsFor('mono', 'dark'));
  });
});
