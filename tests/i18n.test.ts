import { describe, expect, it } from 'vitest';

import { en } from '../src/i18n/en';
import { ja } from '../src/i18n/ja';
import { DEFAULT_LANG, LANGS, detectLang, dictionaries, isLang, translate } from '../src/i18n/dictionaries';

describe('dictionaries', () => {
  it('default to Japanese', () => {
    expect(DEFAULT_LANG).toBe('ja');
  });

  it('expose both languages', () => {
    expect(LANGS.map((entry) => entry.id)).toEqual(['ja', 'en']);
    expect(Object.keys(dictionaries)).toEqual(['ja', 'en']);
  });

  it('have identical key sets', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ja).sort());
  });

  it('have no empty strings', () => {
    for (const [lang, dictionary] of Object.entries(dictionaries)) {
      for (const [key, value] of Object.entries(dictionary)) {
        expect(value.trim(), `${lang}.${key} is empty`).not.toBe('');
      }
    }
  });

  it('keep placeholders consistent across languages', () => {
    const placeholders = (value: string) => (value.match(/\{(\w+)\}/g) ?? []).sort();
    for (const key of Object.keys(ja) as (keyof typeof ja)[]) {
      expect(placeholders(en[key]), `placeholders differ for ${key}`).toEqual(placeholders(ja[key]));
    }
  });

  it('cover every link state and pairing error', () => {
    for (const state of ['idle', 'preparing', 'awaiting', 'connecting', 'live', 'closed', 'failed']) {
      expect(ja).toHaveProperty(`state.${state}`);
    }
    for (const code of ['create', 'expired', 'mismatch', 'malformed', 'notLocal', 'version', 'kind', 'full', 'generic']) {
      expect(ja).toHaveProperty(`pairing.error.${code}`);
    }
  });

  it('cover every camera error key the code can produce', () => {
    for (const key of ['denied', 'notFound', 'busy', 'insecure', 'unsupported', 'unknown']) {
      expect(ja).toHaveProperty(`camera.error.${key}`);
    }
  });
});

describe('translate', () => {
  it('returns the requested language', () => {
    expect(translate('ja', 'controls.snapshot')).toBe(ja['controls.snapshot']);
    expect(translate('en', 'controls.snapshot')).toBe(en['controls.snapshot']);
  });

  it('substitutes named placeholders', () => {
    expect(translate('en', 'cameras.count', { count: 3 })).toBe('3 cameras');
    expect(translate('ja', 'cameras.count', { count: 3 })).toBe('カメラ 3');
  });

  it('leaves unknown placeholders untouched', () => {
    expect(translate('en', 'cameras.count', { other: 1 })).toContain('{count}');
  });

  it('falls back to Japanese for an unknown language', () => {
    expect(translate('fr' as never, 'tabs.all')).toBe(ja['tabs.all']);
  });

  it('falls back to the key itself when it is missing everywhere', () => {
    expect(translate('en', 'nope.missing' as never)).toBe('nope.missing');
  });
});

describe('detectLang', () => {
  it('prefers a stored choice', () => {
    expect(detectLang(['en-US'], 'ja')).toBe('ja');
  });

  it('ignores an invalid stored value', () => {
    expect(detectLang(['en-US'], 'klingon')).toBe('en');
  });

  it('reads the browser language', () => {
    expect(detectLang(['en-GB', 'ja'])).toBe('en');
    expect(detectLang(['ja-JP'])).toBe('ja');
  });

  it('falls back to Japanese', () => {
    expect(detectLang(['fr-FR', 'de'])).toBe('ja');
    expect(detectLang([])).toBe('ja');
  });
});

describe('isLang', () => {
  it('accepts only supported languages', () => {
    expect(isLang('ja')).toBe(true);
    expect(isLang('en')).toBe(true);
    expect(isLang('de')).toBe(false);
    expect(isLang(null)).toBe(false);
  });
});
