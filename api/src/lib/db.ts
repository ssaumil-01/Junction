// DynamoDB repository for table cnj-main (BACKEND_SCHEMA §1–2, access patterns AP1–AP12).
// Every read filters expiresAt > now (TTL is only a backup). Nothing here logs PNRs, emails or tokens.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import type { Endpoint } from '../providers/railradar';
import type { ReplayFrame } from '../providers/replay';
import type { IsoUtc, LiveStatus, LocalDate, RiskResult, RiskState } from '../providers/types';
import { ApiError } from './errors';
import type { RateLimitStore } from './ratelimit';

type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

export const epoch = (iso: IsoUtc | Date): number => Math.floor(new Date(iso).getTime() / 1000);
const alive = <T extends { expiresAt?: number }>(item: T | undefined, now: Date): T | undefined =>
  item && (item.expiresAt === undefined || item.expiresAt > epoch(now)) ? item : undefined;
const isConditionFail = (e: unknown) => (e as Error)?.name === 'ConditionalCheckFailedException';

export interface TripLeg {
  trainNo: string;
  trainName: string;
  runDate: LocalDate;
  [k: string]: unknown; // boardStn/toStn/sched times per BACKEND_SCHEMA §1.2
}
export interface TripItem {
  tripId: string;
  ownerTokenHash: string;
  version: number;
  lang: 'en' | 'hi';
  mode: 'LIVE' | 'REPLAY';
  replay: { set: string; offsetSec: number } | null;
  createdAt: IsoUtc;
  legs: [TripLeg, TripLeg];
  change: Record<string, unknown>;
  names?: Record<string, string>; // station code -> name for the trip's own stations, so any viewer can show names
  extraBufferMin: 0 | 15 | 30;
  linkedPnr: 'YES' | 'NO' | 'UNSURE';
  ticketStatus2: 'CONFIRMED' | 'RAC_WL' | 'UNSURE';
  /** `unchecked`: worked out from the timetable only; no train has been asked about yet. */
  status?: RiskResult & { computedAt: IsoUtc; unchecked?: true };
  candidateState?: RiskState;
  candidateCount?: number;
  lastNotifiedState?: RiskState;
  lastNotifiedVersion?: number;
  notifyCount?: number;
  remindedDeadline?: IsoUtc; // the refund deadline we last sent a reminder for
  tripEndsAt: IsoUtc;
  expiresAt: number;
  [k: string]: unknown;
}
/** One train run to watch for a new trip. watchUntil/expiresAt depend only on the run, so every trip agrees. */
export interface WatchSeed {
  trainNo: string;
  runDate: LocalDate;
  legIndex: 0 | 1;
  nextPollAt: IsoUtc;
  watchUntil: IsoUtc;
}
export interface WatchItem {
  PK: string;
  trainNo: string;
  runDate: LocalDate;
  version: number;
  active: boolean;
  nextPollAt: IsoUtc;
  linkedTrips: number;
  watchUntil: IsoUtc;
  last?: WatchLast;
  consecutiveErrors?: number;
  expiresAt: number;
}
/** Newest observation kept on the watch, plus the poll interval it was taken at (for staleness). */
export type WatchLast = Partial<LiveStatus> & { intervalMin?: number };
export interface PushSub {
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: IsoUtc;
  failures?: number;
}
export type CacheKind = 'SCHED' | 'BOARD' | 'BETWEEN' | 'LIVE';
const CACHE_SK: Record<CacheKind, string> = { SCHED: 'META', BOARD: 'LIVE', BETWEEN: 'META', LIVE: 'LIVE' };

const tripPk = (id: string) => `TRIP#${id}`;
const trainPk = (trainNo: string, runDate: string, replaySet?: string) =>
  replaySet ? `TRAINR#${replaySet}#${trainNo}#${runDate}` : `TRAIN#${trainNo}#${runDate}`;

