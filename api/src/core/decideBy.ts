// Decide-by clock (TRD §8). All money guidance comes from refund-rules.json, with sources.
import rules from '../data/refund-rules.json';
import type { IsoUtc, RiskState } from '../providers/types';
import { addMinutes, formatIst } from './runDate';

export interface DecideInput {
  now: IsoUtc;
  /** Leg 2 scheduled departure from departStn (boarding station; labelled "approx." in the UI). */
  d2s: IsoUtc;
  ticketStatus2: 'CONFIRMED' | 'RAC_WL' | 'UNSURE';
  linkedPnr: 'YES' | 'NO' | 'UNSURE';
  delay2Min: number;
  state: RiskState;
  train2Cancelled?: boolean;
  train2Diverted?: boolean;
  /** Train 2 is a Vande Bharat Sleeper or Amrit Bharat (see strictRefund). */
  strictRefund?: boolean;
}
export interface DecideLine {
  ruleId: string;
  text: string;
  /** Hindi, for the context rules. The app words the deadline line itself, with local times. */
  textHi?: string;
  sourceUrl: string;
  checkedOn: string;
  status: string;
}
export interface DecideResult {
  show: boolean;
  deadline: IsoUtc | null;
  deductionPct: number | null;
  ruleId: string;
  lines: DecideLine[];
  disclaimer: string;
}

type Slab = { ruleId: string; hoursBeforeDeparture: number; deductionPct: number | null; status: string; sourceUrl: string };

const SHOW_STATES: RiskState[] = ['AT_RISK', 'LIKELY_MISS', 'CANCELLED', 'DIVERTED'];
const REMIND_STATES: RiskState[] = ['AT_RISK', 'LIKELY_MISS', 'MISSED', 'CANCELLED', 'DIVERTED'];

function line(r: { ruleId: string; sourceUrl: string; status?: string; text?: string; textHi?: string }, text = r.text ?? ''): DecideLine {
  return { ruleId: r.ruleId, text, ...(r.textHi ? { textHi: r.textHi } : {}), sourceUrl: r.sourceUrl, checkedOn: rules.checkedOn, status: r.status ?? 'VERIFY' };
}

/** The gazette of 16 Jan 2026 sets stricter refunds for Vande Bharat Sleeper and Amrit Bharat II. Only a sleeper Vande Bharat runs overnight. */
// shortcut: Amrit Bharat trains older than 2026 have the ordinary rules but can't be told apart, so they get the stricter ones with a note; add a train list if one is published
export const strictRefund = (trainName: string, lastDay: number) => /amrit bharat/i.test(trainName) || (/vande bharat/i.test(trainName) && lastDay > 1);

export function decideBy(i: DecideInput): DecideResult {
  const slabs: Slab[] = i.strictRefund ? rules.strictSlabs : rules.cancellationSlabs; // longest notice first, then 0h
  const ctx = (id: string) => rules.contextRules.find((r) => r.ruleId === id)!;
  const lines: DecideLine[] = [];
  let deadline: IsoUtc | null = null;
  let deductionPct: number | null = null;
  let ruleId: string;

  if (i.train2Cancelled) {
    ruleId = 'CANCELLED_AUTO'; // refunded automatically: nobody should cancel it themselves
  } else if (i.ticketStatus2 === 'RAC_WL') {
    ruleId = 'RAC_WL';
    lines.push(line(ctx('RAC_WL')));
  } else {
    const idx = slabs.findIndex((s) => s.hoursBeforeDeparture > 0 && Date.parse(i.now) < Date.parse(addMinutes(i.d2s, -s.hoursBeforeDeparture * 60)));
    if (idx >= 0) {
      const s = slabs[idx]!;
      deadline = addMinutes(i.d2s, -s.hoursBeforeDeparture * 60);
      deductionPct = s.deductionPct;
      ruleId = s.ruleId;
      const t = formatIst(deadline);
      const after = slabs[idx + 1]?.deductionPct === 100 ? ' After that, no refund.' : '';
      const what = s.deductionPct === null ? 'only a flat charge is deducted (maximum refund).' : `${s.deductionPct}% of the fare is deducted.`;
      lines.push(line(s, `Cancel before ${t}: ${what}${after}`));
    } else {
      const s = slabs[slabs.length - 1]!;
      deductionPct = s.deductionPct;
      ruleId = s.ruleId;
      lines.push(line(s, 'The cancellation refund window has probably closed. Check IRCTC.'));
    }
    if (i.ticketStatus2 === 'UNSURE') lines.push(line(ctx('UNSURE_STATUS')));
    if (i.strictRefund) lines.push(line(ctx('STRICT_TRAIN')));
    if (deadline) lines.push(line(ctx('CHART')));
  }

  if (i.linkedPnr === 'YES') lines.push(line(ctx('LINKED_PNR')));
  if (i.delay2Min > 180) lines.push(line(ctx('LEG2_LATE_3H')));
  if (i.train2Diverted) lines.push(line(ctx('LEG2_DIVERTED')));
  if (i.state === 'CANCELLED') lines.push(line(ctx('CANCELLED_AUTO')));
  lines.push(line(ctx('TDR')));

  return { show: SHOW_STATES.includes(i.state), deadline, deductionPct, ruleId, lines, disclaimer: rules.disclaimer };
}

/** One reminder per deadline, in its last 60 min, when at risk or worse (TRD §8). */
export function reminderDue(now: IsoUtc, deadline: IsoUtc | null, state: RiskState, alreadySent: boolean): boolean {
  if (!deadline || alreadySent || !REMIND_STATES.includes(state)) return false;
  const t = Date.parse(now);
  return t >= Date.parse(addMinutes(deadline, -60)) && t < Date.parse(deadline);
}
