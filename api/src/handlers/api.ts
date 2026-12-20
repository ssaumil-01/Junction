import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { ApiError } from '../lib/errors';
import { liveDeps, type Deps } from '../lib/context';
import { checkRateLimit, ipHash, type Bucket } from '../lib/ratelimit';
import { previewConnection, type PreviewRequest } from '../core/preview';
import { buildTrip, tripView, type TripChoices } from '../core/trip';
import { derivedId, hashToken, IDEMPOTENCY_KEY, newOwnerToken, newTripId, TRIP_ID, tokenMatches } from '../lib/tokens';
import { UpstreamError, type TrainSchedule } from '../providers/types';
import { minutesBetween } from '../core/runDate';
import { changeTrip, refreshTrip } from './watcher';
import { sendToTrip, watchNotice } from '../lib/notify';
import { findPlanB } from '../lib/planB';
import { forTrip } from '../lib/replay';

type Result = APIGatewayProxyStructuredResultV2;

const json = (statusCode: number, body: unknown): Result => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const SCHEDULE_TTL_SEC = 7 * 86_400; // TRD §5: schedules cached 7 days

/** Upstream failures the user can act on become their own codes; everything else is "try again". */
function upstream(e: unknown, notFound: ApiError): never {
  if (e instanceof UpstreamError) throw e.status === 404 ? notFound : new ApiError('UPSTREAM_UNAVAILABLE');
  throw e;
}

const TRAIN_NO = /^\d{5}$/;
const PNR = /^\d{10}$/;
const STATION = /^[A-Z]{1,5}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function limitIp(event: APIGatewayProxyEventV2, d: Deps, bucket: Bucket): Promise<void> {
  const now = d.clock.now();
  await checkRateLimit(d.db, ipHash(event.requestContext.http.sourceIp, await d.salt(), now), bucket, now);
}

/** JSON body as an object, or VALIDATION. Never echoes the body back or logs it. */
function readBody(event: APIGatewayProxyEventV2): Record<string, unknown> {
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
    if (raw.length > 4096) throw new Error('too big');
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new ApiError('VALIDATION');
}

function field(obj: unknown, key: string, re: RegExp, path: string): string {
  const v = (obj as Record<string, unknown> | undefined)?.[key];
  if (typeof v !== 'string' || !re.test(v)) {
    throw re === TRAIN_NO ? new ApiError('INVALID_TRAIN_NO', undefined, undefined, { field: path }) : new ApiError('VALIDATION', undefined, undefined, { field: path });
  }
  return v;
}

function previewRequest(b: Record<string, unknown>): PreviewRequest {
  return {
    leg1: { trainNo: field(b.leg1, 'trainNo', TRAIN_NO, 'leg1.trainNo'), boardStn: field(b.leg1, 'boardStn', STATION, 'leg1.boardStn'), boardDate: field(b.leg1, 'boardDate', DATE, 'leg1.boardDate') },
    leg2: { trainNo: field(b.leg2, 'trainNo', TRAIN_NO, 'leg2.trainNo'), alightStn: field(b.leg2, 'alightStn', STATION, 'leg2.alightStn') },
  };
}

async function preview(event: APIGatewayProxyEventV2, d: Deps) {
  const req = previewRequest(readBody(event));
  await limitIp(event, d, 'trains');
  const [t1, t2] = await Promise.all([schedule(req.leg1.trainNo, d), schedule(req.leg2.trainNo, d)]);
  return previewConnection(req, t1, t2);
}

function choice<T>(b: Record<string, unknown>, key: string, allowed: readonly T[], fallback: T): T {
  const v = b[key] ?? fallback;
  if (!allowed.includes(v as T)) throw new ApiError('VALIDATION', undefined, undefined, { field: key });
  return v as T;
}

const readChoices = (b: Record<string, unknown>): TripChoices => ({
  extraBufferMin: choice(b, 'extraBufferMin', [0, 15, 30] as const, 0),
  linkedPnr: choice(b, 'linkedPnr', ['YES', 'NO', 'UNSURE'] as const, 'UNSURE'),
  ticketStatus2: choice(b, 'ticketStatus2', ['CONFIRMED', 'RAC_WL', 'UNSURE'] as const, 'CONFIRMED'),
  lang: choice(b, 'lang', ['en', 'hi'] as const, 'en'),
});

const appUrl = () => process.env.PUBLIC_APP_URL ?? 'http://localhost:5173';

