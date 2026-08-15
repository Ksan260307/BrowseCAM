import { describe, expect, it } from 'vitest';

import { en } from '../src/i18n/en';
import { ja } from '../src/i18n/ja';
import { DEFAULT_LANG, LANGS, detectLang, dictionaries, isLang, translate } from '../src/i18n/dictionaries';

describe('dictionaries', () => {
  it('defaults to Japanese', () => {
    expect(DEFAULT_LANG).toBe('ja');
  });

  it('exposes both languages', () => {
    expect(LANGS.map((entry) => entry.id)).toEqual(['ja', 'en']);
    expect(Object.keys(dictionaries)).toEqual(['ja', 'en']);
  });

  it('has identical key sets in every language', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ja).sort());
  });

  it('has no empty strings', () => {
    for (const [lang, dictionary] of Object.entries(dictionaries)) {
      for (const [key, value] of Object.entries(dictionary)) {
        expect(value.trim(), `${lang}.${key} is empty`).not.toBe('');
      }
    }
  });

  it('keeps placeholders consistent across languages', () => {
    const placeholders = (value: string) => (value.match(/\{(\w+)\}/g) ?? []).sort();
    for (const key of Object.keys(ja) as (keyof typeof ja)[]) {
      expect(placeholders(en[key]), `placeholders differ for ${key}`).toEqual(placeholders(ja[key]));
    }
  });
});

describe('translate', () => {
  it('returns the requested language', () => {
    expect(translate('ja', 'controls.snapshot')).toBe(ja['controls.snapshot']);
    expect(translate('en', 'controls.snapshot')).toBe(en['controls.snapshot']);
  });

  it('substitutes named placeholders', () => {
    expect(translate('en', 'status.viewers', { count: 3 })).toBe('3 watching');
    expect(translate('ja', 'status.viewers', { count: 3 })).toBe('視聴 3');
  });

  it('leaves unknown placeholders untouched', () => {
    expect(translate('en', 'status.viewers', { other: 1 })).toContain('{count}');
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
