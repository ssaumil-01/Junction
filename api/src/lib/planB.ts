// Fetches what Plan B needs (train lists cached 6 h, station boards 5 min) and picks the trains.
import { PLAN_B_MAX, pickPlanB, type PlanBTrain } from '../core/planB';
import { addDays, istDateOf } from '../core/runDate';
import { cityStations } from '../core/transfer';
import type { IsoUtc, LocalDate, StationBoard, TrainBetween, TrainDataProvider } from '../providers/types';
import type { Clock } from './clock';
import type { CacheKind, Db, TripItem } from './db';

export interface PlanBDeps {
  clock: Clock;
  provider: Pick<TrainDataProvider, 'getTrainsBetween' | 'getStationBoard'>;
  db: Pick<Db, 'getCache' | 'putCache'>;
}

const BETWEEN_TTL_SEC = 6 * 3600;
const BOARD_TTL_SEC = 300;
const BOARD_WAIT_MS = 3500; // delays are a bonus: never hold the list back for them

async function cached<T>(d: PlanBDeps, kind: CacheKind, key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = await d.db.getCache<T>(kind, key, d.clock.now());
  if (hit) return hit.data;
  const data = await load();
  await d.db.putCache(kind, key, data, ttl, d.clock.now());
  return data;
}

/** Up to 3 later trains for this trip. Throws the upstream error only when no station of the city could be asked. */
export async function findPlanB(d: PlanBDeps, trip: TripItem): Promise<PlanBTrain[]> {
  const s = trip.status!;
  const now = d.clock.now().toISOString();
  const ch = trip.change as { arriveStn: string; departStn: string };
  const l2 = trip.legs[1];
  // Upstream matches exact station codes only, so ask about every station of the city (SPIKE_RESULTS).
  // shortcut: the final station is matched exactly too, so a train to another station of that city is not listed; query its group as well if people ask
  const stations = [...new Set([ch.departStn, ch.arriveStn, ...cityStations(ch.arriveStn)])];
  const from: IsoUtc = s.eta1 > now ? s.eta1 : now;
  const list = async (date: LocalDate) => {
    const r = await Promise.allSettled(
      stations.map((stn) => {
        const key = `${stn}#${String(l2.toStn)}#${date}`;
        return cached<TrainBetween[]>(d, 'BETWEEN', key, BETWEEN_TTL_SEC, () => d.provider.getTrainsBetween(stn, String(l2.toStn), date));
      }),
    );
    if (r.every((x) => x.status === 'rejected')) throw (r[0] as PromiseRejectedResult).reason;
    return r.flatMap((x, i) => (x.status === 'fulfilled' ? [{ fromStn: stations[i]!, trains: x.value }] : []));
  };
  const pick = (found: Awaited<ReturnType<typeof list>>, boards: Record<string, StationBoard | undefined> = {}) =>
    pickPlanB({ now, arriveStn: ch.arriveStn, eta1: s.eta1, extraBufferMin: trip.extraBufferMin, train2: l2, found, boards });

  const day = istDateOf(from);
  let found = await list(day);
  if (pick(found).length < PLAN_B_MAX) {
    const next = await list(addDays(day, 1)).catch(() => []);
    found = [...found, ...next];
  }
  const boards: Record<string, StationBoard | undefined> = {};
  await Promise.all(
    [...new Set(pick(found).map((t) => t.fromStn))].map(async (stn) => {
      const load = cached<StationBoard>(d, 'BOARD', stn, BOARD_TTL_SEC, () => d.provider.getStationBoard(stn)).catch(() => undefined);
      boards[stn] = await Promise.race([load, new Promise<undefined>((r) => setTimeout(() => r(undefined), BOARD_WAIT_MS).unref())]);
    }),
  );
  return pick(found, boards);
}
