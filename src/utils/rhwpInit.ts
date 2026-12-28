export function createRhwpInitializer(initFn: () => Promise<unknown>): () => Promise<void> {
  let pending: Promise<void> | null = null;
  return () => {
    if (!pending) {
      pending = Promise.resolve()
        .then(initFn)
        .then(
          () => undefined,
          (error) => {
            pending = null;
            throw error;
          },
        );
    }
    return pending;
  };
}
