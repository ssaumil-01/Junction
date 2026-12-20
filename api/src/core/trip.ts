// Trip item from a checked connection option (BACKEND_SCHEMA §1.2) and the public TripView (§3.7).
import type { TripItem, WatchSeed } from '../lib/db';
import type { IsoUtc, LocalDate, TrainSchedule } from '../providers/types';
import { decideBy, strictRefund } from './decideBy';
import type { ConnectionOption, PreviewRequest } from './preview';
import { evaluateRisk } from './risk';
import { addMinutes, findStop, stopTimes } from './runDate';

export interface TripChoices {
  extraBufferMin: 0 | 15 | 30;
  linkedPnr: 'YES' | 'NO' | 'UNSURE';
  ticketStatus2: 'CONFIRMED' | 'RAC_WL' | 'UNSURE';
  lang: 'en' | 'hi';
}

const WATCH_AFTER_END_MIN = 12 * 60; // keep watching a run up to 12 h past its scheduled end (fog)
const KEEP_AFTER_TRIP_SEC = 48 * 3600;

/** Scheduled arrival at the train's last stop for a run: the end of what we ever need to watch. */
function runEnd(s: TrainSchedule, runDate: LocalDate): IsoUtc {
  const last = s.stops.at(-1)!;
  return stopTimes(last, runDate).arr ?? stopTimes(last, runDate).dep!;
}

export function buildTrip(a: {
  req: PreviewRequest; option: ConnectionOption; t1: TrainSchedule; t2: TrainSchedule; choices: TripChoices;
  tripId: string; ownerTokenHash: string; now: Date;
}): { trip: TripItem; watches: [WatchSeed, WatchSeed] } {
  const { req, option: o, t1, t2, choices: c, now } = a;
  const nowIso = now.toISOString();
  const schedDepBoard = stopTimes(findStop(t1, req.leg1.boardStn)!, o.leg1RunDate).dep!;
  const schedArrFinal = stopTimes(findStop(t2, req.leg2.alightStn)!, o.leg2RunDate).arr!;
  const requiredTransferMin = o.baseTransferMin + c.extraBufferMin;
  const risk = evaluateRisk({
    now: nowIso, boardStn: req.leg1.boardStn, arriveStn: o.arriveStn, departStn: o.departStn, toStn: req.leg2.alightStn, a1s: o.schedArrChange, d2s: o.schedDepChange,
    requiredTransferMin, leg1Stops: t1.stops.map((s) => s.code), leg2Stops: t2.stops.map((s) => s.code),
  });
  const trip: TripItem = {
    tripId: a.tripId, ownerTokenHash: a.ownerTokenHash, version: 1, lang: c.lang, mode: 'LIVE', replay: null, createdAt: nowIso,
    legs: [
      { trainNo: t1.trainNo, trainName: t1.trainName, runDate: o.leg1RunDate, boardStn: req.leg1.boardStn, toStn: o.arriveStn, schedDepBoard, schedArrChange: o.schedArrChange, stops: t1.stops.map((s) => s.code) },
      { trainNo: t2.trainNo, trainName: t2.trainName, runDate: o.leg2RunDate, fromStn: o.departStn, toStn: req.leg2.alightStn, schedDepChange: o.schedDepChange, schedArrFinal, stops: t2.stops.map((s) => s.code), strictRefund: strictRefund(t2.trainName, t2.stops.at(-1)!.day) },
    ],
    change: { arriveStn: o.arriveStn, departStn: o.departStn, sameStation: o.sameStation, cityGroup: o.cityGroup, baseTransferMin: o.baseTransferMin, mode: o.mode, estimate: o.estimate },
    names: Object.fromEntries([...t1.stops, ...t2.stops]
      .filter((s) => [req.leg1.boardStn, o.arriveStn, o.departStn, req.leg2.alightStn].includes(s.code))
      .map((s) => [s.code, s.name])),
    extraBufferMin: c.extraBufferMin, linkedPnr: c.linkedPnr, ticketStatus2: c.ticketStatus2,
    status: { ...risk, computedAt: nowIso, unchecked: true },
    candidateState: risk.state, candidateCount: 0, notifyCount: 0,
    tripEndsAt: schedArrFinal,
    expiresAt: Math.floor(Date.parse(schedArrFinal) / 1000) + KEEP_AFTER_TRIP_SEC,
  };
  // Poll both trains on the watcher's next tick; it then sets the real interval (TRD §9).
  const watches: [WatchSeed, WatchSeed] = [
    { trainNo: t1.trainNo, runDate: o.leg1RunDate, legIndex: 0, nextPollAt: nowIso, watchUntil: addMinutes(runEnd(t1, o.leg1RunDate), WATCH_AFTER_END_MIN) },
    { trainNo: t2.trainNo, runDate: o.leg2RunDate, legIndex: 1, nextPollAt: nowIso, watchUntil: addMinutes(runEnd(t2, o.leg2RunDate), WATCH_AFTER_END_MIN) },
  ];
  return { trip, watches };
}

