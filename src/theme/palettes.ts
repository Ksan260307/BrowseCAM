/**
 * Theme colours as CSS custom properties.
 *
 * Every theme ships a light and a dark ramp; `mode: 'system'` follows the OS.
 * Contrast pairs were chosen to stay at or above WCAG AA for body text.
 */

export type ThemeId = 'ocean' | 'forest' | 'sunset' | 'violet' | 'mono';
export type ThemeMode = 'light' | 'dark' | 'system';
export type Scheme = 'light' | 'dark';

export interface ThemeColors {
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  accentText: string;
  accentSoft: string;
  danger: string;
  success: string;
  warning: string;
  shadow: string;
}

export interface Theme {
  id: ThemeId;
  label: { ja: string; en: string };
  swatch: string;
  light: ThemeColors;
  dark: ThemeColors;
}

const neutralLight = {
  bg: '#f4f6f9',
  surface: '#ffffff',
  surfaceAlt: '#eef1f6',
  border: '#d6dce6',
  text: '#12181f',
  textMuted: '#5a6472',
  danger: '#c02a37',
  success: '#1a7f4b',
  warning: '#a86400',
  shadow: 'rgba(15, 25, 40, 0.12)',
};

const neutralDark = {
  bg: '#0e1218',
  surface: '#171d26',
  surfaceAlt: '#1f2631',
  border: '#2c3440',
  text: '#eef2f7',
  textMuted: '#9aa6b6',
  danger: '#ff7b85',
  success: '#5ad493',
  warning: '#f2b955',
  shadow: 'rgba(0, 0, 0, 0.5)',
};

function theme(
  id: ThemeId,
  label: { ja: string; en: string },
  lightAccent: string,
  darkAccent: string,
  lightSoft: string,
  darkSoft: string,
  accentText = '#ffffff',
): Theme {
  return {
    id,
    label,
    swatch: lightAccent,
    light: { ...neutralLight, accent: lightAccent, accentText, accentSoft: lightSoft },
    dark: { ...neutralDark, accent: darkAccent, accentText: '#08121c', accentSoft: darkSoft },
  };
}

export const THEMES: Theme[] = [
  theme('ocean', { ja: 'オーシャン', en: 'Ocean' }, '#1565c0', '#64b5f6', '#dceafb', '#12283f'),
  theme('forest', { ja: 'フォレスト', en: 'Forest' }, '#2e7d32', '#7bd88f', '#dcf0dd', '#16301f'),
  theme('sunset', { ja: 'サンセット', en: 'Sunset' }, '#c2410c', '#ffab6b', '#fde6d6', '#33200f'),
  theme('violet', { ja: 'バイオレット', en: 'Violet' }, '#6d3fc4', '#c4a6ff', '#eae0fb', '#26183d'),
  theme('mono', { ja: 'モノクロ', en: 'Monochrome' }, '#39414d', '#c9d2de', '#e4e8ee', '#252c36'),
];

export const DEFAULT_THEME: ThemeId = 'ocean';
export const THEME_MODES: ThemeMode[] = ['light', 'dark', 'system'];

export function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some((entry) => entry.id === value);
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return THEME_MODES.includes(value as ThemeMode);
}

export function themeById(id: ThemeId): Theme {
  return THEMES.find((entry) => entry.id === id) ?? THEMES[0];
}

/** Resolve `system` against the current media query result. */
export function resolveScheme(mode: ThemeMode, prefersDark: boolean): Scheme {
  if (mode === 'system') return prefersDark ? 'dark' : 'light';
  return mode;
}

export function colorsFor(id: ThemeId, scheme: Scheme): ThemeColors {
  return themeById(id)[scheme];
}

/** Write the palette onto an element as `--bc-*` custom properties. */
export function applyTheme(root: HTMLElement, id: ThemeId, scheme: Scheme): ThemeColors {
  const colors = colorsFor(id, scheme);
  for (const [key, value] of Object.entries(colors)) {
    root.style.setProperty(`--bc-${toKebab(key)}`, value);
  }
  root.dataset.theme = id;
  root.dataset.scheme = scheme;
  root.style.colorScheme = scheme;
  return colors;
}

function toKebab(value: string): string {
  return value.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
}
