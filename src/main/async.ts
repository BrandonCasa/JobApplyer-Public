/** Bound external work and detach cancellation listeners on every exit path. */
export function bounded<T>(
  operation: () => Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  cancel: () => void = () => {},
): Promise<T> {
  signal?.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error !== undefined) reject(error);
      else resolve(value as T);
    };
    const abort = () => {
      try {
        cancel();
      } finally {
        finish(signal?.reason ?? new Error('Operation cancelled'));
      }
    };
    const timer = setTimeout(() => {
      try {
        cancel();
      } finally {
        finish(new Error(`Browser operation exceeded ${timeoutMs / 1000} seconds`));
      }
    }, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve()
      .then(() => {
        signal?.throwIfAborted();
        return operation();
      })
      .then(
        (value) => finish(undefined, value),
        (error: unknown) => finish(error),
      );
  });
}
