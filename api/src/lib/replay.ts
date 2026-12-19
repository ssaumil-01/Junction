// Runs one trip on recorded readings, with its clock shifted back (BACKEND_SCHEMA §1.2). Live trips pass through untouched.
import { ReplayProvider } from '../providers/replay';
import type { TrainDataProvider } from '../providers/types';
import { offsetClock, type Clock } from './clock';
import type { CacheKind, Db, TripItem } from './db';

type Needs = { clock: Clock; provider: TrainDataProvider; db: Pick<Db, 'replayFrames' | 'getWatch' | 'updateWatch' | 'getCache' | 'putCache'> };

export function forTrip<D extends Needs>(d: D, replay: TripItem['replay']): D {
  if (!replay) return d;
  const clock = offsetClock(replay.offsetSec, d.clock);
  const recorded = new ReplayProvider((endpoint, key) => d.db.replayFrames(replay.set, endpoint, key), clock);
  const shift = (iso: string, sign: 1 | -1) => new Date(Date.parse(iso) + sign * replay.offsetSec * 1000).toISOString();
  const real = d.db;
  const db: Needs['db'] = Object.assign(Object.create(real) as Needs['db'], {
    // Poll times are stored in real time, because the watcher looks for due watches by the real clock.
    getWatch: (pk: string) => real.getWatch(pk).then((w) => w && { ...w, nextPollAt: shift(w.nextPollAt, -1) }),
    updateWatch: (pk: string, v: number, f: Parameters<Db['updateWatch']>[2]) => real.updateWatch(pk, v, { ...f, nextPollAt: shift(f.nextPollAt, 1) }),
    // Today's live readings must never mix with a recorded day.
    getCache: (kind: CacheKind, key: string, now: Date) => (kind === 'BOARD' || kind === 'LIVE' ? Promise.resolve(undefined) : real.getCache(kind, key, now)),
    putCache: async () => undefined,
  });
  const provider: TrainDataProvider = {
    getLive: (no, date) => recorded.getLive(no, date),
    getStationBoard: (stn) => recorded.getStationBoard(stn),
    // Timetables are not live data: later trains come from the normal timetable.
    getSchedule: (no) => d.provider.getSchedule(no),
    getTrainsBetween: (from, to, date) => d.provider.getTrainsBetween(from, to, date),
  };
  return { ...d, clock, provider, db };
}
