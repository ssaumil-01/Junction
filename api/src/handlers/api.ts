import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { ApiError } from '../lib/errors';
import { liveDeps, type Deps } from '../lib/context';
import { checkRateLimit, ipHash } from '../lib/ratelimit';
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

async function getTrain(trainNo: string, event: APIGatewayProxyEventV2, d: Deps): Promise<TrainSchedule> {
  if (!/^\d{5}$/.test(trainNo)) throw new ApiError('INVALID_TRAIN_NO');
  const now = d.clock.now();
  await checkRateLimit(d.db, ipHash(event.requestContext.http.sourceIp, await d.salt(), now), 'trains', now);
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
    throw new ApiError('NOT_FOUND');
  } catch (err) {
    const e = err instanceof ApiError ? err : new ApiError('INTERNAL');
    // Log only the code and path: never bodies, PNRs, emails or tokens.
    if (e.code === 'INTERNAL') console.error('INTERNAL', method, path, (err as Error)?.name, (err as Error)?.message?.slice(0, 120));
    return json(e.status, { error: { code: e.code, message: e.message, hint: e.hint, details: e.details } });
  }
}

export const handler = (event: APIGatewayProxyEventV2): Promise<Result> => route(event, liveDeps());
