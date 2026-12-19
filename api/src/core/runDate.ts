// Train run dates and IST <-> UTC maths (TRD §6). IST is UTC+05:30 with no DST.
import type { HHmm, IsoUtc, LocalDate, Stop, TrainSchedule, Weekday } from '../providers/types';

const IST_OFFSET_MIN = 330;
const DAY_MS = 86_400_000;
const WEEKDAYS: Weekday[] = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

function parseDate(d: LocalDate): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) throw new Error(`bad date ${d}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function parseHHmm(t: HHmm): [number, number] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!m) throw new Error(`bad time ${t}`);
  return [Number(m[1]), Number(m[2])];
}

export function addDays(d: LocalDate, n: number): LocalDate {
  const [y, mo, day] = parseDate(d);
  return new Date(Date.UTC(y, mo - 1, day + n)).toISOString().slice(0, 10);
}

export function weekdayOf(d: LocalDate): Weekday {
  const [y, mo, day] = parseDate(d);
  return WEEKDAYS[new Date(Date.UTC(y, mo - 1, day)).getUTCDay()]!;
}

/** IST wall-clock time on date (+ addDays) -> UTC ISO "YYYY-MM-DDTHH:mm:00Z". */
export function istToUtc(d: LocalDate, t: HHmm, addDaysN = 0): IsoUtc {
  const [y, mo, day] = parseDate(d);
  const [h, mi] = parseHHmm(t);
  const ms = Date.UTC(y, mo - 1, day + addDaysN, h, mi) - IST_OFFSET_MIN * 60_000;
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

/** IST calendar date of a UTC instant. */
export function istDateOf(iso: IsoUtc): LocalDate {
  return new Date(Date.parse(iso) + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 10);
}

export function minutesBetween(from: IsoUtc, to: IsoUtc): number {
  return (Date.parse(to) - Date.parse(from)) / 60_000;
}

export function addMinutes(iso: IsoUtc, min: number): IsoUtc {
  return new Date(Date.parse(iso) + min * 60_000).toISOString().replace('.000Z', 'Z');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const MONTHS_HI = ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];

/** "1:15 am, 20 Dec" (en) or "रात 1:15, 20 दिसंबर" (hi), in IST, 12-hour. */
export function formatIst(iso: IsoUtc, lang: 'en' | 'hi' = 'en'): string {
  const d = new Date(Date.parse(iso) + IST_OFFSET_MIN * 60_000);
  const h = d.getUTCHours();
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  if (lang === 'hi') {
    const part = h < 4 || h >= 20 ? 'रात' : h < 12 ? 'सुबह' : h < 16 ? 'दोपहर' : 'शाम'; // same hours as the app's own times
    return `${part} ${h % 12 || 12}:${mm}, ${d.getUTCDate()} ${MONTHS_HI[d.getUTCMonth()]}`;
  }
  return `${h % 12 || 12}:${mm} ${h < 12 ? 'am' : 'pm'}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

export function findStop(s: TrainSchedule, code: string): Stop | undefined {
  return s.stops.find((x) => x.code === code);
}

export function stopIndex(s: TrainSchedule, code: string): number {
  return s.stops.findIndex((x) => x.code === code);
}

export function runsOn(s: TrainSchedule, runDate: LocalDate): boolean {
  return s.runDays.includes(weekdayOf(runDate));
}

/**
 * Absolute scheduled times at a stop for a given run date (start date at origin).
 * `day` is taken as the day of arrival; a departure clock time earlier than the
 * arrival clock time means the halt crosses midnight, so the departure is a day later.
 */
export function stopTimes(stop: Stop, runDate: LocalDate): { arr: IsoUtc | null; dep: IsoUtc | null } {
  const off = stop.day - 1;
  const arr = stop.arr ? istToUtc(runDate, stop.arr, off) : null;
  let dep: IsoUtc | null = null;
  if (stop.dep) {
    const crosses = stop.arr !== null && toMin(stop.dep) < toMin(stop.arr);
    dep = istToUtc(runDate, stop.dep, off + (crosses ? 1 : 0));
  }
  return { arr, dep };
}

function toMin(t: HHmm): number {
  const [h, m] = parseHHmm(t);
  return h * 60 + m;
}

export type Leg1RunResult =
  | { ok: true; runDate: LocalDate; schedDep: IsoUtc }
  | { ok: false; code: 'STATION_NOT_ON_ROUTE' }
  | { ok: false; code: 'NOT_RUNNING_ON_DATE'; nextBoardDate: LocalDate | null };

/** Run date of leg 1 from the boarding stop + date the user gets on (TRD §6). */
export function leg1Run(s: TrainSchedule, boardStn: string, boardDate: LocalDate): Leg1RunResult {
  const stop = findStop(s, boardStn);
  if (!stop || !stop.dep) return { ok: false, code: 'STATION_NOT_ON_ROUTE' };
  const runDate = addDays(boardDate, -(stop.day - 1));
  // The dep may cross midnight relative to `day`; the board date the user sees is the dep's IST date.
  const resolve = (rd: LocalDate) => stopTimes(stop, rd).dep!;
  if (runsOn(s, runDate) && istDateOf(resolve(runDate)) === boardDate) {
    return { ok: true, runDate, schedDep: resolve(runDate) };
  }
  // A halt crossing midnight: the user's board date is one day after `day`.
  const alt = addDays(runDate, -1);
  if (runsOn(s, alt) && istDateOf(resolve(alt)) === boardDate) {
    return { ok: true, runDate: alt, schedDep: resolve(alt) };
  }
  for (let i = 1; i <= 7; i++) {
    const rd = addDays(runDate, i);
    if (runsOn(s, rd)) return { ok: false, code: 'NOT_RUNNING_ON_DATE', nextBoardDate: istDateOf(resolve(rd)) };
  }
  return { ok: false, code: 'NOT_RUNNING_ON_DATE', nextBoardDate: null };
}

/**
 * Leg 2 run: the first run whose scheduled departure from departStn is at or after
 * `earliest`, looking at most `maxDaysAhead` days ahead (TRD §6). null if none.
 */
export function findLeg2Run(
  s: TrainSchedule,
  departStn: string,
  earliest: IsoUtc,
  maxDaysAhead = 2,
): { runDate: LocalDate; schedDep: IsoUtc } | null {
  const stop = findStop(s, departStn);
  if (!stop || !stop.dep) return null;
  const limit = Date.parse(earliest) + maxDaysAhead * DAY_MS;
  const firstRd = addDays(istDateOf(earliest), -(stop.day - 1) - 1);
  for (let i = 0; i <= maxDaysAhead + 2; i++) {
    const rd = addDays(firstRd, i);
    if (!runsOn(s, rd)) continue;
    const dep = stopTimes(stop, rd).dep!;
    const t = Date.parse(dep);
    if (t >= Date.parse(earliest) && t <= limit) return { runDate: rd, schedDep: dep };
  }
  return null;
}
