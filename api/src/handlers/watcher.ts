// Scheduled every 5 minutes (EventBridge Scheduler). TRD §9: poll per train run, then re-evaluate every linked trip.
import { applyHysteresis } from '../core/hysteresis';
import { nextPoll, staleLimitMin } from '../core/polling';
import { reminderDue } from '../core/decideBy';
import { evaluateRisk, leg1Arrived, trendPerHour } from '../core/risk';
import { addMinutes, minutesBetween } from '../core/runDate';
import { decideFor, type TripChoices } from '../core/trip';
import { liveDeps } from '../lib/context';
import type { Clock } from '../lib/clock';
import { findPlanB } from '../lib/planB';
import { forTrip } from '../lib/replay';
import { trainPk, type Db, type TripItem, type WatchItem, type WatchLast } from '../lib/db';
import { emailTrip, MAX_ALERTS_PER_TRIP, noticeFor, reminderNotice, sendToTrip, type EmailSender, type PushSender } from '../lib/notify';
import { UpstreamError, type IsoUtc, type LiveStatus, type RiskResult, type RiskState, type TrainDataProvider } from '../providers/types';

export interface WatcherDeps {
  clock: Clock;
  db: Pick<Db, 'dueWatches' | 'updateWatch' | 'getWatch' | 'linkedTripIds' | 'getTrip' | 'updateTrip' | 'putObs' | 'recentObs' | 'claimNotification' | 'claimReminder' | 'listPush' | 'deletePush' | 'getEmail' | 'getCache' | 'putCache' | 'replayFrames'>;
  provider: TrainDataProvider;
  push: PushSender;
  email: EmailSender;
  quotaUsedFrac: () => number;
}

/** What an on-demand refresh needs (the API passes its own deps). */
export type RefreshDeps = Pick<WatcherDeps, 'clock' | 'provider' | 'push' | 'email'> & {
  db: Pick<Db, 'updateWatch' | 'getWatch' | 'getTrip' | 'updateTrip' | 'putObs' | 'recentObs' | 'claimNotification' | 'claimReminder' | 'listPush' | 'deletePush' | 'getEmail' | 'getCache' | 'putCache' | 'replayFrames'>;
};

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

const pollLeg2From = (trip: TripItem) => addMinutes(trip.legs[1].schedDepChange as IsoUtc, -LEG2_LEAD_MIN);
const hasArrived = (trip: TripItem, l: WatchLast | undefined) =>
  !!leg1Arrived(toLive(l), (trip.legs[0].stops as string[] | undefined) ?? [], String(trip.change.arriveStn));

/** Nothing left to watch. If only train 1 is cancelled, stay until the next refund deadline on train 2 has had its reminder. */
function over(trip: TripItem, now: IsoUtc): boolean {
  const { state, reason } = trip.status!;
  if (state !== 'CANCELLED' || reason !== 'CANCELLED_1') return FINAL.includes(state);
  const { deadline } = decideFor(trip, now);
  return !deadline || deadline === trip.remindedDeadline;
}

/** Earliest next poll over the trips still in play; null when none needs this train any more. */
function plan(roles: Role[], last: WatchLast | undefined, now: IsoUtc, quotaUsedFrac: number) {
  let best: { nextPollAt: IsoUtc; intervalMin: number; pollFrom: IsoUtc | undefined } | null = null;
  for (const { trip, leg } of roles) {
    if (over(trip, now)) continue;
    if (leg === 0 && hasArrived(trip, last)) continue; // nothing left to learn from train 1
    const pollFrom = leg === 1 ? pollLeg2From(trip) : undefined;
    const p = nextPoll({ now, connectionAt: trip.status!.etd2, ...(pollFrom ? { pollFrom } : {}), quotaUsedFrac });
    if (p && (!best || p.nextPollAt < best.nextPollAt)) best = { ...p, pollFrom };
  }
  return best;
}

const toLive = (l: WatchLast | undefined): LiveStatus | undefined => (l?.state && l.observedAt ? (l as LiveStatus) : undefined);

type Reading = { live?: LiveStatus; intervalMin: number; trend: number };

