// Replays a journey the watcher really recorded (BACKEND_SCHEMA §1.2). Readings are copied as they are, never made up.
//   npm run replay -- save <tripId>                 copies a finished trip and its readings to fixtures/recordings/<set>.json (git-ignored)
//   npm run replay -- <set> <start, UTC ISO>        starts a replay trip whose clock begins at <start> now
import { readFileSync, writeFileSync } from 'node:fs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { evaluateRisk } from '../api/src/core/risk';
import { Db, trainPk, type TripItem } from '../api/src/lib/db';
import { hashToken, newOwnerToken, newTripId } from '../api/src/lib/tokens';
import type { IsoUtc, LiveStatus } from '../api/src/providers/types';

const TABLE = 'cnj-main';
const APP = 'https://junction.amplify.app';
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-south-1' }), { marshallOptions: { removeUndefinedValues: true } });
const db = new Db(TABLE, doc);
const file = (set: string) => `fixtures/recordings/${set}.json`;
const key = (l: { trainNo: string; runDate: string }) => `${l.trainNo}#${l.runDate}`;
type Reading = { key: string; observedAt: IsoUtc; reading: Partial<LiveStatus> };
type Saved = { trip: Omit<TripItem, 'ownerTokenHash'>; readings: Reading[] };

async function save(tripId: string) {
  const trip = await db.getTrip(tripId, new Date());
  if (!trip) throw new Error('no such trip');
  const readings = (await Promise.all(trip.legs.map(async (l) => {
    const r = await doc.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)', ExpressionAttributeValues: { ':pk': trainPk(l.trainNo, l.runDate), ':p': 'OBS#' } }));
    return (r.Items ?? []).map((i): Reading => ({ key: key(l), observedAt: i.observedAt, reading: i.live ?? { state: i.status, delayMin: i.delayMin, lastStn: i.lastStn } }));
  }))).flat();
  const { ownerTokenHash: _, ...rest } = trip;
  const set = `${trip.legs[1].runDate}-${trip.legs[0].trainNo}-${trip.legs[1].trainNo}`;
  writeFileSync(file(set), JSON.stringify({ trip: rest, readings } satisfies Saved, null, 1));
  console.log(`saved ${readings.length} readings to ${file(set)}`);
}

async function start(name: string, startAt: string) {
  const { trip: old, readings } = JSON.parse(readFileSync(file(name), 'utf8')) as Saved;
  const now = new Date();
  const offsetSec = Math.round((now.getTime() - Date.parse(startAt)) / 1000);
  if (!(offsetSec > 0)) throw new Error('start must be a past UTC time like 2026-12-19T00:50:00Z');
  const set = `${name}-${now.getTime().toString(36)}`; // a set of its own per replay, so two never share a watch
  const expiresAt = Math.floor(now.getTime() / 1000) + 14 * 86_400;
  await Promise.all(readings.map((r) => doc.send(new PutCommand({ TableName: TABLE, Item: { PK: `REPLAY#${set}`, SK: `live#${r.key}#${r.observedAt}`, type: 'ReplayFrame', observedAt: r.observedAt, body: { reading: r.reading }, expiresAt } }))));

  const [l1, l2] = old.legs;
  const ch = old.change as { arriveStn: string; departStn: string; baseTransferMin: number };
  const computedAt = new Date(startAt).toISOString();
  const status = evaluateRisk({
    now: computedAt, boardStn: String(l1.boardStn), arriveStn: ch.arriveStn, departStn: ch.departStn, toStn: String(l2.toStn), a1s: String(l1.schedArrChange), d2s: String(l2.schedDepChange),
    requiredTransferMin: ch.baseTransferMin + old.extraBufferMin, leg1Stops: l1.stops as string[], leg2Stops: l2.stops as string[],
  });
  const token = newOwnerToken();
  const trip: TripItem = {
    tripId: newTripId(), ownerTokenHash: hashToken(token), version: 1, lang: old.lang, mode: 'REPLAY', replay: { set, offsetSec }, createdAt: now.toISOString(),
    legs: old.legs, change: old.change, names: old.names, extraBufferMin: old.extraBufferMin, linkedPnr: old.linkedPnr, ticketStatus2: old.ticketStatus2,
    status: { ...status, computedAt, unchecked: true }, candidateState: status.state, candidateCount: 0, notifyCount: 0, tripEndsAt: old.tripEndsAt, expiresAt: Math.floor(now.getTime() / 1000) + 2 * 86_400,
  };
  const watchUntil = new Date(Date.parse(old.tripEndsAt) + 12 * 3600_000).toISOString();
  const seed = (l: TripItem['legs'][0], legIndex: 0 | 1) => ({ trainNo: l.trainNo, runDate: l.runDate, legIndex, nextPollAt: now.toISOString(), watchUntil });
  await db.createTrip(trip, [seed(l1, 0), seed(l2, 1)], 300);
  console.log(`${APP}/t/${trip.tripId}#k=${token}`);
}

const [a, b] = process.argv.slice(2);
if (!a || !b) throw new Error('usage: npm run replay -- save <tripId> | <set> <start UTC ISO>');
await (a === 'save' ? save(b) : start(a, b));
