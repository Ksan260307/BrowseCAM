import { App } from './App';
import { usePreferences } from './hooks/usePreferences';
import { I18nProvider } from './i18n/I18nProvider';
import { detectLang } from './i18n/dictionaries';
import { ThemeProvider } from './theme/ThemeProvider';
import { loadPreferences, type Preferences } from './lib/storage';
import type { ServerConfig } from './lib/types';

export interface RootProps {
  /** Injectable in tests; defaults to the real `/api/config` fetch. */
  configLoader?: () => Promise<ServerConfig>;
  initialPrefs?: Partial<Preferences>;
}

/**
 * Wires the providers to the persisted preferences.
 *
 * Kept separate from `main.tsx` so the whole chain -- language, theme and the
 * localStorage write-back -- is exercised by the test suite.
 */
export function Root({ configLoader, initialPrefs }: RootProps) {
  const stored = loadPreferences();
  const preferences = usePreferences({
    lang: detectLang(typeof navigator === 'undefined' ? [] : (navigator.languages ?? []), stored.lang),
    ...initialPrefs,
  });
  const { prefs, update } = preferences;

  return (
    <I18nProvider initialLang={prefs.lang} onChange={(lang) => update({ lang })}>
      <ThemeProvider
        initialTheme={prefs.theme}
        initialMode={prefs.mode}
        onChange={(theme, mode) => update({ theme, mode })}
      >
        <App preferences={preferences} configLoader={configLoader} />
      </ThemeProvider>
    </I18nProvider>
  );
}