/** POST /trips (BACKEND_SCHEMA §3.6). The server re-runs the preview; client times are never trusted. */
async function createTrip(event: APIGatewayProxyEventV2, d: Deps): Promise<Result> {
  const b = readBody(event);
  const req = previewRequest(b);
  const optionId = typeof b.optionId === 'string' ? b.optionId : '';
  const choices = readChoices(b);
  const idemKey = event.headers?.['idempotency-key'];
  if (idemKey !== undefined && !IDEMPOTENCY_KEY.test(idemKey)) throw new ApiError('VALIDATION', undefined, undefined, { field: 'Idempotency-Key' });
  await limitIp(event, d, 'trips');
  const [t1, t2] = await Promise.all([schedule(req.leg1.trainNo, d), schedule(req.leg2.trainNo, d)]);
  const option = previewConnection(req, t1, t2).options.find((o) => o.optionId === optionId);
  if (!option) throw new ApiError('VALIDATION', 'Please choose where you change trains again.', undefined, { field: 'optionId' });

  // With an Idempotency-Key, a retried create gets the same trip and token back (nothing extra stored).
  const salt = idemKey ? await d.salt() : '';
  const tripId = idemKey ? derivedId(salt, 'trip', idemKey, 21) : newTripId();
  const ownerToken = idemKey ? derivedId(salt, 'owner', idemKey, 32) : newOwnerToken();
  const now = d.clock.now();
  const built = buildTrip({ req, option, t1, t2, choices, tripId, ownerTokenHash: hashToken(ownerToken), now });
  const result = await d.db.createTrip(built.trip, built.watches, Number(process.env.MAX_ACTIVE_TRIPS ?? 300));
  const trip = result === 'EXISTS' ? await d.db.getTrip(tripId, now) : built.trip;
  if (!trip) throw new ApiError('TRIP_NOT_FOUND');
  return json(result === 'EXISTS' ? 200 : 201, {
    tripId,
    ownerToken,
    ownerUrl: `${appUrl()}/t/${tripId}#k=${ownerToken}`,
    familyUrl: `${appUrl()}/t/${tripId}`,
    trip: tripView(trip, { isOwner: true, now, alerts: { push: false, email: false } }),
  });
}

/** A stored trip, whether the caller holds its owner token, and the deps to read it with (`td`: recorded data for a replay). */
async function loadTrip(id: string, event: APIGatewayProxyEventV2, d: Deps) {
  if (!TRIP_ID.test(id)) throw new ApiError('TRIP_NOT_FOUND');
  const trip = await d.db.getTrip(id, d.clock.now());
  if (!trip) throw new ApiError('TRIP_NOT_FOUND');
  return { trip, td: forTrip(d, trip.replay), isOwner: tokenMatches(event.headers?.['x-owner-token'], trip.ownerTokenHash) };
}

async function getTripView(id: string, event: APIGatewayProxyEventV2, d: Deps) {
  const { trip, isOwner, td } = await loadTrip(id, event, d);
  const now = td.clock.now();
  if (!isOwner) return tripView(trip, { isOwner, now });
  const [push, email] = await Promise.all([d.db.listPush(id), d.db.getEmail(id, now)]);
  return tripView(trip, { isOwner, now, alerts: { push: push.length > 0, email: !!email } });
}

const FRESH_MIN = 5;

/** POST /trips/{id}/refresh (BACKEND_SCHEMA §3.12): the page calls this when our last check is 5 min old or more. Anyone with the link may. */
async function refresh(id: string, event: APIGatewayProxyEventV2, d: Deps) {
  const { trip, td } = await loadTrip(id, event, d);
  const now = td.clock.now();
  const s = trip.status;
  const over = !s || ['DONE', 'MISSED', 'CANCELLED'].includes(s.state);
  const first = s?.unchecked && trip.mode === 'LIVE'; // a replay waits for the watcher, so its first alert can reach a locked phone
  if (!over && (first || minutesBetween(s.computedAt, now.toISOString()) >= FRESH_MIN)) {
    await checkRateLimit(d.db, id, 'refresh', d.clock.now()); // upstream down: don't hammer it
    await refreshTrip(td, trip).catch((e) => upstream(e, new ApiError('UPSTREAM_UNAVAILABLE')));
  }
  return getTripView(id, event, d);
}

/** GET /trips/{id}/plan-b (BACKEND_SCHEMA §3.13). Anyone with the link may. catchUp is task 4.11. */
async function planB(id: string, event: APIGatewayProxyEventV2, d: Deps) {
  const { trip, td } = await loadTrip(id, event, d);
  await limitIp(event, d, 'trains');
  return { alternatives: await findPlanB(td, trip).catch((e) => upstream(e, new ApiError('UPSTREAM_UNAVAILABLE'))), catchUp: [] };
}

