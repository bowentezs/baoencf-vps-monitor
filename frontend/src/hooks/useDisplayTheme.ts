import { useSyncExternalStore } from 'react';
import { DisplayTheme, defaultDisplayTheme, normalizeDisplayTheme } from '../utils/displayTheme';

const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

function readCurrentDisplayTheme(): DisplayTheme {
  if (typeof document === 'undefined') return defaultDisplayTheme;
  return normalizeDisplayTheme(document.documentElement.getAttribute('data-monitor-theme'));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!observer && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    observer = new MutationObserver(() => {
      for (const cb of listeners) cb();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-monitor-theme'],
    });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && observer) {
      observer.disconnect();
      observer = null;
    }
  };
}

export function useDisplayTheme(): DisplayTheme {
  return useSyncExternalStore(subscribe, readCurrentDisplayTheme, () => defaultDisplayTheme);
}
