// RailRadar adapter (TRD §5): HTTP + mapping from RailRadar JSON to normalized types.
// Field facts come from real responses recorded 18 Dec 2026 (docs/SPIKE_RESULTS.md).
import { addDays, istToUtc } from '../core/runDate';
import type { Clock } from '../lib/clock';
import {
  UpstreamError,
  type BoardEntry,
  type IsoUtc,
  type LiveState,
  type LiveStatus,
  type LocalDate,
  type PnrInfo,
  type StationBoard,
  type Stop,
  type TrainBetween,
  type TrainDataProvider,
  type TrainSchedule,
  type Weekday,
} from './types';

export type Endpoint = 'schedule' | 'live' | 'board' | 'between' | 'pnr';

export interface RailRadarOptions {
  /** Resolved lazily (SSM in Lambda); never logged. */
  apiKey: () => Promise<string>;
  clock: Clock;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** After every upstream response: quota counter (AP11) and remaining-quota tracking. */
  onCall?: (info: { endpoint: Endpoint; status: number; remainingMonth?: number }) => void | Promise<void>;
  /** RECORD_FIXTURES: receives each raw successful body (local only). */
  record?: (endpoint: Endpoint, key: string, body: unknown) => void;
}

const BACKOFF_MS = [300, 900]; // TRD §9: 2 retries
const toUtc = (iso: string): IsoUtc => new Date(iso).toISOString().replace('.000Z', 'Z');
const weekdays = (days: unknown): Weekday[] =>
  Array.isArray(days) ? days.map((d) => String(d).slice(0, 3).toUpperCase() as Weekday) : [];

/* eslint-disable @typescript-eslint/no-explicit-any -- upstream JSON is untyped; mapped right here */

export function mapSchedule(body: any): TrainSchedule {
  const d = body.data;
  const stops: Stop[] = (d.route as any[])
    .filter((r) => r.isHalt !== false)
    .map((r) => ({
      code: r.station.code,
      name: r.station.name,
      day: r.arrivalDay ?? r.departureDay ?? 1,
      arr: r.arrival ?? null,
      dep: r.departure ?? null,
      distanceKm: r.distance,
    }));
  return { trainNo: String(d.train.number), trainName: d.train.name, runDays: weekdays(d.train.runDays), stops };
}

/** Stations a run no longer calls at. Diversions list them; a PARTIALLY_CANCELLED run gives its new first or last station. */
function skipped(e: any, halts: string[]): string[] {
  const cut = e?.partiallyCancelled;
  if (!cut) return e?.diverted?.cancelledStationCodes ?? e?.cancelledStationCodes ?? [];
  const at = halts.indexOf(cut.newStation?.code);
  if (at < 0) return [];
  return cut.changeType === 'DESTINATION' ? halts.slice(at + 1) : cut.changeType === 'SOURCE' ? halts.slice(0, at) : [];
}

function liveState(status: string, exceptions: any[], halts: string[]): LiveState {
  // All three exception types were seen on real trains on 19 Dec 2026.
  // When the skipped stations are known the train is otherwise a normal one: they travel in divertedSkips.
  const ex = exceptions.filter((e) => !skipped(e, halts).length).map((e) => String(e?.type ?? '').toLowerCase());
  if (ex.some((t) => t.includes('cancel'))) return 'CANCELLED';
  if (ex.some((t) => t.includes('divert'))) return 'DIVERTED';
  const s = status.toLowerCase();
  if (s === 'running') return 'RUNNING';
  if (s.startsWith('not')) return 'NOT_STARTED';
  if (/(complet|arriv|reach|terminat|end)/.test(s)) return 'ARRIVED';
  if (s.includes('cancel')) return 'CANCELLED';
  if (s.includes('divert')) return 'DIVERTED';
  return 'UNKNOWN';
}

/** `now` stamps not-started and cancelled trains: their lastUpdatedAt can be hours old though the data is current. */
export function mapLive(body: any, now: IsoUtc): LiveStatus {
  const d = body.data;
  const halts = (d.route as any[]).filter((r) => r.isHalt);
  const codes = halts.map((r) => String(r.stationCode));
  const state = liveState(String(d.status ?? ''), d.exceptions ?? [], codes);
  const stationEtas: Record<string, IsoUtc> = {};
  const departedStations: Record<string, IsoUtc> = {};
  let lastStn: string | undefined;
  for (const r of halts) {
    if (r.actualArrival) stationEtas[r.stationCode] = toUtc(r.actualArrival);
    if (r.status === 'departed') {
      const at = r.actualDeparture ?? r.scheduledDeparture;
      if (at) departedStations[r.stationCode] = toUtc(at);
    }
    if (r.status === 'departed' || r.status === 'at-station') lastStn = r.stationCode;
  }
  const out: LiveStatus = {
    trainNo: String(d.trainNumber),
    runDate: d.startDate,
    observedAt: state === 'NOT_STARTED' || state === 'CANCELLED' || !d.lastUpdatedAt ? now : toUtc(d.lastUpdatedAt),
    state,
    delayMin: Number(d.delayMinutes ?? d.currentLocation?.delayMinutes ?? 0),
    stationEtas,
    departedStations: state === 'NOT_STARTED' ? {} : departedStations,
  };
  if (state !== 'NOT_STARTED' && lastStn) out.lastStn = lastStn;
  const skips = (d.exceptions ?? []).flatMap((e: any) => skipped(e, codes));
  if (skips.length) out.divertedSkips = skips;
  return out;
}

