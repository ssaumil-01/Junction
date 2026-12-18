// Scripted provider for tests and local dev (TRD §5). Serves data "as of" the injected clock.
import type { Clock } from '../lib/clock';
import {
  UpstreamError,
  type LiveStatus,
  type LocalDate,
  type StationBoard,
  type TrainBetween,
  type TrainDataProvider,
  type TrainSchedule,
} from './types';

export interface FakeScript {
  schedules?: Record<string, TrainSchedule>;
  /** key `${trainNo}#${runDate}` -> observations over time */
  live?: Record<string, LiveStatus[]>;
  /** key stationCode -> boards over time */
  boards?: Record<string, StationBoard[]>;
  /** key `${from}#${to}#${date}` */
  between?: Record<string, TrainBetween[]>;
  /** e.g. { call: 'live:12345#2026-12-19', from, until, status: 429 } — fails while from <= now < until */
  failures?: { call: string; from: string; until: string; status: number }[];
}

export class FakeProvider implements TrainDataProvider {
  readonly calls: string[] = [];
  constructor(
    private readonly script: FakeScript,
    private readonly clock: Clock,
  ) {}

  private hit(call: string): void {
    this.calls.push(call);
    const t = this.clock.now().getTime();
    const f = this.script.failures?.find((x) => x.call === call && Date.parse(x.from) <= t && t < Date.parse(x.until));
    if (f) throw new UpstreamError(f.status, `fake failure ${f.status} for ${call}`);
  }

  private latest<T extends { observedAt: string }>(list: T[] | undefined): T | undefined {
    const t = this.clock.now().getTime();
    return list?.filter((x) => Date.parse(x.observedAt) <= t).sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0];
  }

  async getSchedule(trainNo: string): Promise<TrainSchedule> {
    this.hit(`schedule:${trainNo}`);
    const s = this.script.schedules?.[trainNo];
    if (!s) throw new UpstreamError(404, `train ${trainNo} not found`);
    return s;
  }

  async getLive(trainNo: string, runDate: LocalDate): Promise<LiveStatus> {
    const key = `${trainNo}#${runDate}`;
    this.hit(`live:${key}`);
    return (
      this.latest(this.script.live?.[key]) ?? {
        trainNo,
        runDate,
        observedAt: this.clock.now().toISOString().replace('.000Z', 'Z'),
        state: 'NOT_STARTED',
        delayMin: 0,
      }
    );
  }

  async getStationBoard(stationCode: string): Promise<StationBoard> {
    this.hit(`board:${stationCode}`);
    return (
      this.latest(this.script.boards?.[stationCode]) ?? {
        stationCode,
        observedAt: this.clock.now().toISOString().replace('.000Z', 'Z'),
        entries: [],
      }
    );
  }

  async getTrainsBetween(from: string, to: string, date: LocalDate): Promise<TrainBetween[]> {
    const key = `${from}#${to}#${date}`;
    this.hit(`between:${key}`);
    return this.script.between?.[key] ?? [];
  }
}
