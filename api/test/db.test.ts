import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { beforeEach, describe, expect, it } from 'vitest';
import { Db, epoch, type TripItem, type WatchSeed } from '../src/lib/db';

const ddb = mockClient(DynamoDBDocumentClient);
const db = new Db('cnj-test', DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-south-1' })));
const NOW = new Date('2026-12-18T10:00:00Z');
const condFail = () => Object.assign(new Error('cond'), { name: 'ConditionalCheckFailedException' });

const trip = (over: Partial<TripItem> = {}): TripItem => ({
  tripId: 'V1StGXR8_Z5jdHi6B-myT', ownerTokenHash: 'ab'.repeat(32), version: 1, lang: 'en', mode: 'LIVE', replay: null,
  createdAt: '2026-12-18T10:00:00Z',
  legs: [{ trainNo: '99901', trainName: 'Test One', runDate: '2026-12-18' }, { trainNo: '99902', trainName: 'Test Two', runDate: '2026-12-19' }],
  change: { arriveStn: 'NZM', departStn: 'NDLS' }, extraBufferMin: 0, linkedPnr: 'UNSURE', ticketStatus2: 'CONFIRMED',
  tripEndsAt: '2026-12-19T12:00:00Z', expiresAt: epoch('2026-12-21T12:00:00Z'), ...over,
});
const seeds: [WatchSeed, WatchSeed] = [
  { trainNo: '99901', runDate: '2026-12-18', legIndex: 0, nextPollAt: '2026-12-18T10:00:00Z', watchUntil: '2026-12-19T06:00:00Z' },
  { trainNo: '99902', runDate: '2026-12-19', legIndex: 1, nextPollAt: '2026-12-18T22:00:00Z', watchUntil: '2026-12-19T14:00:00Z' },
];

beforeEach(() => ddb.reset());

describe('createTrip (AP1)', () => {
  it('writes trip, links, watch upserts and the capacity check in one transaction', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await db.createTrip(trip(), seeds, 300);
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items).toHaveLength(6);
    expect(items[0]!.Put).toMatchObject({ Item: { PK: 'TRIP#V1StGXR8_Z5jdHi6B-myT', SK: 'META', type: 'Trip' }, ConditionExpression: 'attribute_not_exists(PK)' });
    expect(items[1]!.Put!.Item).toMatchObject({ PK: 'TRAIN#99901#2026-12-18', SK: 'TRIP#V1StGXR8_Z5jdHi6B-myT', legIndex: 0 });
    expect(items[3]!.Update).toMatchObject({ Key: { PK: 'TRAIN#99901#2026-12-18', SK: 'WATCH' } });
    expect(items[3]!.Update!.UpdateExpression).toContain('ADD linkedTrips :one');
    expect(items[3]!.Update!.UpdateExpression).toContain(' nextPollAt = :np, GSI1SK = :np,'); // due now, even if someone else's plan says tomorrow
    expect(items[3]!.Update!.ExpressionAttributeValues![':exp']).toBe(epoch('2026-12-21T12:00:00Z')); // the watch outlives its trip
    expect(items[5]!.Update).toMatchObject({ Key: { PK: 'STATS', SK: 'ACTIVE_TRIPS' }, ExpressionAttributeValues: { ':max': 300 } });
  });

  it('uses replay watch keys for a replay trip so live and replay never mix', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await db.createTrip(trip({ mode: 'REPLAY', replay: { set: '2026-12-19-am', offsetSec: 86400 } }), seeds, 300);
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items[3]!.Update!.Key!.PK).toBe('TRAINR#2026-12-19-am#99901#2026-12-18');
  });

  it('turns a failed capacity check into CAPACITY_REACHED', async () => {
    const e = Object.assign(new Error('cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: [{ Code: 'None' }, { Code: 'None' }, { Code: 'None' }, { Code: 'None' }, { Code: 'None' }, { Code: 'ConditionalCheckFailed' }],
    });
    ddb.on(TransactWriteCommand).rejects(e);
    await expect(db.createTrip(trip(), seeds, 300)).rejects.toMatchObject({ code: 'CAPACITY_REACHED', status: 503 });
  });

  it('reports EXISTS when the trip id is already stored (idempotent retry)', async () => {
    const e = Object.assign(new Error('cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }, { Code: 'None' }, { Code: 'None' }, { Code: 'None' }, { Code: 'None' }],
    });
    ddb.on(TransactWriteCommand).rejects(e);
    expect(await db.createTrip(trip(), seeds, 300)).toBe('EXISTS');
  });
});

describe('reads filter expired items', () => {
  it('getTrip hides an expired trip (AP2)', async () => {
    ddb.on(GetCommand).resolves({ Item: trip({ expiresAt: epoch(NOW) - 1 }) });
    expect(await db.getTrip('V1StGXR8_Z5jdHi6B-myT', NOW)).toBeUndefined();
    ddb.on(GetCommand).resolves({ Item: trip() });
    expect((await db.getTrip('V1StGXR8_Z5jdHi6B-myT', NOW))?.tripId).toBe('V1StGXR8_Z5jdHi6B-myT');
  });

  it('getCache returns data only while fresh (AP12)', async () => {
    ddb.on(GetCommand).resolves({ Item: { data: { trainNo: '99901' }, fetchedAt: '2026-12-18T09:00:00Z', expiresAt: epoch(NOW) + 60 } });
    expect(await db.getCache('SCHED', '99901', NOW)).toEqual({ data: { trainNo: '99901' }, fetchedAt: '2026-12-18T09:00:00Z' });
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.Key).toEqual({ PK: 'SCHED#99901', SK: 'META' });
    ddb.on(GetCommand).resolves({ Item: { data: {}, fetchedAt: 'x', expiresAt: epoch(NOW) } });
    expect(await db.getCache('SCHED', '99901', NOW)).toBeUndefined();
  });

  it('putCache sets the TTL from now', async () => {
    ddb.on(PutCommand).resolves({});
    await db.putCache('BOARD', 'NDLS', { entries: [] }, 600, NOW);
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({ PK: 'BOARD#NDLS', SK: 'LIVE', expiresAt: epoch(NOW) + 600 });
  });
});