export class Db implements RateLimitStore {
  constructor(
    private readonly table: string,
    private readonly doc: DynamoDBDocumentClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true },
    }),
  ) {}

  /** AP1: trip + 2 links + 2 watch upserts + active-trip cap, all or nothing. */
  async createTrip(trip: TripItem, watches: [WatchSeed, WatchSeed], maxActive: number): Promise<'CREATED' | 'EXISTS'> {
    const set = trip.replay?.set;
    const items: TxItem[] = [
      { Put: { TableName: this.table, Item: { PK: tripPk(trip.tripId), SK: 'META', type: 'Trip', ...trip }, ConditionExpression: 'attribute_not_exists(PK)' } },
      ...watches.map((w): TxItem => ({
        Put: {
          TableName: this.table,
          Item: { PK: trainPk(w.trainNo, w.runDate, set), SK: `TRIP#${trip.tripId}`, type: 'Link', tripId: trip.tripId, legIndex: w.legIndex, expiresAt: trip.expiresAt },
        },
      })),
      ...watches.map((w): TxItem => ({
        Update: {
          TableName: this.table,
          Key: { PK: trainPk(w.trainNo, w.runDate, set), SK: 'WATCH' },
          // Due at once even when the run is already watched: its next poll may be hours away (say, as someone else's train 2).
          UpdateExpression:
            'SET #t = :type, trainNo = :no, runDate = :rd, active = :true, GSI1PK = :watch, nextPollAt = :np, GSI1SK = :np, watchUntil = if_not_exists(watchUntil, :wu), expiresAt = if_not_exists(expiresAt, :exp), version = if_not_exists(version, :zero) + :one ADD linkedTrips :one',
          ExpressionAttributeNames: { '#t': 'type' },
          ExpressionAttributeValues: {
            ':type': 'TrainWatch', ':no': w.trainNo, ':rd': w.runDate, ':true': true, ':watch': 'WATCH', ':np': w.nextPollAt,
            ':wu': w.watchUntil, ':exp': Math.max(epoch(w.watchUntil) + 86_400, trip.expiresAt), ':zero': 0, ':one': 1,
          },
        },
      })),
      {
        Update: {
          TableName: this.table,
          Key: { PK: 'STATS', SK: 'ACTIVE_TRIPS' },
          UpdateExpression: 'ADD #c :one',
          ConditionExpression: 'attribute_not_exists(#c) OR #c < :max',
          ExpressionAttributeNames: { '#c': 'count' },
          ExpressionAttributeValues: { ':one': 1, ':max': maxActive },
        },
      },
    ];
    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: items }));
      return 'CREATED';
    } catch (e) {
      const reasons = (e as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
      // Same tripId already stored: an idempotent retry of the same create.
      if (reasons?.[0]?.Code === 'ConditionalCheckFailed') return 'EXISTS';
      if (reasons?.at(-1)?.Code === 'ConditionalCheckFailed') throw new ApiError('CAPACITY_REACHED');
      throw e;
    }
  }

  /** AP2 */
  async getTrip(tripId: string, now: Date): Promise<TripItem | undefined> {
    const r = await this.doc.send(new GetCommand({ TableName: this.table, Key: { PK: tripPk(tripId), SK: 'META' } }));
    return alive(r.Item as TripItem | undefined, now);
  }

  /** AP3 */
  async listPush(tripId: string): Promise<(PushSub & { SK: string })[]> {
    const r = await this.doc.send(new QueryCommand({
      TableName: this.table, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)',
      ExpressionAttributeValues: { ':pk': tripPk(tripId), ':p': 'PUSH#' },
    }));
    return (r.Items ?? []) as (PushSub & { SK: string })[];
  }

  async putPush(tripId: string, idHash: string, sub: PushSub, expiresAt: number): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { PK: tripPk(tripId), SK: `PUSH#${idHash}`, type: 'Push', ...sub, expiresAt } }));
  }

  async deletePush(tripId: string, idHash: string): Promise<void> {
    await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { PK: tripPk(tripId), SK: `PUSH#${idHash}` } }));
  }

  async getEmail(tripId: string, now: Date): Promise<{ email: string } | undefined> {
    const r = await this.doc.send(new GetCommand({ TableName: this.table, Key: { PK: tripPk(tripId), SK: 'EMAIL' } }));
    return alive(r.Item as { email: string; expiresAt?: number } | undefined, now);
  }

  async putEmail(tripId: string, email: string, now: Date, expiresAt: number): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { PK: tripPk(tripId), SK: 'EMAIL', type: 'Email', email, createdAt: now.toISOString(), expiresAt } }));
  }

  async deleteEmail(tripId: string): Promise<void> {
    await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { PK: tripPk(tripId), SK: 'EMAIL' } }));
  }

  /** AP4: active watches whose nextPollAt has passed. */
  async dueWatches(now: Date, limit = 50): Promise<WatchItem[]> {
    const r = await this.doc.send(new QueryCommand({
      TableName: this.table, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :w AND GSI1SK <= :now',
      ExpressionAttributeValues: { ':w': 'WATCH', ':now': now.toISOString() }, Limit: limit,
    }));
    return (r.Items ?? []) as WatchItem[];
  }

  /** Watcher: store the newest observation and schedule the next poll (version-checked). finish drops it from GSI1. */
  async updateWatch(pk: string, version: number, f: { nextPollAt: IsoUtc; last?: WatchLast; consecutiveErrors: number; finish?: boolean }): Promise<boolean> {
    const finish = f.finish ?? false;
    try {
      await this.doc.send(new UpdateCommand({
        TableName: this.table, Key: { PK: pk, SK: 'WATCH' },
        UpdateExpression: finish
          ? 'SET active = :false, nextPollAt = :np, consecutiveErrors = :ce, version = :nv REMOVE GSI1PK, GSI1SK'
          : `SET nextPollAt = :np, GSI1SK = :np, consecutiveErrors = :ce, version = :nv${f.last ? ', #last = :last' : ''}`,
        ConditionExpression: 'version = :v',
        ExpressionAttributeNames: f.last && !finish ? { '#last': 'last' } : undefined,
        ExpressionAttributeValues: {
          ':np': f.nextPollAt, ':ce': f.consecutiveErrors, ':v': version, ':nv': version + 1,
          ...(finish ? { ':false': false } : f.last ? { ':last': f.last } : {}),
        },
      }));
      return true;
    } catch (e) {
      if (isConditionFail(e)) return false;
      throw e;
    }
  }

  async getWatch(pk: string): Promise<WatchItem | undefined> {
    const r = await this.doc.send(new GetCommand({ TableName: this.table, Key: { PK: pk, SK: 'WATCH' } }));
    return r.Item as WatchItem | undefined;
  }

  /** AP5 */
  async linkedTripIds(watchPk: string): Promise<string[]> {
    const r = await this.doc.send(new QueryCommand({
      TableName: this.table, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :t)',
      ExpressionAttributeValues: { ':pk': watchPk, ':t': 'TRIP#' },
    }));
    return (r.Items ?? []).map((i) => i.tripId as string);
  }

  /** AP6: observations from the last 120 min, oldest first (for the delay trend). */
  async recentObs(watchPk: string, now: Date): Promise<{ observedAt: IsoUtc; delayMin: number }[]> {
    const from = new Date(now.getTime() - 120 * 60_000).toISOString();
    const r = await this.doc.send(new QueryCommand({
      TableName: this.table, KeyConditionExpression: 'PK = :pk AND SK BETWEEN :a AND :b',
      ExpressionAttributeValues: { ':pk': watchPk, ':a': `OBS#${from}`, ':b': `OBS#${now.toISOString()}` },
    }));
    return (r.Items ?? []).map((i) => ({ observedAt: i.observedAt as IsoUtc, delayMin: i.delayMin as number }));
  }

  async putObs(watchPk: string, o: LiveStatus): Promise<void> {
    await this.doc.send(new PutCommand({
      TableName: this.table,
      Item: { PK: watchPk, SK: `OBS#${o.observedAt}`, type: 'Obs', observedAt: o.observedAt, delayMin: o.delayMin, lastStn: o.lastStn, status: o.state, live: o, expiresAt: epoch(o.observedAt) + 3 * 86_400 },
    }));
  }

  /** AP7: version-checked patch of trip fields (status, candidate...). False if someone else wrote first. */
  async updateTrip(tripId: string, version: number, fields: Partial<TripItem>): Promise<boolean> {
    const keys = Object.keys(fields).filter((k) => !['PK', 'SK', 'tripId', 'version'].includes(k));
    const names = Object.fromEntries(keys.map((k, i) => [`#f${i}`, k]));
    const values = Object.fromEntries(keys.map((k, i) => [`:f${i}`, fields[k]]));
    try {
      await this.doc.send(new UpdateCommand({
        TableName: this.table, Key: { PK: tripPk(tripId), SK: 'META' },
        UpdateExpression: `SET ${[...keys.map((_, i) => `#f${i} = :f${i}`), '#ver = :nv'].join(', ')}`,
        ConditionExpression: '#ver = :v',
        ExpressionAttributeNames: { ...names, '#ver': 'version' },
        ExpressionAttributeValues: { ...values, ':v': version, ':nv': version + 1 },
      }));
      return true;
    } catch (e) {
      if (isConditionFail(e)) return false;
      throw e;
    }
  }

  /** AP8: only one sender wins a given state change, and at most `max` alerts per trip. */
  async claimNotification(tripId: string, state: RiskState, statusVersion: number, max: number): Promise<boolean> {
    try {
      await this.doc.send(new UpdateCommand({
        TableName: this.table, Key: { PK: tripPk(tripId), SK: 'META' },
        UpdateExpression: 'SET lastNotifiedState = :s, lastNotifiedVersion = :v ADD notifyCount :one',
        ConditionExpression: '(attribute_not_exists(lastNotifiedState) OR lastNotifiedState <> :s) AND (attribute_not_exists(notifyCount) OR notifyCount < :max)',
        ExpressionAttributeValues: { ':s': state, ':v': statusVersion, ':one': 1, ':max': max },
      }));
      return true;
    } catch (e) {
      if (isConditionFail(e)) return false;
      throw e;
    }
  }

  /** One reminder per refund deadline, whoever gets there first. */
  async claimReminder(tripId: string, deadline: IsoUtc): Promise<boolean> {
    try {
      await this.doc.send(new UpdateCommand({
        TableName: this.table, Key: { PK: tripPk(tripId), SK: 'META' },
        UpdateExpression: 'SET remindedDeadline = :d',
        ConditionExpression: 'attribute_exists(PK) AND (attribute_not_exists(remindedDeadline) OR remindedDeadline <> :d)',
        ExpressionAttributeValues: { ':d': deadline },
      }));
      return true;
    } catch (e) {
      if (isConditionFail(e)) return false;
      throw e;
    }
  }

  /** AP9: delete the trip and everything that hangs off it; release its watches and capacity slot. */
  async deleteTrip(trip: TripItem): Promise<void> {
    const pk = tripPk(trip.tripId);
    const pushes = await this.listPush(trip.tripId);
    const set = trip.replay?.set;
    const items: TxItem[] = [
      { Delete: { TableName: this.table, Key: { PK: pk, SK: 'META' } } },
      { Delete: { TableName: this.table, Key: { PK: pk, SK: 'EMAIL' } } },
      ...pushes.map((p): TxItem => ({ Delete: { TableName: this.table, Key: { PK: pk, SK: p.SK } } })),
      ...trip.legs.flatMap((l): TxItem[] => [
        { Delete: { TableName: this.table, Key: { PK: trainPk(l.trainNo, l.runDate, set), SK: `TRIP#${trip.tripId}` } } },
        {
          Update: {
            TableName: this.table, Key: { PK: trainPk(l.trainNo, l.runDate, set), SK: 'WATCH' },
            UpdateExpression: 'ADD linkedTrips :m', ConditionExpression: 'attribute_exists(PK)', ExpressionAttributeValues: { ':m': -1 },
          },
        },
      ]),
      { Update: { TableName: this.table, Key: { PK: 'STATS', SK: 'ACTIVE_TRIPS' }, UpdateExpression: 'ADD #c :m', ExpressionAttributeNames: { '#c': 'count' }, ExpressionAttributeValues: { ':m': -1 } } },
    ];
    await this.doc.send(new TransactWriteCommand({ TransactItems: items }));
  }

  /** AP10 */
  async hitRateLimit(key: string, bucket: string, windowStart: number, expiresAt: number): Promise<number> {
    const r = await this.doc.send(new UpdateCommand({
      TableName: this.table, Key: { PK: `RL#${key}#${bucket}#${windowStart}`, SK: 'RL' },
      UpdateExpression: 'ADD #c :one SET expiresAt = :exp', ExpressionAttributeNames: { '#c': 'count' },
      ExpressionAttributeValues: { ':one': 1, ':exp': expiresAt }, ReturnValues: 'UPDATED_NEW',
    }));
    return r.Attributes?.count as number;
  }

  /** AP11: returns this month's call count (IST months are close enough to UTC months for a quota guard). */
  async countUpstreamCall(now: Date, limit: number): Promise<number> {
    const r = await this.doc.send(new UpdateCommand({
      TableName: this.table, Key: { PK: `QUOTA#${now.toISOString().slice(0, 7)}`, SK: 'RAILRADAR' },
      UpdateExpression: 'ADD #c :one SET #l = :limit', ExpressionAttributeNames: { '#c': 'count', '#l': 'limit' },
      ExpressionAttributeValues: { ':one': 1, ':limit': limit }, ReturnValues: 'UPDATED_NEW',
    }));
    return r.Attributes?.count as number;
  }

  /** AP12 */
  async getCache<T>(kind: CacheKind, key: string, now: Date): Promise<{ data: T; fetchedAt: IsoUtc } | undefined> {
    const r = await this.doc.send(new GetCommand({ TableName: this.table, Key: { PK: `${kind}#${key}`, SK: CACHE_SK[kind] } }));
    const item = alive(r.Item as { data: T; fetchedAt: IsoUtc; expiresAt: number } | undefined, now);
    return item && { data: item.data, fetchedAt: item.fetchedAt };
  }

  async putCache(kind: CacheKind, key: string, data: unknown, ttlSec: number, now: Date): Promise<void> {
    await this.doc.send(new PutCommand({
      TableName: this.table,
      Item: { PK: `${kind}#${key}`, SK: CACHE_SK[kind], type: 'Cache', data, fetchedAt: now.toISOString(), expiresAt: epoch(now) + ttlSec },
    }));
  }

  /** Frame source for ReplayProvider (REPLAY#{set}). */
  async replayFrames(set: string, endpoint: Endpoint, key: string): Promise<ReplayFrame[]> {
    const r = await this.doc.send(new QueryCommand({
      TableName: this.table, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)',
      ExpressionAttributeValues: { ':pk': `REPLAY#${set}`, ':p': `${endpoint}#${key}#` },
    }));
    return (r.Items ?? []).map((i) => ({ endpoint, key, observedAt: i.observedAt as string, body: i.body }));
  }
}

export { trainPk };
