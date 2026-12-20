export interface MockClock {
  now: () => number;
  advance: (ms: number) => number;
  set: (timestampMs: number) => number;
  installDateNow: () => void;
  restoreDateNow: () => void;
}

export function createMockClock(initialTimestampMs = 1_760_000_000_000): MockClock {
  let current = initialTimestampMs;
  let originalDateNow: (() => number) | null = null;

  return {
    now(): number {
      return current;
    },
    advance(ms: number): number {
      if (!Number.isFinite(ms) || ms < 0) {
        throw new Error(`MockClock.advance requires a non-negative finite number, received: ${ms}`);
      }
      current += ms;
      return current;
    },
    set(timestampMs: number): number {
      if (!Number.isFinite(timestampMs)) {
        throw new Error(`MockClock.set requires a finite number, received: ${timestampMs}`);
      }
      current = timestampMs;
      return current;
    },
    installDateNow(): void {
      if (originalDateNow) return;
      originalDateNow = Date.now;
      Date.now = () => current;
    },
    restoreDateNow(): void {
      if (!originalDateNow) return;
      Date.now = originalDateNow;
      originalDateNow = null;
    },
  };
}