describe('watcher patterns', () => {
  it('finds due watches on GSI1 (AP4)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ PK: 'TRAIN#99901#2026-12-18' }] });
    expect(await db.dueWatches(NOW)).toHaveLength(1);
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({
      IndexName: 'GSI1', Limit: 50, ExpressionAttributeValues: { ':w': 'WATCH', ':now': NOW.toISOString() },
    });
  });

  it('reads the last 120 min of observations (AP6)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ observedAt: '2026-12-18T09:00:00Z', delayMin: 20, PK: 'x' }] });
    expect(await db.recentObs('TRAIN#99901#2026-12-18', NOW)).toEqual([{ observedAt: '2026-12-18T09:00:00Z', delayMin: 20 }]);
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input.ExpressionAttributeValues).toMatchObject({
      ':a': 'OBS#2026-12-18T08:00:00.000Z', ':b': 'OBS#2026-12-18T10:00:00.000Z',
    });
  });

  it('updates a trip only at the expected version (AP7)', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(await db.updateTrip('V1StGXR8_Z5jdHi6B-myT', 7, { candidateState: 'AT_RISK', candidateCount: 1 })).toBe(true);
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.ConditionExpression).toBe('#ver = :v');
    expect(input.ExpressionAttributeValues).toMatchObject({ ':v': 7, ':nv': 8, ':f0': 'AT_RISK', ':f1': 1 });
    ddb.on(UpdateCommand).rejects(condFail());
    expect(await db.updateTrip('V1StGXR8_Z5jdHi6B-myT', 7, { candidateCount: 2 })).toBe(false);
  });

  it('lets only one sender claim a state change (AP8)', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(await db.claimNotification('V1StGXR8_Z5jdHi6B-myT', 'AT_RISK', 9, 6)).toBe(true);
    ddb.on(UpdateCommand).rejects(condFail());
    expect(await db.claimNotification('V1StGXR8_Z5jdHi6B-myT', 'AT_RISK', 9, 6)).toBe(false);
  });

  it('lets only one sender claim the reminder for a deadline', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(await db.claimReminder('V1StGXR8_Z5jdHi6B-myT', '2026-12-18T18:30:00Z')).toBe(true);
    ddb.on(UpdateCommand).rejects(condFail());
    expect(await db.claimReminder('V1StGXR8_Z5jdHi6B-myT', '2026-12-18T18:30:00Z')).toBe(false);
  });

  it('finishing a watch removes it from the due index', async () => {
    ddb.on(UpdateCommand).resolves({});
    await db.updateWatch('TRAIN#99901#2026-12-18', 3, { nextPollAt: '2026-12-19T00:00:00Z', consecutiveErrors: 0, finish: true });
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.UpdateExpression).toContain('REMOVE GSI1PK, GSI1SK');
  });
});

describe('deleteTrip (AP9)', () => {
  it('deletes trip, email, push subs and links, and releases watches and the capacity slot', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ SK: 'PUSH#aaaa' }, { SK: 'PUSH#bbbb' }] });
    ddb.on(TransactWriteCommand).resolves({});
    await db.deleteTrip(trip());
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items.filter((i) => i.Delete).map((i) => i.Delete!.Key!.SK)).toEqual(['META', 'EMAIL', 'PUSH#aaaa', 'PUSH#bbbb', 'TRIP#V1StGXR8_Z5jdHi6B-myT', 'TRIP#V1StGXR8_Z5jdHi6B-myT']);
    expect(items.filter((i) => i.Update).map((i) => i.Update!.Key)).toEqual([
      { PK: 'TRAIN#99901#2026-12-18', SK: 'WATCH' }, { PK: 'TRAIN#99902#2026-12-19', SK: 'WATCH' }, { PK: 'STATS', SK: 'ACTIVE_TRIPS' },
    ]);
  });
});

describe('counters', () => {
  it('rate-limit hit returns the new count (AP10)', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 3 } });
    expect(await db.hitRateLimit('iphash', 'trips', 1797588000, 1797591660)).toBe(3);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.Key).toEqual({ PK: 'RL#iphash#trips#1797588000', SK: 'RL' });
  });

  it('counts upstream calls per month (AP11)', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 120 } });
    expect(await db.countUpstreamCall(NOW, 30000)).toBe(120);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.Key).toEqual({ PK: 'QUOTA#2026-12', SK: 'RAILRADAR' });
  });

  it('reads replay frames for one endpoint and key', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ observedAt: '2026-12-19T01:00:00Z', body: { data: 1 } }] });
    expect(await db.replayFrames('2026-12-19-am', 'live', '99901#2026-12-18')).toEqual([
      { endpoint: 'live', key: '99901#2026-12-18', observedAt: '2026-12-19T01:00:00Z', body: { data: 1 } },
    ]);
  });
});
