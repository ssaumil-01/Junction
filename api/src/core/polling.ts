// Next poll time per train run (TRD §9).
import type { IsoUtc } from '../providers/types';
import { minutesBetween } from './runDate';

const TICK_MS = 5 * 60_000;

export interface PollInput {
  now: IsoUtc;
  /** Leg 1 watch: min ETD2 over linked trips. Leg 2 watch: its departure from departStn. */
  connectionAt: IsoUtc;
  /** Don't poll before this (leg 2 watches start 4 h before departure). */
  pollFrom?: IsoUtc;
  /** Share of the monthly upstream quota already used (0..1). */
  quotaUsedFrac?: number;
}

const alignUp = (ms: number) => new Date(Math.ceil(ms / TICK_MS) * TICK_MS).toISOString().replace('.000Z', 'Z');

/** null = connection passed (+30 min): stop and mark the watch finished. */
export function nextPoll(i: PollInput): { nextPollAt: IsoUtc; intervalMin: number } | null {
  const toConn = minutesBetween(i.now, i.connectionAt);
  if (toConn < -30) return null;
  // Band edges (12 h, 4 h, 1 h) are claimed by two TRD rows; take the more frequent one.
  let interval = toConn > 720 ? 60 : toConn > 240 ? 30 : toConn > 60 ? 10 : 5;
  const quota = i.quotaUsedFrac ?? 0;
  const lastHourOnly = quota > 0.95;
  if (quota > 0.8 && !(lastHourOnly && toConn <= 60)) interval *= 2;
  let at = Date.parse(i.now) + interval * 60_000;
  if (lastHourOnly && toConn > 60) at = Math.max(at, Date.parse(i.connectionAt) - 60 * 60_000);
  if (i.pollFrom) at = Math.max(at, Date.parse(i.pollFrom));
  return { nextPollAt: alignUp(at), intervalMin: interval };
}

/** Stale threshold for the risk engine: 25 min, or longer when we poll slowly on purpose. */
export function staleLimitMin(intervalMin: number): number {
  return Math.max(25, intervalMin + 10);
}
