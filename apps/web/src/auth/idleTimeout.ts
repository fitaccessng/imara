export const SESSION_IDLE_TIMEOUT_MS = 8 * 60 * 60_000;

export interface TimeoutScheduler {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(timeout: ReturnType<typeof setTimeout>): void;
}

export interface IdleTimeout {
  reset(): void;
  check(): boolean;
  cancel(): void;
}

const browserScheduler: TimeoutScheduler = {
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (timeout) => globalThis.clearTimeout(timeout),
};

export function createIdleTimeout(
  onIdle: () => number | undefined,
  timeoutMs: number = SESSION_IDLE_TIMEOUT_MS,
  scheduler: TimeoutScheduler = browserScheduler,
  now: () => number = Date.now,
): IdleTimeout {
  let lastActivityAt = now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let expired = false;
  let cancelled = false;

  const clearScheduled = () => {
    if (timer !== null) scheduler.clearTimeout(timer);
    timer = null;
  };

  const schedule = () => {
    clearScheduled();
    if (cancelled || expired) return;
    const remaining = Math.max(0, timeoutMs - (now() - lastActivityAt));
    timer = scheduler.setTimeout(() => {
      timer = null;
      check();
    }, remaining);
  };

  const check = () => {
    if (cancelled || expired) return expired;
    const currentTime = now();
    if (currentTime - lastActivityAt < timeoutMs) {
      schedule();
      return false;
    }

    const sharedActivityAt = onIdle();
    if (
      sharedActivityAt !== undefined
      && sharedActivityAt > lastActivityAt
      && currentTime - sharedActivityAt < timeoutMs
    ) {
      lastActivityAt = sharedActivityAt;
      schedule();
      return false;
    }

    expired = true;
    clearScheduled();
    return true;
  };

  schedule();

  return {
    reset() {
      if (check()) return;
      lastActivityAt = now();
      schedule();
    },
    check,
    cancel() {
      cancelled = true;
      clearScheduled();
    },
  };
}
