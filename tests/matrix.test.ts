/**
 * Exhaustive matrices.
 *
 * These walk every value of a closed set — every translation key, every theme
 * in every scheme, every resolution preset — so a gap reports the exact
 * offending entry instead of one failure covering a hundred possibilities.
 */

import { describe, expect, it } from 'vitest';

import { en } from '../src/i18n/en';
import { ja } from '../src/i18n/ja';
import { LANGS, translate, type Lang, type TranslationKey } from '../src/i18n/dictionaries';
import { THEMES, THEME_MODES, applyTheme, colorsFor, resolveScheme } from '../src/theme/palettes';
import { ANALYSIS_MODES, buildAnalyzer } from '../src/lib/analysis';
import { RESOLUTIONS, buildConstraints, qualityToBitrate, resolutionById } from '../src/lib/capture';
import { REMOTE_ACTIONS, parseControlMessage } from '../src/lib/control';
import { describeMediaError } from '../src/lib/camera';

const KEYS = Object.keys(ja) as TranslationKey[];
const LANG_IDS = LANGS.map((entry) => entry.id);
const SCHEMES = ['light', 'dark'] as const;

/** Every colour token a stylesheet reads. */
const TOKENS = [
  'bg',
  'surface',
  'surfaceAlt',
  'border',
  'text',
  'textMuted',
  'accent',
  'accentText',
  'accentSoft',
  'danger',
  'success',
  'warning',
  'shadow',
] as const;

