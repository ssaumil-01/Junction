const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

export type Stop = { code: string; name: string; day: number; arr: string | null; dep: string | null };
export type Train = { trainNo: string; trainName: string; runDays: string[]; stops: Stop[] };
export type ConnectionOption = {
  optionId: string; arriveStn: string; departStn: string; sameStation: boolean; mode: 'walk' | 'metro' | 'cab';
  baseTransferMin: number; leg1RunDate: string; leg2RunDate: string; schedArrChange: string; schedDepChange: string; schedSlackMin: number;
};
export type Preview = { options: ConnectionOption[] };
export type PreviewRequest = { leg1: { trainNo: string; boardStn: string; boardDate: string }; leg2: { trainNo: string; alightStn: string } };
export type TripChoices = { extraBufferMin: 0 | 15 | 30; linkedPnr: 'YES' | 'NO' | 'UNSURE'; ticketStatus2: 'CONFIRMED' | 'RAC_WL' | 'UNSURE'; lang: 'en' | 'hi' };
export type State = 'NOT_STARTED' | 'ON_TRACK' | 'TIGHT' | 'AT_RISK' | 'LIKELY_MISS' | 'MISSED' | 'DONE' | 'CANCELLED' | 'DIVERTED' | 'RESCHEDULED';
/** Nothing more will change for these trips. */
/** How far a trip's clock runs behind ours: 0 unless it replays recorded readings. */
export const replayMs = (v: Pick<TripView, 'replay'> | null) => (v?.replay ? v.replay.offsetSec * 1000 : 0);

export const FINAL: State[] = ['DONE', 'MISSED', 'CANCELLED'];
/** Refund guidance from the server's rules file. `deadline` is null when there is nothing left to decide. */
export type DecideBy = {
  show: boolean; deadline: string | null; deductionPct: number | null; ruleId: string; disclaimer: string;
  lines: { ruleId: string; text: string; textHi?: string; sourceUrl: string; checkedOn: string; status: string }[];
};
export type PlanBTrain = {
  trainNo: string; trainName: string; fromStn: string; fromName: string; dep: string; arrFinal: string;
  delayMin: number | null; move: { mode: 'walk' | 'metro' | 'cab'; min: number } | null; irctcUrl: string;
};
export type PlanB = { alternatives: PlanBTrain[]; catchUp: unknown[] };
export type TripView = {
  tripId: string;
  /** The language its alerts are sent in. */
  lang?: 'en' | 'hi';
  isOwner: boolean;
  legs: [
    { trainNo: string; trainName: string; runDate: string; fromStn: string; toStn: string; /** Missing in copies saved before 20 Dec. */ schedDep?: string; schedArr: string; eta: string; delayMin: number; ntesUrl: string },
    { trainNo: string; trainName: string; runDate: string; fromStn: string; toStn: string; schedDep: string; etd: string; delayMin: number; schedArr?: string; etaFinal: string; ntesUrl: string },
  ];
  change: { arriveStn: string; departStn: string; sameStation: boolean; requiredTransferMin: number; mode: 'walk' | 'metro' | 'cab' };
  status: {
    state: State; stale: boolean; slackMin: number; slackLowMin: number; slackHighMin: number; reason: string; skips?: string[];
    computedAt: string; dataAsOf?: string; /** Timetable only: no live check yet. */ unchecked?: boolean; source: 'RailRadar' | 'Replay';
  };
  names: Record<string, string>;
  owner?: { extraBufferMin: 0 | 15 | 30; linkedPnr: TripChoices['linkedPnr']; ticketStatus2: TripChoices['ticketStatus2']; alerts: { push: boolean; email: boolean } };
  /** Missing in copies saved on the phone before this existed. */
  decideBy?: DecideBy;
  /** A replay of recorded readings, its clock running this far behind. */
  replay: false | { offsetSec: number };
};
export type Created = { tripId: string; ownerToken: string; ownerUrl: string; familyUrl: string; trip: TripView };

/** An error the API (or the network) gave us. `code` matches BACKEND_SCHEMA §3.15; OFFLINE when there was no answer. */
export class ApiErr extends Error {
  constructor(public code: string, message: string, public status = 0, public details: Record<string, unknown> = {}) {
    super(message);
  }
}

type Opts = { method?: string; body?: unknown; ownerToken?: string; idemKey?: string; signal?: AbortSignal };

export async function call<T>(path: string, o: Opts = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  if (o.ownerToken) headers['x-owner-token'] = o.ownerToken;
  if (o.idemKey) headers['idempotency-key'] = o.idemKey;
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: o.method ?? 'GET', headers, body: o.body === undefined ? undefined : JSON.stringify(o.body),
      signal: o.signal && AbortSignal.any ? AbortSignal.any([o.signal, AbortSignal.timeout(15000)]) : (o.signal ?? AbortSignal.timeout(15000)),
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError' && o.signal?.aborted) throw e;
    throw new ApiErr('OFFLINE', 'No answer from the server');
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; details?: Record<string, unknown> } };
  if (!res.ok) throw new ApiErr(data.error?.code ?? 'INTERNAL', data.error?.message ?? `HTTP ${res.status}`, res.status, data.error?.details ?? {});
  return data as T;
}

export const getTrain = (no: string, signal?: AbortSignal) => call<Train>(`/trains/${no}`, { signal });
export type PnrInfo = { trainNo: string; boardStn: string; toStn: string; journeyDate: string; ticketStatus?: 'CONFIRMED' | 'RAC_WL' };
export const lookupPnr = (pnr: string, signal?: AbortSignal) => call<PnrInfo>('/pnr/lookup', { method: 'POST', body: { pnr }, signal });
export const previewConnection = (req: PreviewRequest) => call<Preview>('/connections/preview', { method: 'POST', body: req });
export const createTrip = (req: PreviewRequest, optionId: string, choices: TripChoices, idemKey: string) =>
  call<Created>('/trips', { method: 'POST', body: { ...req, optionId, ...choices }, idemKey });
export const getTrip = (id: string, ownerToken?: string, signal?: AbortSignal) => call<TripView>(`/trips/${id}`, { ownerToken, signal });
export const getPlanB = (id: string, signal?: AbortSignal) => call<PlanB>(`/trips/${id}/plan-b`, { signal });
/** Asks the server to check the trains now (it does so at most every 5 min) and returns the new view. */
export const refreshTrip = (id: string, ownerToken?: string, signal?: AbortSignal) => call<TripView>(`/trips/${id}/refresh`, { method: 'POST', ownerToken, signal });
export const patchTrip = (id: string, ownerToken: string, changes: Partial<TripChoices>) => call<TripView>(`/trips/${id}`, { method: 'PATCH', ownerToken, body: changes });
export const deleteTrip = (id: string, ownerToken: string) => call<void>(`/trips/${id}`, { method: 'DELETE', ownerToken });
