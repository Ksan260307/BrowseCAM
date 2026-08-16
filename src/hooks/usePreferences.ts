/** Preferences state, persisted to localStorage on every change. */

import { useCallback, useMemo, useState } from 'react';

import { DEFAULT_PREFERENCES, loadPreferences, writeStorage, type Preferences } from '../lib/storage';

export interface PreferencesApi {
  prefs: Preferences;
  update: (patch: Partial<Preferences>) => void;
  reset: () => void;
}

export function usePreferences(initial?: Partial<Preferences>): PreferencesApi {
  const [prefs, setPrefs] = useState<Preferences>(() => ({ ...loadPreferences(), ...initial }));

  const update = useCallback((patch: Partial<Preferences>) => {
    setPrefs((previous) => {
      const next = { ...previous, ...patch };
      writeStorage(next);
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    setPrefs(() => {
      writeStorage(DEFAULT_PREFERENCES);
      return { ...DEFAULT_PREFERENCES };
    });
  }, []);

  return useMemo(() => ({ prefs, update, reset }), [prefs, update, reset]);
}
