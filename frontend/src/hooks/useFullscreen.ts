/** Fullscreen toggle with the vendor-prefix and permission failures absorbed. */

import { useCallback, useEffect, useState, type RefObject } from 'react';

export interface FullscreenApi {
  isFullscreen: boolean;
  toggle: () => Promise<void>;
  supported: boolean;
}

export function useFullscreen(ref: RefObject<HTMLElement>): FullscreenApi {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const supported = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);

  useEffect(() => {
    const listener = () => setIsFullscreen(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', listener);
    return () => document.removeEventListener('fullscreenchange', listener);
  }, []);

  const toggle = useCallback(async () => {
    const element = ref.current;
    if (!element) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await element.requestFullscreen?.();
      }
    } catch {
      // Some browsers refuse fullscreen outside a user gesture; ignore.
    }
  }, [ref]);

  return { isFullscreen, toggle, supported };
}
