/** Language registry and the pure translation function. */

import { en } from './en';
import { ja, type TranslationKey } from './ja';

export type Lang = 'ja' | 'en';
export type { TranslationKey };

export const LANGS: { id: Lang; label: string; short: string }[] = [
  { id: 'ja', label: '日本語', short: 'JA' },
  { id: 'en', label: 'English', short: 'EN' },
];

export const DEFAULT_LANG: Lang = 'ja';

export const dictionaries: Record<Lang, Record<TranslationKey, string>> = { ja, en };

export function isLang(value: unknown): value is Lang {
  return value === 'ja' || value === 'en';
}

export type Vars = Record<string, string | number>;

/**
 * Look up `key` and substitute `{name}` placeholders.
 * Falls back to Japanese, then to the key itself, so the UI never renders blank.
 */
export function translate(lang: Lang, key: TranslationKey, vars?: Vars): string {
  const dictionary = dictionaries[lang] ?? dictionaries[DEFAULT_LANG];
  const template = dictionary[key] ?? dictionaries[DEFAULT_LANG][key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

/** Pick the starting language: stored choice, then browser, then Japanese. */
export function detectLang(browserLangs: readonly string[] = [], stored?: unknown): Lang {
  if (isLang(stored)) return stored;
  for (const raw of browserLangs) {
    const base = raw.toLowerCase().split('-')[0];
    if (isLang(base)) return base;
  }
  return DEFAULT_LANG;
}
