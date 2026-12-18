import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { ApiError } from '../lib/errors';
import { liveDeps, type Deps } from '../lib/context';
import { checkRateLimit, ipHash, type Bucket } from '../lib/ratelimit';
import { previewConnection, type PreviewRequest } from '../core/preview';
import { UpstreamError, type TrainSchedule } from '../providers/types';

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

async function preview(event: APIGatewayProxyEventV2, d: Deps) {
  const b = readBody(event);
  const req: PreviewRequest = {
    leg1: { trainNo: field(b.leg1, 'trainNo', TRAIN_NO, 'leg1.trainNo'), boardStn: field(b.leg1, 'boardStn', STATION, 'leg1.boardStn'), boardDate: field(b.leg1, 'boardDate', DATE, 'leg1.boardDate') },
    leg2: { trainNo: field(b.leg2, 'trainNo', TRAIN_NO, 'leg2.trainNo'), alightStn: field(b.leg2, 'alightStn', STATION, 'leg2.alightStn') },
  };
  await limitIp(event, d, 'trains');
  const [t1, t2] = await Promise.all([schedule(req.leg1.trainNo, d), schedule(req.leg2.trainNo, d)]);
  return previewConnection(req, t1, t2);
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

export async function route(event: APIGatewayProxyEventV2, d: Deps): Promise<Result> {
  const { method } = event.requestContext.http;
  const path = event.rawPath;
  try {
    if (method === 'GET' && path === '/health') {
      return json(200, { ok: true, version: process.env.APP_VERSION ?? 'dev', time: d.clock.now().toISOString() });
    }
    const train = method === 'GET' ? /^\/trains\/([^/]+)$/.exec(path) : null;
    if (train) return json(200, await getTrain(decodeURIComponent(train[1]!), event, d));
    if (method === 'POST' && path === '/connections/preview') return json(200, await preview(event, d));
    throw new ApiError('NOT_FOUND');
  } catch (err) {
    const e = err instanceof ApiError ? err : new ApiError('INTERNAL');
    // Log only the code and path: never bodies, PNRs, emails or tokens.
    if (e.code === 'INTERNAL') console.error('INTERNAL', method, path, (err as Error)?.name, (err as Error)?.message?.slice(0, 120));
    return json(e.status, { error: { code: e.code, message: e.message, hint: e.hint, details: e.details } });
  }
}

export const handler = (event: APIGatewayProxyEventV2): Promise<Result> => route(event, liveDeps());