/** PATCH /trips/{id} (BACKEND_SCHEMA §3.8), owner only: any of the answers given when the trip was made. */
async function patchTrip(id: string, event: APIGatewayProxyEventV2, d: Deps) {
  const b = readBody(event);
  const { isOwner, td } = await loadTrip(id, event, d);
  if (!isOwner) throw new ApiError('UNAUTHORIZED');
  const all = readChoices(b);
  const changes = Object.fromEntries(Object.entries(all).filter(([k]) => b[k] !== undefined));
  if (!Object.keys(changes).length) throw new ApiError('VALIDATION');
  if (!(await changeTrip(td, id, changes))) throw new ApiError('INTERNAL');
  return getTripView(id, event, d);
}

async function deleteTrip(id: string, event: APIGatewayProxyEventV2, d: Deps): Promise<Result> {
  const { trip, isOwner } = await loadTrip(id, event, d);
  if (!isOwner) throw new ApiError('UNAUTHORIZED');
  await d.db.deleteTrip(trip);
  return { statusCode: 204 };
}

// Only real browser push services: the watcher POSTs to this URL, so it must not point anywhere else.
const PUSH_ENDPOINT = /^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|mozilla\.com|push\.apple\.com|notify\.windows\.com)\/\S{1,900}$/;
const PUSH_KEY = /^[A-Za-z0-9_-]{16,200}={0,2}$/;
const MAX_PUSH_PER_TRIP = 2; // TRD §6

/** POST/DELETE /trips/{id}/push (BACKEND_SCHEMA §3.9–3.10), owner only. */
async function push(id: string, event: APIGatewayProxyEventV2, d: Deps, add: boolean): Promise<Result> {
  const b = readBody(event);
  const { trip, isOwner } = await loadTrip(id, event, d);
  if (!isOwner) throw new ApiError('UNAUTHORIZED');
  const endpoint = field(b, 'endpoint', PUSH_ENDPOINT, 'endpoint');
  const idHash = hashToken(endpoint).slice(0, 16);
  if (!add) {
    await d.db.deletePush(id, idHash);
    return { statusCode: 204 };
  }
  const p256dh = field(b.keys, 'p256dh', PUSH_KEY, 'keys.p256dh');
  const auth = field(b.keys, 'auth', PUSH_KEY, 'keys.auth');
  const existing = await d.db.listPush(id);
  const known = existing.some((p) => p.SK === `PUSH#${idHash}`);
  if (!known && existing.length >= MAX_PUSH_PER_TRIP) throw new ApiError('LIMIT_REACHED');
  await d.db.putPush(id, idHash, { endpoint, p256dh, auth, createdAt: d.clock.now().toISOString() }, trip.expiresAt);
  // A first alert straight away, so the owner sees that alerts reach this phone. Failure is logged, never fatal.
  if (!known && trip.status) await sendToTrip(d, trip, watchNotice(trip), idHash);
  return { statusCode: 201 };
}

