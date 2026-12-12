import { useState, useEffect, useRef, useCallback } from "react";
const cache = new Map();
export function clearCache(prefix) {
  for (const key of cache.keys())
    if (!prefix || key.startsWith(prefix)) cache.delete(key);
}
export function useApi(
  cacheKey,
  fetcher,
  { ttlMs = 30000, skip = false, onSuccess, onError } = {},
) {
  const [state, setState] = useState({
    key: null,
    data: null,
    loading: true,
    error: null,
  });
  const callbacks = useRef({ fetcher, onSuccess, onError }),
    generation = useRef(0),
    mounted = useRef(false);
  useEffect(() => {
    callbacks.current = { fetcher, onSuccess, onError };
  });
  const execute = useCallback(
    async (force = false) => {
      const ticket = ++generation.current;
      if (!cacheKey || skip) {
        setState({ key: cacheKey, data: null, loading: false, error: null });
        return;
      }
      const existing = cache.get(cacheKey);
      const current = () => mounted.current && ticket === generation.current;
      if (
        !force &&
        existing?.data !== undefined &&
        Date.now() - existing.timestamp < ttlMs
      ) {
        if (current())
          setState({
            key: cacheKey,
            data: existing.data,
            loading: false,
            error: null,
          });
        return existing.data;
      }
      if (current())
        setState({
          key: cacheKey,
          data: existing?.data ?? null,
          loading: true,
          error: null,
        });
      const promise =
        existing?.promise ||
        Promise.resolve().then(() => callbacks.current.fetcher());
      const entry = {
        data: existing?.data,
        timestamp: existing?.timestamp || 0,
        promise,
      };
      if (!existing?.promise) cache.set(cacheKey, entry);
      const owner = existing?.promise ? existing : entry;
      try {
        const data = await promise;
        if (cache.get(cacheKey) === owner)
          cache.set(cacheKey, { data, timestamp: Date.now() });
        if (current()) {
          setState({ key: cacheKey, data, loading: false, error: null });
          callbacks.current.onSuccess?.(data);
        }
        return data;
      } catch (error) {
        if (cache.get(cacheKey) === owner) cache.delete(cacheKey);
        if (current()) {
          setState({
            key: cacheKey,
            data: existing?.data ?? null,
            loading: false,
            error,
          });
          callbacks.current.onError?.(error);
        }
      }
    },
    [cacheKey, skip, ttlMs],
  );
  useEffect(() => {
    mounted.current = true;
    const pending = setTimeout(() => void execute(), 0);
    return () => {
      clearTimeout(pending);
      mounted.current = false;
    };
  }, [execute]);
  const refresh = useCallback(() => execute(true), [execute]);
  const visible =
    state.key === cacheKey
      ? state
      : {
          data: cache.get(cacheKey)?.data ?? null,
          loading: !skip,
          error: null,
        };
  return { ...visible, refresh };
}
