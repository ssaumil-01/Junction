// Replays recorded raw RailRadar responses against an (offset) clock (TRD §5, BACKEND_SCHEMA §1.2).
// Frames come from DynamoDB REPLAY#{set} in the stack, or from files in tests. The UI must show the Replay banner.
import type { Clock } from '../lib/clock';
import { mapBetween, mapBoard, mapLive, mapSchedule, type Endpoint } from './railradar';
import {
  UpstreamError,
  type LiveStatus,
  type LocalDate,
  type StationBoard,
  type TrainBetween,
  type TrainDataProvider,
  type TrainSchedule,
} from './types';

export interface ReplayFrame {
  endpoint: Endpoint;
  key: string;
  observedAt: string; // when it was recorded (UTC ISO)
  body: unknown;
}
export type FrameSource = (endpoint: Endpoint, key: string) => Promise<ReplayFrame[]>;

export class ReplayProvider implements TrainDataProvider {
  constructor(
    private readonly frames: FrameSource,
    private readonly clock: Clock,
  ) {}

  private async frame(endpoint: Endpoint, key: string, anyTime = false): Promise<ReplayFrame> {
    const all = await this.frames(endpoint, key);
    if (!all.length) throw new UpstreamError(404, `replay: no ${endpoint} recorded for ${key}`);
    const t = this.clock.now().getTime();
    const sorted = [...all].sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt));
    const f = sorted.find((x) => Date.parse(x.observedAt) <= t) ?? (anyTime ? sorted.at(-1) : undefined);
    if (!f) throw new UpstreamError(503, `replay: no ${endpoint} frame yet for ${key}`);
    return f;
  }

  async getSchedule(trainNo: string): Promise<TrainSchedule> {
    return mapSchedule((await this.frame('schedule', trainNo, true)).body);
  }

  async getLive(trainNo: string, runDate: LocalDate): Promise<LiveStatus> {
    const f = await this.frame('live', `${trainNo}#${runDate}`);
    // The watcher's own saved readings are already mapped; raw upstream responses are not.
    const { reading } = f.body as { reading?: Pick<LiveStatus, 'state' | 'delayMin'> };
    return reading ? { ...reading, trainNo, runDate, observedAt: f.observedAt } : mapLive(f.body, f.observedAt);
  }

  async getStationBoard(stationCode: string): Promise<StationBoard> {
    const f = await this.frame('board', stationCode);
    return mapBoard(f.body, stationCode, f.observedAt);
  }

  async getTrainsBetween(from: string, to: string, date: LocalDate): Promise<TrainBetween[]> {
    return mapBetween((await this.frame('between', `${from}#${to}#${date}`, true)).body, date);
  }
}
