import { useCallback, useSyncExternalStore } from 'react';

const mobileStores = new Map<number, {
  mq: MediaQueryList;
  listeners: Set<() => void>;
  handler: () => void;
}>();

function getStore(breakpoint: number) {
  let store = mobileStores.get(breakpoint);
  if (store) return store;
  const mq = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);
  const listeners = new Set<() => void>();
  const handler = () => {
    for (const cb of listeners) cb();
  };
  mq.addEventListener('change', handler);
  store = { mq, listeners, handler };
  mobileStores.set(breakpoint, store);
  return store;
}

export function useIsMobile(breakpoint = 768): boolean {
  const subscribe = useCallback((listener: () => void) => {
    if (typeof window === 'undefined') return () => {};
    const store = getStore(breakpoint);
    store.listeners.add(listener);
    return () => {
      store.listeners.delete(listener);
      if (store.listeners.size === 0) {
        store.mq.removeEventListener('change', store.handler);
        mobileStores.delete(breakpoint);
      }
    };
  }, [breakpoint]);

  const getSnapshot = useCallback(() => {
    if (typeof window === 'undefined') return false;
    return getStore(breakpoint).mq.matches;
  }, [breakpoint]);

  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