/** The trip's risk from the last stored reading of each train, or from `fresh` for the train that was just checked. */
async function assess(d: { clock: Clock; db: Pick<Db, 'getWatch' | 'recentObs'> }, trip: TripItem, now: IsoUtc, fresh?: { leg: 0 | 1 } & Reading): Promise<RiskResult> {
  const read = async (leg: 0 | 1): Promise<Reading> => {
    if (fresh?.leg === leg) return fresh;
    const l = trip.legs[leg];
    const w = await d.db.getWatch(trainPk(l.trainNo, l.runDate, trip.replay?.set));
    const live = toLive(w?.last);
    // Train 1's trend counts whichever train was just checked, or the spare time would jump between checks.
    const trend = leg === 0 && w ? trendPerHour(await d.db.recentObs(w.PK, d.clock.now()), now) : 0;
    return { ...(live ? { live } : {}), intervalMin: w?.last?.intervalMin ?? 0, trend };
  };
  const [r1, r2] = await Promise.all([read(0), read(1)]);
  const [l1, l2] = trip.legs;
  const ch = trip.change as { arriveStn: string; departStn: string };
  return evaluateRisk({
    now, boardStn: String(l1.boardStn), arriveStn: ch.arriveStn, departStn: ch.departStn, toStn: String(l2.toStn),
    a1s: l1.schedArrChange as IsoUtc, d2s: l2.schedDepChange as IsoUtc,
    requiredTransferMin: trip.status!.requiredTransferMin,
    // Stop codes in route order, stored at create time (for passed/arrived detection).
    leg1Stops: (l1.stops as string[] | undefined) ?? [], leg2Stops: (l2.stops as string[] | undefined) ?? [],
    ...(r1.live ? { live1: r1.live } : {}), ...(r2.live ? { live2: r2.live } : {}),
    trend1PerHour: r1.trend,
    // Each leg is polled at its own pace; only call data stale if it is older than the slower plan allows.
    staleAfterMin: staleLimitMin(Math.max(r1.intervalMin, r2.intervalMin)),
  });
}

/** The owner changed their answers: save them and recompute from the last readings. No upstream call, no alert (they are looking at it). */
export async function changeTrip(d: RefreshDeps, id: string, changes: Partial<TripChoices>): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const trip = await d.db.getTrip(id, d.clock.now());
    if (!trip?.status) return false;
    const fields: Partial<TripItem> = { ...changes };
    if (changes.extraBufferMin !== undefined && !FINAL.includes(trip.status.state)) {
      const requiredTransferMin = Number(trip.change.baseTransferMin) + changes.extraBufferMin;
      const risk = await assess(d, { ...trip, status: { ...trip.status, requiredTransferMin } }, d.clock.now().toISOString());
      // computedAt stays: the trains were not asked again.
      Object.assign(fields, { status: { ...risk, computedAt: trip.status.computedAt, ...(trip.status.unchecked ? { unchecked: true } : {}) }, candidateState: risk.state, candidateCount: 0 });
    }
    if (await d.db.updateTrip(id, trip.version, fields)) return true;
  }
  return false;
}

async function evaluate(d: RefreshDeps, r: Role, mine: LiveStatus, myInterval: number, myTrend: number, now: IsoUtc): Promise<RiskState | null> {
  const { leg } = r;
  let trip: TripItem | undefined = r.trip;
  // Both trains of a trip are often polled in the same second. The loser of that race must try again:
  // dropping its result could lose the last one, e.g. "train 2 has left".
  for (let attempt = 0; attempt < 3 && trip?.status; attempt++) {
    const s = trip.status;
    const risk = await assess(d, trip, now, { leg, live: mine, intervalMin: myInterval, trend: myTrend });
    const h = applyHysteresis({ state: s.state, candidateState: trip.candidateState ?? null, candidateCount: trip.candidateCount ?? 0 }, risk);
    const status = { ...risk, state: h.state, computedAt: now };
    if (await d.db.updateTrip(trip.tripId, trip.version, { status, candidateState: h.candidateState ?? h.state, candidateCount: h.candidateCount })) {
      const next = { ...trip, version: trip.version + 1, status };
      if (h.state !== s.state) await alert(d, next);
      else await remind(d, next);
      return h.state;
    }
    trip = await d.db.getTrip(trip.tripId, d.clock.now());
  }
  return null;
}

/** Alert the trip's phones and email about its new state, once (AP8 claim), at most MAX_ALERTS_PER_TRIP times. */
async function alert(d: RefreshDeps, trip: TripItem): Promise<void> {
  const { state, reason } = trip.status!;
  try {
    if (!noticeFor(trip, state, trip.lastNotifiedState) || !(await d.db.claimNotification(trip.tripId, state, trip.version, MAX_ALERTS_PER_TRIP))) return;
    const wantsNext = state === 'LIKELY_MISS' || state === 'MISSED' || reason === 'CANCELLED_2' || reason === 'DIVERTED_2';
    const next = wantsNext ? (await findPlanB(d, trip).catch(() => []))[0] : undefined; // no list: the alert still goes out
    const n = noticeFor(trip, state, trip.lastNotifiedState, next)!;
    await Promise.all([sendToTrip(d, trip, n), emailTrip(d, trip, n)]);
  } catch (e) {
    // The new state is already saved; a failed alert must not make the watch poll again.
    console.error('alert failed', trip.tripId, (e as Error)?.name);
  }
}

