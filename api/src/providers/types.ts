// Normalized types (BACKEND_SCHEMA §5). Core logic only ever sees these.
export type IsoUtc = string; // "2026-12-20T02:53:00Z"
export type LocalDate = string; // "2026-12-18" (IST calendar date)
export type HHmm = string; // "21:15" (IST)

export type Weekday = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';

export interface Stop {
  code: string;
  name: string;
  day: number;
  arr: HHmm | null;
  dep: HHmm | null;
  distanceKm?: number;
}
export interface TrainSchedule {
  trainNo: string;
  trainName: string;
  runDays: Weekday[];
  stops: Stop[];
}

export type LiveState = 'NOT_STARTED' | 'RUNNING' | 'ARRIVED' | 'CANCELLED' | 'DIVERTED' | 'UNKNOWN';
export interface LiveStatus {
  trainNo: string;
  runDate: LocalDate;
  observedAt: IsoUtc;
  state: LiveState;
  delayMin: number;
  lastStn?: string;
  stationEtas?: Record<string, IsoUtc>; // if upstream provides
  departedStations?: Record<string, IsoUtc>; // actual departures if provided
  rescheduledMin?: number;
  /** Stations this run no longer calls at. Empty or missing with state DIVERTED: diverted, skipped stations unknown. */
  divertedSkips?: string[];
  raw?: unknown; // kept only in fixtures, never in DB
}
export interface BoardEntry {
  trainNo: string;
  runDate?: LocalDate;
  cancelled?: boolean;
  expectedArr?: IsoUtc;
  expectedDep?: IsoUtc;
  platform?: string;
  delayMin?: number;
}
export interface StationBoard {
  stationCode: string;
  observedAt: IsoUtc;
  entries: BoardEntry[];
}
export interface TrainBetween {
  trainNo: string;
  trainName: string;
  fromName: string;
  dep: IsoUtc;
  arr: IsoUtc;
  /** The day the train starts its journey, which runDays refers to. */
  runDate: LocalDate;
  runDays: Weekday[];
}
export interface PnrInfo {
  trainNo: string;
  boardStn: string;
  toStn: string;
  journeyDate: LocalDate;
  /** From the passengers' current statuses; missing when every one of them is cancelled. Nothing else about them is kept. */
  ticketStatus?: 'CONFIRMED' | 'RAC_WL';
}

export type RiskState =
  | 'NOT_STARTED'
  | 'ON_TRACK'
  | 'TIGHT'
  | 'AT_RISK'
  | 'LIKELY_MISS'
  | 'MISSED'
  | 'DONE'
  | 'CANCELLED'
  | 'DIVERTED'
  | 'RESCHEDULED';

export type RiskReason =
  | 'LEG1_DELAY'
  | 'LEG2_DELAY'
  | 'BOTH'
  | 'CANCELLED_1'
  | 'CANCELLED_2'
  | 'DIVERTED_1'
  | 'DIVERTED_2'
  | 'RESCHEDULED_2'
  | 'SCHEDULE';

export interface RiskResult {
  state: RiskState;
  stale: boolean;
  slackMin: number;
  slackLowMin: number;
  slackHighMin: number;
  eta1: IsoUtc;
  etd2: IsoUtc;
  delay1Min: number;
  delay2Min: number;
  requiredTransferMin: number;
  reason: RiskReason;
  dataAsOf: IsoUtc;
  /** With state DIVERTED: the traveller's stations the train may not call at. */
  skips?: string[];
  /** Which departed/arrived rule fired (TRD §7.3), for logs and status.reason detail. */
  detection?: string;
}

export interface TrainDataProvider {
  getSchedule(trainNo: string): Promise<TrainSchedule>;
  getLive(trainNo: string, runDate: LocalDate): Promise<LiveStatus>;
  getStationBoard(stationCode: string): Promise<StationBoard>;
  getTrainsBetween(from: string, to: string, date: LocalDate): Promise<TrainBetween[]>;
  lookupPnr?(pnr: string): Promise<PnrInfo>;
}

/** Thrown by providers. status = upstream HTTP status (0 = timeout/network). */
export class UpstreamError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}