// NTES has no per-train link: it loads a train by POST from its own search box (checked 18 Dec 2026),
// so the UI must tell people to type the train number there.
const NTES_URL = 'https://enquiry.indianrail.gov.in/mntes/';

/** Refund deadlines for train 2 as things stand at `now`. */
export function decideFor(trip: TripItem, now: IsoUtc) {
  const l2 = trip.legs[1];
  const s = trip.status!;
  return decideBy({
    now, d2s: l2.schedDepChange as IsoUtc, ticketStatus2: trip.ticketStatus2, linkedPnr: trip.linkedPnr, delay2Min: s.delay2Min, state: s.state,
    train2Cancelled: s.reason === 'CANCELLED_2', train2Diverted: s.reason === 'DIVERTED_2', strictRefund: l2.strictRefund === true,
  });
}

export function tripView(trip: TripItem, opts: { isOwner: boolean; now: Date; alerts?: { push: boolean; email: boolean } }) {
  const [l1, l2] = trip.legs;
  const s = trip.status!;
  const ch = trip.change as Record<string, unknown>;
  const d = decideFor(trip, opts.now.toISOString());
  return {
    tripId: trip.tripId,
    isOwner: opts.isOwner,
    lang: trip.lang,
    legs: [
      { trainNo: l1.trainNo, trainName: l1.trainName, runDate: l1.runDate, fromStn: l1.boardStn, toStn: l1.toStn, schedDep: l1.schedDepBoard, schedArr: l1.schedArrChange, eta: s.eta1, delayMin: s.delay1Min, ntesUrl: NTES_URL },
      { trainNo: l2.trainNo, trainName: l2.trainName, runDate: l2.runDate, fromStn: l2.fromStn, toStn: l2.toStn, schedDep: l2.schedDepChange, etd: s.etd2, delayMin: s.delay2Min, schedArr: l2.schedArrFinal, etaFinal: addMinutes(l2.schedArrFinal as IsoUtc, s.delay2Min), ntesUrl: NTES_URL },
    ],
    change: { arriveStn: ch.arriveStn, departStn: ch.departStn, sameStation: ch.sameStation, requiredTransferMin: s.requiredTransferMin, mode: ch.mode, estimated: true, estimate: ch.estimate },
    status: {
      state: s.state, stale: s.stale, slackMin: s.slackMin, slackLowMin: s.slackLowMin, slackHighMin: s.slackHighMin,
      reason: s.reason, skips: s.skips, computedAt: s.computedAt, dataAsOf: s.dataAsOf, unchecked: s.unchecked, source: trip.mode === 'REPLAY' ? 'Replay' : 'RailRadar',
    },
    decideBy: { show: d.show, deadline: d.deadline, deductionPct: d.deductionPct, ruleId: d.ruleId, lines: d.lines, disclaimer: d.disclaimer },
    names: trip.names ?? {},
    planBPreview: [], // filled by Plan B (3.5) on GET /plan-b
    ...(opts.isOwner
      ? { owner: { extraBufferMin: trip.extraBufferMin, linkedPnr: trip.linkedPnr, ticketStatus2: trip.ticketStatus2, alerts: opts.alerts ?? { push: false, email: false } } }
      : {}),
    replay: trip.mode === 'REPLAY' ? { offsetSec: trip.replay?.offsetSec ?? 0 } : false,
  };
}