export function mapBoard(body: any, stationCode: string, now: IsoUtc): StationBoard {
  const entries: BoardEntry[] = (body.data.trains as any[]).map((t) => {
    const e: BoardEntry = { trainNo: String(t.train.number), runDate: t.live?.startDate, cancelled: t.live?.type === 'cancelled' };
    if (t.live?.expectedArrivalTime && t.live.type !== 'not-started') e.expectedArr = toUtc(t.live.expectedArrivalTime);
    if (t.live?.expectedDepartureTime) e.expectedDep = toUtc(t.live.expectedDepartureTime);
    if (typeof t.live?.delayMinutes === 'number') e.delayMin = t.live.delayMinutes;
    if (t.stop?.platform) e.platform = String(t.stop.platform);
    return Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) as BoardEntry;
  });
  return { stationCode, observedAt: now, entries };
}

/** `date` is the travel date at the from-station; `day` fields count from the train's start. */
export function mapBetween(body: any, date: LocalDate): TrainBetween[] {
  return ((body.data.trains ?? []) as any[]).map((t) => ({
    trainNo: String(t.train.number),
    trainName: t.train.name,
    fromName: t.from.name,
    dep: istToUtc(date, t.from.departure),
    arr: istToUtc(date, t.to.arrival, (t.to.day ?? 1) - (t.from.day ?? 1)),
    runDate: addDays(date, 1 - (t.from.day ?? 1)),
    runDays: weekdays(t.train.runDays),
  }));
}

/** Shape from RailRadar's docs (railradar.in/docs/pnr-status). Berths, fares and passenger details are dropped here. */
export function mapPnr(body: any): PnrInfo {
  const d = body.data;
  const going = ((d.passengers ?? []) as any[]).filter((p) => !p.isCancelled);
  return {
    trainNo: String(d.train.number),
    boardStn: (d.train.boardingPoint ?? d.train.source).code,
    toStn: (d.train.reservationUpto ?? d.train.destination).code,
    journeyDate: d.journey.date,
    ...(going.length ? { ticketStatus: going.every((p) => p.isConfirmed) ? 'CONFIRMED' : 'RAC_WL' } : {}),
  };
}

/* eslint-enable @typescript-eslint/no-explicit-any */

const TRAIN_NO = /^\d{5}$/;
const STATION = /^[A-Z]{1,5}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PNR = /^\d{10}$/;

export class RailRadarProvider implements TrainDataProvider {
  private readonly base: string;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: RailRadarOptions) {
    this.base = (o.baseUrl ?? 'https://api.railradar.in/v1').replace(/\/$/, '');
    this.fetchFn = o.fetchFn ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private now(): IsoUtc {
    return toUtc(this.o.clock.now().toISOString());
  }

  private check(ok: boolean, what: string): void {
    if (!ok) throw new UpstreamError(400, `bad ${what}`);
  }

  private async get(endpoint: Endpoint, key: string, path: string): Promise<unknown> {
    const apiKey = await this.o.apiKey();
    let last = new UpstreamError(0, `${endpoint} ${key}: no response`);
    for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
      if (attempt > 0) await this.sleep(BACKOFF_MS[attempt - 1]!);
      let res: Response;
      try {
        res = await this.fetchFn(this.base + path, {
          headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(this.o.timeoutMs ?? 3000),
        });
      } catch (e) {
        last = new UpstreamError(0, `${endpoint} ${key}: ${(e as Error).name}`);
        continue;
      }
      const remaining = Number(res.headers.get('x-ratelimit-remaining-month'));
      await this.o.onCall?.({ endpoint, status: res.status, ...(Number.isFinite(remaining) && res.headers.has('x-ratelimit-remaining-month') ? { remainingMonth: remaining } : {}) });
      const body = (await res.json().catch(() => null)) as { success?: boolean; error?: { code?: string } } | null;
      if (res.ok && body?.success !== false) {
        this.o.record?.(endpoint, key, body);
        return body;
      }
      last = new UpstreamError(res.status, `${endpoint} ${key}: ${res.status} ${body?.error?.code ?? ''}`.trim());
      if (res.status < 500) break; // 4xx (404, 422, 429) won't improve by retrying now
    }
    throw last;
  }

  async getSchedule(trainNo: string): Promise<TrainSchedule> {
    this.check(TRAIN_NO.test(trainNo), 'train number');
    return mapSchedule(await this.get('schedule', trainNo, `/trains/${trainNo}`));
  }

  async getLive(trainNo: string, runDate: LocalDate): Promise<LiveStatus> {
    this.check(TRAIN_NO.test(trainNo) && DATE.test(runDate), 'train number or date');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped upstream JSON
    const body = (await this.get('live', `${trainNo}#${runDate}`, `/trains/${trainNo}/live?date=${runDate}`)) as any;
    const live = mapLive(body, this.now());
    const { status, exceptions } = body.data;
    // Rare cases (cancelled, diverted, wording we don't know): keep the upstream words in the log.
    if (exceptions?.length || live.state === 'UNKNOWN') console.log(JSON.stringify({ msg: 'unusual live data', trainNo, runDate, status, mapped: live.state, exceptions }).slice(0, 2000));
    return live;
  }

  async lookupPnr(pnr: string): Promise<PnrInfo> {
    this.check(PNR.test(pnr), 'PNR');
    return mapPnr(await this.get('pnr', '(hidden)', `/pnr/${pnr}`)); // the key ends up in error messages: never the number
  }

  async getStationBoard(stationCode: string): Promise<StationBoard> {
    this.check(STATION.test(stationCode), 'station code');
    return mapBoard(await this.get('board', stationCode, `/stations/${stationCode}/live?hours=4`), stationCode, this.now());
  }

  async getTrainsBetween(from: string, to: string, date: LocalDate): Promise<TrainBetween[]> {
    this.check(STATION.test(from) && STATION.test(to) && DATE.test(date), 'station or date');
    return mapBetween(await this.get('between', `${from}#${to}#${date}`, `/trains/between/${from}/${to}?date=${date}`), date);
  }
}
