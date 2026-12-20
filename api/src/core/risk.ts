// Risk engine (TRD §7.1–7.3). Pure: all inputs are normalized types + numbers.
import type { IsoUtc, LiveStatus, RiskReason, RiskResult, RiskState } from '../providers/types';
import { addMinutes, minutesBetween } from './runDate';

export interface RiskInput {
  now: IsoUtc;
  /** Where the traveller gets on train 1. */
  boardStn: string;
  arriveStn: string;
  departStn: string;
  /** Where the traveller leaves train 2. */
  toStn: string;
  /** Leg 1 scheduled arrival at arriveStn. */
  a1s: IsoUtc;
  /** Leg 2 scheduled departure from departStn. */
  d2s: IsoUtc;
  /** T = base transfer + extraBufferMin. */
  requiredTransferMin: number;
  /** Stop codes in route order, for departed/arrived detection. */
  leg1Stops: string[];
  leg2Stops: string[];
  live1?: LiveStatus;
  live2?: LiveStatus;
  /** Leg 2 expected delay at departStn from the station board, if polled. */
  board2DelayMin?: number;
  trend1PerHour?: number;
  /** Data older than this is stale (default 25; the watcher raises it for slow poll intervals). */
  staleAfterMin?: number;
}

const started = (l?: LiveStatus) => l?.state === 'RUNNING' || l?.state === 'ARRIVED' || l?.state === 'DIVERTED';
/** Which of these stations a diverted or cut-short train misses: all of them when it doesn't say. */
const skips = (l: LiveStatus | undefined, ...stns: string[]): string[] =>
  l?.divertedSkips ? stns.filter((s) => l.divertedSkips!.includes(s)) : l?.state === 'DIVERTED' ? stns : [];
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Delay growth per hour from observations in the last 120 min, else 0. Readings less than 30 min apart say nothing about a trend. */
export function trendPerHour(obs: { observedAt: IsoUtc; delayMin: number }[], now: IsoUtc): number {
  const recent = obs
    .filter((o) => minutesBetween(o.observedAt, now) <= 120)
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  if (recent.length < 2) return 0;
  const first = recent[0]!;
  const last = recent[recent.length - 1]!;
  const hours = minutesBetween(first.observedAt, last.observedAt) / 60;
  return hours >= 0.5 ? (last.delayMin - first.delayMin) / hours : 0;
}

function leg2Departed(i: RiskInput, etd2: IsoUtc): { at: IsoUtc; rule: string } | null {
  const l = i.live2;
  if (!l) return null;
  const actual = l.departedStations?.[i.departStn];
  if (actual) return { at: actual, rule: 'L2_DEPARTED_STATIONS' };
  if (l.state === 'ARRIVED') return { at: etd2, rule: 'L2_ARRIVED' };
  if (started(l) && l.lastStn && i.leg2Stops.indexOf(l.lastStn) > i.leg2Stops.indexOf(i.departStn)) {
    return { at: etd2, rule: 'L2_LAST_STN' };
  }
  if (l.state === 'RUNNING' && minutesBetween(etd2, i.now) > 15) return { at: etd2, rule: 'L2_TIME' };
  return null;
}

/** The rule that says train 1 has reached the change station, or null. From then on its data is final. */
export function leg1Arrived(l: LiveStatus | undefined, stops: string[], arriveStn: string): string | null {
  if (!l) return null;
  if (l.departedStations?.[arriveStn]) return 'L1_DEPARTED_STATIONS';
  if (l.state === 'ARRIVED') return 'L1_ARRIVED';
  const at = l.lastStn ? stops.indexOf(l.lastStn) : -1;
  if (at >= 0 && at >= stops.indexOf(arriveStn)) return 'L1_LAST_STN';
  return null;
}

export function evaluateRisk(i: RiskInput): RiskResult {
  const { live1: l1, live2: l2 } = i;
  const T = i.requiredTransferMin;

  const eta1Live = l1?.stationEtas?.[i.arriveStn];
  const d1 = started(l1) ? (eta1Live ? minutesBetween(i.a1s, eta1Live) : l1!.delayMin) : 0;
  const rescheduled = !started(l2) && (l2?.rescheduledMin ?? 0) > 0;
  const d2 = started(l2) ? l2!.delayMin : (i.board2DelayMin ?? (rescheduled ? l2!.rescheduledMin! : 0));

  const arrivedRule = leg1Arrived(l1, i.leg1Stops, i.arriveStn);
  const h1 = arrivedRule ? 0 : Math.max(0, minutesBetween(i.now, addMinutes(i.a1s, d1)) / 60);
  // Two hours of growth is evidence for the next two hours, not for a whole night on the rails.
  const proj1 = d1 + (arrivedRule ? 0 : clamp((i.trend1PerHour ?? 0) * Math.min(h1, 2) * 0.5, 0, 90));
  const eta1 = addMinutes(i.a1s, proj1);
  const etd2 = addMinutes(i.d2s, d2);
  const slack = minutesBetween(eta1, etd2) - T;
  const band = Math.min(60, 10 + 5 * h1);

  let reason: RiskReason =
    rescheduled ? 'RESCHEDULED_2' : proj1 > 0 && d2 > 0 ? 'BOTH' : proj1 > 0 ? 'LEG1_DELAY' : d2 > 0 ? 'LEG2_DELAY' : 'SCHEDULE';
  let state: RiskState;
  let detection: string | undefined;

  const departed = leg2Departed(i, etd2);
  const skips1 = skips(l1, i.boardStn, i.arriveStn);
  const skips2 = skips(l2, i.departStn, ...(departed ? [] : [i.toStn]));
  if (l1?.state === 'CANCELLED' || l2?.state === 'CANCELLED') {
    state = 'CANCELLED';
    reason = l1?.state === 'CANCELLED' ? 'CANCELLED_1' : 'CANCELLED_2';
  } else if (skips1.length) {
    state = 'DIVERTED';
    reason = 'DIVERTED_1';
  } else if (skips2.length) {
    state = 'DIVERTED';
    reason = 'DIVERTED_2';
  } else if (departed) {
    detection = departed.rule + (arrivedRule ? `+${arrivedRule}` : '');
    const inTime = arrivedRule && minutesBetween(eta1, departed.at) >= T;
    state = inTime ? 'DONE' : 'MISSED';
  } else if (!started(l1) && !started(l2) && !rescheduled) {
    state = 'NOT_STARTED';
  } else {
    state = slack >= 30 ? 'ON_TRACK' : slack >= 10 ? 'TIGHT' : slack >= 0 ? 'AT_RISK' : 'LIKELY_MISS';
  }

  // A train that has arrived sends nothing new: its last reading is final, not old.
  const observed = [arrivedRule ? undefined : l1, l2].filter((l): l is LiveStatus => !!l).map((l) => l.observedAt).sort((a, b) => Date.parse(a) - Date.parse(b));
  const limit = i.staleAfterMin ?? 25;
  return {
    state,
    stale: observed.some((t) => minutesBetween(t, i.now) > limit),
    slackMin: Math.round(slack),
    slackLowMin: Math.round(slack - band),
    slackHighMin: Math.round(slack + band),
    eta1,
    etd2,
    delay1Min: Math.round(d1),
    delay2Min: Math.round(d2),
    requiredTransferMin: T,
    reason,
    dataAsOf: observed[0] ?? i.now,
    ...(state === 'DIVERTED' ? { skips: skips1.length ? skips1 : skips2 } : {}),
    ...(detection ? { detection } : {}),
  };
}
