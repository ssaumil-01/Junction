// Fetches what Plan B needs (train lists cached 6 h, live status 5 min) and picks the trains.
import { PLAN_B_MAX, pickPlanB, type PlanBTrain } from '../core/planB';
import { addDays, istDateOf } from '../core/runDate';
import { cityStations } from '../core/transfer';
import type { IsoUtc, LiveStatus, LocalDate, TrainBetween, TrainDataProvider } from '../providers/types';
import type { Clock } from './clock';
import type { CacheKind, Db, TripItem } from './db';

export interface PlanBDeps {
  clock: Clock;
  provider: Pick<TrainDataProvider, 'getTrainsBetween' | 'getLive'>;
  db: Pick<Db, 'getCache' | 'putCache'>;
}

const BETWEEN_TTL_SEC = 6 * 3600;
const LIVE_TTL_SEC = 300;
const LIVE_WAIT_MS = 3500; // never hold the list back for a slow answer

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
  const live: Record<string, LiveStatus | undefined> = {};
  const pick = (found: Awaited<ReturnType<typeof list>>) =>
    pickPlanB({ now, arriveStn: ch.arriveStn, toStn: String(l2.toStn), eta1: s.eta1, extraBufferMin: trip.extraBufferMin, train2: l2, found, live });

  const day = istDateOf(from);
  let found = await list(day);
  if (pick(found).length < PLAN_B_MAX) {
    const next = await list(addDays(day, 1)).catch(() => []);
    found = [...found, ...next];
  }
  // Ask about each train we are about to suggest. If one drops out, its replacement is asked about too.
  for (let round = 0; round < 2; round++) {
    const ask = pick(found).filter((t) => !(`${t.trainNo}#${t.runDate}` in live));
    await Promise.all(ask.map(async (t) => {
      const key = `${t.trainNo}#${t.runDate}`;
      const load = cached<LiveStatus>(d, 'LIVE', key, LIVE_TTL_SEC, () => d.provider.getLive(t.trainNo, t.runDate)).catch(() => undefined);
      live[key] = await Promise.race([load, new Promise<undefined>((r) => setTimeout(() => r(undefined), LIVE_WAIT_MS).unref())]);
    }));
  }
  return pick(found);
}
