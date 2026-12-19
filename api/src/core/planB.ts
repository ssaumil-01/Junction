// Plan B (PRD FR-5): later direct trains from the change city to the user's final station. Pure.
import type { IsoUtc, LocalDate, StationBoard, TrainBetween } from '../providers/types';
import { addMinutes, weekdayOf } from './runDate';
import { transferBetween } from './transfer';

export interface PlanBTrain {
  trainNo: string;
  trainName: string;
  fromStn: string;
  fromName: string;
  dep: IsoUtc;
  arrFinal: IsoUtc;
  /** null = not known yet (the station board only covers the next few hours). */
  delayMin: number | null;
  /** How to get there when it is not the station train 1 arrives at. */
  move: { mode: 'walk' | 'metro' | 'cab'; min: number } | null;
  irctcUrl: string;
}
export interface PlanBInput {
  now: IsoUtc;
  arriveStn: string;
  eta1: IsoUtc;
  extraBufferMin: number;
  train2: { trainNo: string; runDate: LocalDate };
  /** Direct trains per station of the change city, the preferred station first. */
  found: { fromStn: string; trains: TrainBetween[] }[];
  boards?: Record<string, StationBoard | undefined>;
}

export const PLAN_B_MAX = 3;
const WITHIN_MIN = 24 * 60;
const IRCTC_URL = 'https://www.irctc.co.in/nget/train-search'; // IRCTC has no link to one train or date

/** Trains the user can still reach, soonest arrival first. */
export function pickPlanB(i: PlanBInput): PlanBTrain[] {
  const out = new Map<string, PlanBTrain>();
  for (const { fromStn, trains } of i.found) {
    const change = transferBetween(i.arriveStn, fromStn);
    if (!change) continue;
    const reach = addMinutes(i.eta1, change.baseTransferMin + i.extraBufferMin);
    const ready = Math.max(Date.parse(reach), Date.parse(i.now));
    for (const t of trains) {
      const dep = Date.parse(t.dep);
      const run = `${t.trainNo}#${t.runDate}`;
      if (dep < ready || dep > ready + WITHIN_MIN * 60_000) continue;
      if (!t.runDays.includes(weekdayOf(t.runDate)) || out.has(run) || run === `${i.train2.trainNo}#${i.train2.runDate}`) continue;
      const b = i.boards?.[fromStn]?.entries.find((e) => e.trainNo === t.trainNo && (!e.runDate || e.runDate === t.runDate));
      if (b?.cancelled) continue;
      out.set(run, { trainNo: t.trainNo, trainName: t.trainName, fromStn, fromName: t.fromName, dep: t.dep, arrFinal: t.arr, delayMin: b?.delayMin ?? null, move: change.sameStation ? null : { mode: change.mode, min: change.baseTransferMin }, irctcUrl: IRCTC_URL });
    }
  }
  const at = (t: PlanBTrain) => Date.parse(t.arrFinal) + (t.delayMin ?? 0) * 60_000;
  return [...out.values()].sort((a, b) => at(a) - at(b)).slice(0, PLAN_B_MAX);
}