// One plain address: no spaces, commas or line breaks, so one request can never reach several people.
const EMAIL = /^[^\s@<>()",;:\\]{1,64}@(?=.{4,189}$)[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** POST/DELETE /trips/{id}/email (BACKEND_SCHEMA §3.11), owner only. The address is saved only once a first email went out. */
async function email(id: string, event: APIGatewayProxyEventV2, d: Deps, add: boolean): Promise<Result> {
  const { trip, isOwner } = await loadTrip(id, event, d);
  if (!isOwner) throw new ApiError('UNAUTHORIZED');
  if (!add) {
    await d.db.deleteEmail(id);
    return { statusCode: 204 };
  }
  const to = field(readBody(event), 'email', EMAIL, 'email');
  await limitIp(event, d, 'email');
  try {
    // shortcut: no "confirm your address" link, fine while SES's sandbox only reaches verified addresses; add one before leaving the sandbox.
    await d.email(to, watchNotice(trip));
  } catch (e) {
    const name = (e as Error)?.name;
    console.error('email failed', name); // SES puts the address in the message: name only
    throw new ApiError(name === 'MessageRejected' ? 'EMAIL_NOT_ALLOWED' : 'INTERNAL');
  }
  await d.db.putEmail(id, to, d.clock.now(), trip.expiresAt);
  return { statusCode: 201 };
}

async function getTrain(trainNo: string, event: APIGatewayProxyEventV2, d: Deps): Promise<TrainSchedule> {
  if (!TRAIN_NO.test(trainNo)) throw new ApiError('INVALID_TRAIN_NO');
  await limitIp(event, d, 'trains');
  return schedule(trainNo, d);
}

/** Schedule from cache, else upstream (then cached for 7 days). */
async function schedule(trainNo: string, d: Deps): Promise<TrainSchedule> {
  const now = d.clock.now();
  const hit = await d.db.getCache<TrainSchedule>('SCHED', trainNo, now);
  if (hit) return hit.data;
  const s = await d.provider
    .getSchedule(trainNo)
    .catch((e) => upstream(e, new ApiError('TRAIN_NOT_FOUND', `We couldn't find train ${trainNo}.`, 'Check the number on your ticket.')));
  await d.db.putCache('SCHED', trainNo, s, SCHEDULE_TTL_SEC, now);
  return s;
}

/** POST /pnr/lookup (BACKEND_SCHEMA §3.4): fills the setup form. The number is never stored or logged. */
async function lookupPnr(event: APIGatewayProxyEventV2, d: Deps) {
  const { pnr } = readBody(event);
  if (typeof pnr !== 'string' || !PNR.test(pnr)) throw new ApiError('INVALID_PNR');
  await limitIp(event, d, 'pnr');
  const gone = new ApiError('PNR_NOT_FOUND');
  if (!d.provider.lookupPnr) throw gone;
  return await d.provider.lookupPnr(pnr).catch((e) => {
    if (e instanceof UpstreamError && e.status === 400) throw gone; // ten digits, but not a real PNR
    return upstream(e, gone);
  });
}

export async function route(event: APIGatewayProxyEventV2, d: Deps): Promise<Result> {
  const { method } = event.requestContext.http;
  const path = event.rawPath;
  // The catch-all route sends preflights here too; a non-2xx answer makes browsers block every POST and DELETE.
  if (method === 'OPTIONS') return { statusCode: 204 };
  try {
    if (method === 'GET' && path === '/health') {
      return json(200, { ok: true, version: process.env.APP_VERSION ?? 'dev', time: d.clock.now().toISOString() });
    }
    if (method === 'POST' && path === '/pnr/lookup') return json(200, await lookupPnr(event, d));
    if (method === 'GET' && path === '/config/public') {
      return json(200, { vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? '', provider: process.env.PROVIDER ?? 'railradar', replay: process.env.PROVIDER === 'replay' });
    }
    const train = method === 'GET' ? /^\/trains\/([^/]+)$/.exec(path) : null;
    if (train) return json(200, await getTrain(decodeURIComponent(train[1]!), event, d));
    if (method === 'POST' && path === '/connections/preview') return json(200, await preview(event, d));
    if (method === 'POST' && path === '/trips') return await createTrip(event, d);
    const trip = /^\/trips\/([^/]+)$/.exec(path);
    if (trip && method === 'GET') return json(200, await getTripView(trip[1]!, event, d));
    if (trip && method === 'PATCH') return json(200, await patchTrip(trip[1]!, event, d));
    if (trip && method === 'DELETE') return await deleteTrip(trip[1]!, event, d);
    const sub = /^\/trips\/([^/]+)\/push$/.exec(path);
    if (sub && (method === 'POST' || method === 'DELETE')) return await push(sub[1]!, event, d, method === 'POST');
    const fresh = method === 'POST' ? /^\/trips\/([^/]+)\/refresh$/.exec(path) : null;
    if (fresh) return json(200, await refresh(fresh[1]!, event, d));
    const later = method === 'GET' ? /^\/trips\/([^/]+)\/plan-b$/.exec(path) : null;
    if (later) return json(200, await planB(later[1]!, event, d));
    const mail = /^\/trips\/([^/]+)\/email$/.exec(path);
    if (mail && (method === 'POST' || method === 'DELETE')) return await email(mail[1]!, event, d, method === 'POST');
    throw new ApiError('NOT_FOUND');
  } catch (err) {
    const e = err instanceof ApiError ? err : new ApiError('INTERNAL');
    // Log only the code and path: never bodies, PNRs, emails or tokens.
    if (e.code === 'INTERNAL') console.error('INTERNAL', method, path, (err as Error)?.name, (err as Error)?.message?.slice(0, 120));
    return json(e.status, { error: { code: e.code, message: e.message, hint: e.hint, details: e.details } });
  }
}

export const handler = (event: APIGatewayProxyEventV2): Promise<Result> => route(event, liveDeps());