/** One nudge in the last hour before a refund deadline (TRD §8). */
async function remind(d: RefreshDeps, trip: TripItem): Promise<void> {
  const { state, computedAt } = trip.status!;
  const { deadline } = decideFor(trip, computedAt);
  try {
    if (!deadline || !reminderDue(computedAt, deadline, state, trip.remindedDeadline === deadline) || !(await d.db.claimReminder(trip.tripId, deadline))) return;
    const n = reminderNotice(trip);
    await Promise.all([sendToTrip(d, trip, n), emailTrip(d, trip, n)]);
  } catch (e) {
    console.error('reminder failed', trip.tripId, (e as Error)?.name);
  }
}

/** Asks upstream about one train run and stores the observation. */
async function observe(d: RefreshDeps, w: WatchItem, now: IsoUtc): Promise<{ live: LiveStatus; trend: number }> {
  const live: LiveStatus = { ...(await d.provider.getLive(w.trainNo, w.runDate)) };
  delete live.raw; // raw upstream JSON never goes to the DB
  await d.db.putObs(w.PK, live);
  return { live, trend: trendPerHour(await d.db.recentObs(w.PK, d.clock.now()), now) };
}

/** On demand, when someone opens a trip: ask about the trains that still matter and re-evaluate this trip now. Upstream errors are thrown. */
export async function refreshTrip(d: RefreshDeps, trip: TripItem): Promise<void> {
  const now = d.clock.now().toISOString();
  const watches = await Promise.all(trip.legs.map((l) => d.db.getWatch(trainPk(l.trainNo, l.runDate, trip.replay?.set))));
  const legs: (0 | 1)[] = hasArrived(trip, watches[0]?.last) ? [1] : now >= pollLeg2From(trip) ? [0, 1] : [0];
  const read = await Promise.all(legs.map(async (leg) => {
    const w = watches[leg];
    if (!w) return undefined;
    const intervalMin = w.last?.intervalMin ?? 5;
    const o = await observe(d, w, now);
    await d.db.updateWatch(w.PK, w.version, { nextPollAt: w.nextPollAt, consecutiveErrors: 0, last: { ...o.live, intervalMin } });
    return { leg, intervalMin, ...o };
  }));
  // One evaluation is enough: it reads the other train's fresh reading from its watch.
  const first = read.find((r) => r);
  if (first) await evaluate(d, { trip, leg: first.leg }, first.live, first.intervalMin, first.trend, now);
}

/** One due watch: fetch the run once, store it, re-evaluate linked trips, schedule the next poll. */
export async function processWatch(d: WatcherDeps, w: WatchItem): Promise<string> {
  if (w.PK.startsWith('TRAINR#')) {
    // A replay set belongs to one trip, which knows how far back its clock runs.
    const [id] = await d.db.linkedTripIds(w.PK);
    d = forTrip(d, (id && (await d.db.getTrip(id, d.clock.now()))?.replay) || null);
  }
  const now = d.clock.now().toISOString();
  const finish = () => d.db.updateWatch(w.PK, w.version, { nextPollAt: now, consecutiveErrors: w.consecutiveErrors ?? 0, finish: true }).then(() => 'finished');
  if ((w.linkedTrips ?? 0) <= 0 || now > w.watchUntil) return finish();

  const trips = (await Promise.all((await d.db.linkedTripIds(w.PK)).map((id) => d.db.getTrip(id, d.clock.now())))).filter((t): t is TripItem => !!t?.status);
  const rs = roles(w, trips);
  const p = plan(rs, w.last, now, d.quotaUsedFrac());
  if (!p) return finish();
  if (p.pollFrom && now < p.pollFrom) {
    // Leg 2 only, and still more than 4 h before it leaves: wait, without spending an upstream call.
    await d.db.updateWatch(w.PK, w.version, { nextPollAt: p.nextPollAt, consecutiveErrors: 0 });
    return 'waiting';
  }

  let seen: Awaited<ReturnType<typeof observe>>;
  try {
    seen = await observe(d, w, now);
  } catch (e) {
    if (!(e instanceof UpstreamError)) throw e;
    // Keep the last observation; trips go stale on their own. Back off harder on 429.
    const errors = (w.consecutiveErrors ?? 0) + 1;
    const wait = e.status === 429 ? 15 : Math.min(30, 5 * errors);
    const at = new Date(Math.ceil((Date.parse(now) + wait * 60_000) / 300_000) * 300_000).toISOString();
    await d.db.updateWatch(w.PK, w.version, { nextPollAt: at, consecutiveErrors: errors });
    return `error ${e.status}`;
  }
  // Stored before evaluating, so the other train's check in the same tick already sees it.
  await d.db.updateWatch(w.PK, w.version, { nextPollAt: p.nextPollAt, consecutiveErrors: 0, last: { ...seen.live, intervalMin: p.intervalMin } });
  const states = await Promise.all(rs.map((r) => evaluate(d, r, seen.live, p.intervalMin, seen.trend, now)));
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
