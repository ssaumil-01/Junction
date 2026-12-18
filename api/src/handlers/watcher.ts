// Scheduled every 5 minutes (EventBridge Scheduler). TRD §9: poll per train run, then re-evaluate every linked trip.
import { applyHysteresis } from '../core/hysteresis';
import { nextPoll, staleLimitMin } from '../core/polling';
import { evaluateRisk, trendPerHour } from '../core/risk';
import { addMinutes, minutesBetween } from '../core/runDate';
import { liveDeps } from '../lib/context';
import type { Clock } from '../lib/clock';
import { trainPk, type Db, type TripItem, type WatchItem, type WatchLast } from '../lib/db';
import { emailTrip, MAX_ALERTS_PER_TRIP, noticeFor, sendToTrip, type EmailSender, type PushSender } from '../lib/notify';
import { UpstreamError, type IsoUtc, type LiveStatus, type RiskState, type TrainDataProvider } from '../providers/types';

export interface WatcherDeps {
  clock: Clock;
  db: Pick<Db, 'dueWatches' | 'updateWatch' | 'getWatch' | 'linkedTripIds' | 'getTrip' | 'updateTrip' | 'putObs' | 'recentObs' | 'claimNotification' | 'listPush' | 'deletePush' | 'getEmail'>;
  provider: TrainDataProvider;
  push: PushSender;
  email: EmailSender;
  quotaUsedFrac: () => number;
}

const CONCURRENCY = 4;
const LEG2_LEAD_MIN = 240; // leg 2 is polled from 4 h before it leaves the change station
const FINAL: RiskState[] = ['DONE', 'MISSED', 'CANCELLED']; // nothing left to watch for these trips

type Role = { trip: TripItem; leg: 0 | 1 };

/** Which leg of each linked trip this watch is (a run can be leg 1 of one trip and leg 2 of another). */
function roles(w: WatchItem, trips: TripItem[]): Role[] {
  return trips.flatMap((trip) => {
    const leg = trip.legs.findIndex((l) => l.trainNo === w.trainNo && l.runDate === w.runDate);
    return leg === 0 || leg === 1 ? [{ trip, leg }] : [];
  });
}

/** Earliest next poll over the trips still in play; null when none needs this train any more. */
function plan(roles: Role[], now: IsoUtc, quotaUsedFrac: number) {
  let best: { nextPollAt: IsoUtc; intervalMin: number; pollFrom: IsoUtc | undefined } | null = null;
  for (const { trip, leg } of roles) {
    if (FINAL.includes(trip.status!.state)) continue;
    const pollFrom = leg === 1 ? addMinutes(trip.legs[1].schedDepChange as IsoUtc, -LEG2_LEAD_MIN) : undefined;
    const p = nextPoll({ now, connectionAt: trip.status!.etd2, ...(pollFrom ? { pollFrom } : {}), quotaUsedFrac });
    if (p && (!best || p.nextPollAt < best.nextPollAt)) best = { ...p, pollFrom };
  }
  return best;
}

const toLive = (l: WatchLast | undefined): LiveStatus | undefined => (l?.state && l.observedAt ? (l as LiveStatus) : undefined);

async function evaluate(d: WatcherDeps, r: Role, mine: LiveStatus, myInterval: number, trend: number, now: IsoUtc): Promise<RiskState | null> {
  const { trip, leg } = r;
  const other = trip.legs[leg === 0 ? 1 : 0];
  const otherWatch = await d.db.getWatch(trainPk(other.trainNo, other.runDate, trip.replay?.set));
  const otherLive = toLive(otherWatch?.last);
  const ch = trip.change as { arriveStn: string; departStn: string };
  const s = trip.status!;
  const [live1, live2] = leg === 0 ? [mine, otherLive] : [otherLive, mine];
  const risk = evaluateRisk({
    now, arriveStn: ch.arriveStn, departStn: ch.departStn,
    a1s: trip.legs[0].schedArrChange as IsoUtc, d2s: trip.legs[1].schedDepChange as IsoUtc,
    requiredTransferMin: s.requiredTransferMin,
    // Stop codes in route order, stored at create time (for passed/arrived detection).
    leg1Stops: (trip.legs[0].stops as string[] | undefined) ?? [], leg2Stops: (trip.legs[1].stops as string[] | undefined) ?? [],
    ...(live1 ? { live1 } : {}), ...(live2 ? { live2 } : {}),
    ...(leg === 0 ? { trend1PerHour: trend } : {}),
    // Each leg is polled at its own pace; only call data stale if it is older than the slower plan allows.
    staleAfterMin: staleLimitMin(Math.max(myInterval, otherWatch?.last?.intervalMin ?? 0)),
  });
  const h = applyHysteresis({ state: s.state, candidateState: trip.candidateState ?? null, candidateCount: trip.candidateCount ?? 0 }, risk);
  const ok = await d.db.updateTrip(trip.tripId, trip.version, {
    status: { ...risk, state: h.state, computedAt: now }, candidateState: h.candidateState ?? h.state, candidateCount: h.candidateCount,
  });
  if (!ok) return null; // lost a race with another writer: the next tick re-evaluates
  if (h.state !== s.state) await alert(d, { ...trip, version: trip.version + 1, status: { ...risk, state: h.state, computedAt: now } });
  return h.state;
}

