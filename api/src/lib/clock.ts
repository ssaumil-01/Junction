export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export function fixedClock(iso: string): Clock {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new Error(`fixedClock: bad time ${iso}`);
  return { now: () => new Date(t) };
}

/** Replay clock: the base clock shifted back by offsetSec (BACKEND_SCHEMA §1.2). */
export function offsetClock(offsetSec: number, base: Clock = systemClock): Clock {
  return { now: () => new Date(base.now().getTime() - offsetSec * 1000) };
}
