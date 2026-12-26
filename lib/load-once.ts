/** Asks `load` once and hands every caller its answer. After a failure the next call asks again. */
export function loadOnce<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | null = null;
  return () => (loading ??= load().catch((error: unknown) => {
    loading = null;
    throw error;
  }));
}
