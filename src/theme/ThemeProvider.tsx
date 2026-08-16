import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  DEFAULT_THEME,
  applyTheme,
  resolveScheme,
  type Scheme,
  type ThemeId,
  type ThemeMode,
} from './palettes';

interface ThemeValue {
  theme: ThemeId;
  mode: ThemeMode;
  scheme: Scheme;
  setTheme: (theme: ThemeId) => void;
  setMode: (mode: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeValue | null>(null);

const DARK_QUERY = '(prefers-color-scheme: dark)';

function prefersDarkNow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(DARK_QUERY).matches;
}

interface Props {
  children: ReactNode;
  initialTheme?: ThemeId;
  initialMode?: ThemeMode;
  onChange?: (theme: ThemeId, mode: ThemeMode) => void;
}

export function ThemeProvider({ children, initialTheme = DEFAULT_THEME, initialMode = 'system', onChange }: Props) {
  const [theme, setThemeState] = useState<ThemeId>(initialTheme);
  const [mode, setModeState] = useState<ThemeMode>(initialMode);
  const [prefersDark, setPrefersDark] = useState<boolean>(prefersDarkNow);

  // Track the OS setting so `mode: 'system'` reacts live.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(DARK_QUERY);
    const listener = (event: MediaQueryListEvent) => setPrefersDark(event.matches);
    query.addEventListener?.('change', listener);
    return () => query.removeEventListener?.('change', listener);
  }, []);

  const scheme = resolveScheme(mode, prefersDark);

  useEffect(() => {
    applyTheme(document.documentElement, theme, scheme);
  }, [theme, scheme]);

  const setTheme = useCallback(
    (next: ThemeId) => {
      setThemeState(next);
      onChange?.(next, mode);
    },
    [mode, onChange],
  );

  const setMode = useCallback(
    (next: ThemeMode) => {
      setModeState(next);
      onChange?.(theme, next);
    },
    [theme, onChange],
  );

  const value = useMemo<ThemeValue>(
    () => ({ theme, mode, scheme, setTheme, setMode }),
    [theme, mode, scheme, setTheme, setMode],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('useTheme must be used inside <ThemeProvider>');
  return value;
}
