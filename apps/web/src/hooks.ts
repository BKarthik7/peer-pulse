import { useEffect, useRef, useState, type DependencyList } from 'react';
import { describeError } from './tenant-api';

export function useData<T>(
  load: (signal: AbortSignal) => Promise<T>,
  dependencies: DependencyList,
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const previousDependencies = useRef<DependencyList | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const previous = previousDependencies.current;
    if (!previous || previous.length !== dependencies.length ||
      dependencies.some((value, index) => !Object.is(value, previous[index]))) setData(undefined);
    previousDependencies.current = dependencies;
    setLoading(true);
    setError('');
    // StrictMode can tear down an effect before its first request begins.
    void Promise.resolve().then(() => controller.signal.aborted ? undefined : load(controller.signal))
      .then((value) => {
        if (!controller.signal.aborted) setData(value as T);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(describeError(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [...dependencies, revision]);
  return { data, loading, error, reload: () => setRevision((value) => value + 1) };
}

export function useAction() {
  const locked = useRef(false);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return {
    busy,
    error,
    run: async (operation: () => Promise<void>) => {
      if (locked.current) return false;
      locked.current = true;
      setBusy(true);
      setError('');
      try {
        await operation();
        return true;
      } catch (failure) {
        if (mounted.current) setError(describeError(failure));
        return false;
      } finally {
        locked.current = false;
        if (mounted.current) setBusy(false);
      }
    },
  };
}

/** Keep the same creation ID when retrying an unchanged form after network failure. */
export function useCreationId(body: unknown): string {
  const signature = JSON.stringify(body);
  const request = useRef({ signature, id: crypto.randomUUID() });
  if (request.current.signature !== signature)
    request.current = { signature, id: crypto.randomUUID() };
  return request.current.id;
}