/** Alert the trip's phones and email about its new state, once (AP8 claim), at most MAX_ALERTS_PER_TRIP times. */
async function alert(d: WatcherDeps, trip: TripItem): Promise<void> {
  const state = trip.status!.state;
  const n = noticeFor(trip, state, trip.lastNotifiedState);
  try {
    if (n && (await d.db.claimNotification(trip.tripId, state, trip.version, MAX_ALERTS_PER_TRIP))) await Promise.all([sendToTrip(d, trip, n), emailTrip(d, trip, n)]);
  } catch (e) {
    // The new state is already saved; a failed alert must not make the watch poll again.
    console.error('alert failed', trip.tripId, (e as Error)?.name);
  }
}

/** One due watch: fetch the run once, store it, re-evaluate linked trips, schedule the next poll. */
export async function processWatch(d: WatcherDeps, w: WatchItem): Promise<string> {
  const now = d.clock.now().toISOString();
  const finish = () => d.db.updateWatch(w.PK, w.version, { nextPollAt: now, consecutiveErrors: w.consecutiveErrors ?? 0, finish: true }).then(() => 'finished');
  if ((w.linkedTrips ?? 0) <= 0 || now > w.watchUntil) return finish();

  const trips = (await Promise.all((await d.db.linkedTripIds(w.PK)).map((id) => d.db.getTrip(id, d.clock.now())))).filter((t): t is TripItem => !!t?.status);
  const rs = roles(w, trips);
  const p = plan(rs, now, d.quotaUsedFrac());
  if (!p) return finish();
  if (p.pollFrom && now < p.pollFrom) {
    // Leg 2 only, and still more than 4 h before it leaves: wait, without spending an upstream call.
    await d.db.updateWatch(w.PK, w.version, { nextPollAt: p.nextPollAt, consecutiveErrors: 0 });
    return 'waiting';
  }

  let live: LiveStatus;
  try {
    live = await d.provider.getLive(w.trainNo, w.runDate);
  } catch (e) {
    if (!(e instanceof UpstreamError)) throw e;
    // Keep the last observation; trips go stale on their own. Back off harder on 429.
    const errors = (w.consecutiveErrors ?? 0) + 1;
    const wait = e.status === 429 ? 15 : Math.min(30, 5 * errors);
    const at = new Date(Math.ceil((Date.parse(now) + wait * 60_000) / 300_000) * 300_000).toISOString();
    await d.db.updateWatch(w.PK, w.version, { nextPollAt: at, consecutiveErrors: errors });
    return `error ${e.status}`;
  }
  const stored: LiveStatus = { ...live };
  delete stored.raw; // raw upstream JSON never goes to the DB
  await d.db.putObs(w.PK, stored);
  const trend = trendPerHour(await d.db.recentObs(w.PK, d.clock.now()), now);
  const states = await Promise.all(rs.map((r) => evaluate(d, r, stored, p.intervalMin, trend, now)));
  await d.db.updateWatch(w.PK, w.version, { nextPollAt: p.nextPollAt, consecutiveErrors: 0, last: { ...stored, intervalMin: p.intervalMin } });
  return states.join(',');
}

export async function runWatcher(d: WatcherDeps): Promise<{ checked: number; errors: number }> {
  const due = await d.db.dueWatches(d.clock.now(), 50);
  let errors = 0;
  const queue = [...due];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let w = queue.shift(); w; w = queue.shift()) {
        try {
          await processWatch(d, w);
        } catch (e) {
          errors++;
          // Train number and run only: never PNRs, emails or tokens.
          console.error('watch failed', w.trainNo, w.runDate, (e as Error)?.name, (e as Error)?.message?.slice(0, 120));
        }
      }
    }),
  );
  console.log(JSON.stringify({ msg: 'watcher tick', checked: due.length, errors, lagMin: due[0] ? Math.round(minutesBetween(due[0].nextPollAt, d.clock.now().toISOString())) : 0 }));
  return { checked: due.length, errors };
}

export const handler = (): Promise<{ checked: number; errors: number }> => runWatcher(liveDeps());