// --------------------------------------------------------------------------- //
// Translations
// --------------------------------------------------------------------------- //
describe('every translation key', () => {
  it.each(KEYS)('%s is present and non-empty in both languages', (key) => {
    expect(typeof ja[key]).toBe('string');
    expect(ja[key].trim()).not.toBe('');
    expect(typeof en[key]).toBe('string');
    expect(en[key].trim()).not.toBe('');
  });

  it.each(KEYS)('%s uses the same placeholders in both languages', (key) => {
    const placeholders = (value: string) => [...(value.match(/\{(\w+)\}/g) ?? [])].sort();
    expect(placeholders(en[key])).toEqual(placeholders(ja[key]));
  });

  it('all resolve through translate() in every language', () => {
    for (const key of KEYS) {
      for (const lang of LANG_IDS) {
        const result = translate(lang as Lang, key);
        expect(result, `${lang}.${key}`).not.toBe(key);
        expect(result.trim(), `${lang}.${key}`).not.toBe('');
      }
    }
  });

  it('none carry leftover template syntax or TODOs', () => {
    for (const key of KEYS) {
      for (const value of [ja[key], en[key]]) {
        expect(value, key).not.toMatch(/\$\{/);
        expect(value, key).not.toMatch(/\{\{/);
        expect(value, key).not.toMatch(/TODO/i);
      }
    }
  });
});

describe('translation interpolation', () => {
  const withPlaceholders = KEYS.filter((key) => /\{(\w+)\}/.test(ja[key]));

  it('there are placeholder-bearing keys to exercise', () => {
    expect(withPlaceholders.length).toBeGreaterThan(3);
  });

  it.each(withPlaceholders)('%s substitutes its placeholder in both languages', (key) => {
    const names = [...ja[key].matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    const vars = Object.fromEntries(names.map((name) => [name, 'XX']));
    for (const lang of LANG_IDS) {
      const result = translate(lang as Lang, key, vars);
      expect(result).toContain('XX');
      expect(result).not.toMatch(/\{\w+\}/);
    }
  });
});

// --------------------------------------------------------------------------- //
// Themes
// --------------------------------------------------------------------------- //
describe('every theme', () => {
  const combos = THEMES.flatMap((theme) => SCHEMES.map((scheme) => ({ theme, scheme })));

  it.each(combos)('$theme.id/$scheme defines every colour token', ({ theme, scheme }) => {
    const colors = colorsFor(theme.id, scheme);
    for (const token of TOKENS) {
      expect(colors[token], `${theme.id}/${scheme}.${token}`).toMatch(/^(#[0-9a-f]{3,8}|rgba?\()/i);
    }
  });

  it.each(combos)('$theme.id/$scheme writes every token as a CSS variable', ({ theme, scheme }) => {
    const root = document.createElement('div');
    applyTheme(root, theme.id, scheme);
    for (const token of TOKENS) {
      const name = `--bc-${token.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`;
      expect(root.style.getPropertyValue(name), name).not.toBe('');
    }
    expect(root.dataset.theme).toBe(theme.id);
    expect(root.dataset.scheme).toBe(scheme);
  });

  it.each(combos)('$theme.id/$scheme keeps text and background distinct', ({ theme, scheme }) => {
    const colors = colorsFor(theme.id, scheme);
    expect(colors.text.toLowerCase()).not.toBe(colors.bg.toLowerCase());
    expect(colors.text.toLowerCase()).not.toBe(colors.surface.toLowerCase());
    expect(colors.accent.toLowerCase()).not.toBe(colors.accentText.toLowerCase());
  });

  it.each(THEMES)('$id is labelled in both languages and has a swatch', (theme) => {
    expect(theme.label.ja.trim()).not.toBe('');
    expect(theme.label.en.trim()).not.toBe('');
    expect(theme.swatch).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it.each(THEMES)('$id renders differently in light and dark', (theme) => {
    expect(colorsFor(theme.id, 'light').bg).not.toBe(colorsFor(theme.id, 'dark').bg);
  });

  it.each(THEME_MODES)('%s resolves to a concrete scheme either way', (mode) => {
    for (const prefersDark of [true, false]) {
      expect(SCHEMES).toContain(resolveScheme(mode, prefersDark));
    }
  });
});

// --------------------------------------------------------------------------- //
// Capture presets
// --------------------------------------------------------------------------- //
describe('every resolution preset', () => {
  it.each(RESOLUTIONS)('$id round-trips through resolutionById', (preset) => {
    expect(resolutionById(preset.id)).toEqual(preset);
  });

  it.each(RESOLUTIONS)('$id builds sane constraints', (preset) => {
    const video = buildConstraints({ resolution: preset.id }).video as MediaTrackConstraints;
    expect(video.width).toEqual({ ideal: preset.width });
    expect(video.height).toEqual({ ideal: preset.height });
  });

  it.each(RESOLUTIONS)('$id has a positive bitrate at every quality', (preset) => {
    for (const quality of [10, 25, 50, 75, 100]) {
      const bitrate = qualityToBitrate(quality, preset.id);
      expect(bitrate).toBeGreaterThan(0);
      expect(Number.isFinite(bitrate)).toBe(true);
    }
  });

  it.each(RESOLUTIONS)('$id scales its bitrate monotonically with quality', (preset) => {
    expect(qualityToBitrate(100, preset.id)).toBeGreaterThan(qualityToBitrate(50, preset.id));
    expect(qualityToBitrate(50, preset.id)).toBeGreaterThan(qualityToBitrate(10, preset.id));
  });

  it.each(RESOLUTIONS)('$id has a label and plausible dimensions', (preset) => {
    expect(preset.label).toMatch(/\d+p/);
    expect(preset.width).toBeGreaterThan(preset.height * 0.9);
    expect(preset.width).toBeLessThanOrEqual(1920);
  });
});

// --------------------------------------------------------------------------- //
// Analysis modes
// --------------------------------------------------------------------------- //
describe('every analysis mode', () => {
  it.each(ANALYSIS_MODES)('%s builds without throwing', (mode) => {
    expect(() => buildAnalyzer(mode)).not.toThrow();
  });

  it.each(ANALYSIS_MODES)('%s has a label in both languages', (mode) => {
    expect(ja).toHaveProperty(`settings.analysis.${mode}`);
    expect(en).toHaveProperty(`settings.analysis.${mode}`);
  });
});

// --------------------------------------------------------------------------- //
// Remote actions
// --------------------------------------------------------------------------- //
describe('every remote action', () => {
  it.each(REMOTE_ACTIONS)('%s parses as a command', (action) => {
    expect(parseControlMessage(JSON.stringify({ type: 'command', action }))).toMatchObject({
      type: 'command',
      action,
    });
  });

  it.each(REMOTE_ACTIONS)('%s accepts a boolean, a number and nothing', (action) => {
    for (const value of [true, false, 0, 42, null]) {
      const message = parseControlMessage(JSON.stringify({ type: 'command', action, value }));
      expect(message).toMatchObject({ type: 'command', action });
    }
  });
});

// --------------------------------------------------------------------------- //
// Camera error keys
// --------------------------------------------------------------------------- //
describe('every camera failure', () => {
  const cases = [
    'NotAllowedError',
    'SecurityError',
    'NotFoundError',
    'OverconstrainedError',
    'NotReadableError',
    'NotSupportedError',
    'AbortError',
    'TypeError',
    'SomethingNew',
  ];

  it.each(cases)('%s maps to a key that exists in both dictionaries', (name) => {
    const key = describeMediaError({ name }) as TranslationKey;
    expect(ja).toHaveProperty(key);
    expect(en).toHaveProperty(key);
  });
});

// --------------------------------------------------------------------------- //
// Link states and pairing errors
// --------------------------------------------------------------------------- //
describe('every user-facing state has copy', () => {
  it.each(['idle', 'preparing', 'awaiting', 'connecting', 'live', 'closed', 'failed'])(
    'state.%s is translated',
    (state) => {
      const key = `state.${state}` as TranslationKey;
      expect(translate('ja', key)).not.toBe(key);
      expect(translate('en', key)).not.toBe(key);
    },
  );

  it.each(['create', 'expired', 'mismatch', 'malformed', 'notLocal', 'version', 'kind', 'full', 'generic'])(
    'pairing.error.%s is translated',
    (code) => {
      const key = `pairing.error.${code}` as TranslationKey;
      expect(translate('ja', key)).not.toBe(key);
      expect(translate('en', key)).not.toBe(key);
    },
  );

  it.each(['denied', 'notFound', 'busy', 'insecure', 'unsupported', 'unknown'])(
    'camera.error.%s is translated',
    (code) => {
      const key = `camera.error.${code}` as TranslationKey;
      expect(translate('ja', key)).not.toBe(key);
      expect(translate('en', key)).not.toBe(key);
    },
  );
});
