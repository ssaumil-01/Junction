import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { ApiError } from '../lib/errors';
import { systemClock, type Clock } from '../lib/clock';

type Result = APIGatewayProxyStructuredResultV2;

const json = (statusCode: number, body: unknown): Result => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export async function route(event: APIGatewayProxyEventV2, clock: Clock): Promise<Result> {
  const { method } = event.requestContext.http;
  const path = event.rawPath;
  try {
    if (method === 'GET' && path === '/health') {
      return json(200, { ok: true, version: process.env.APP_VERSION ?? 'dev', time: clock.now().toISOString() });
    }
    throw new ApiError('NOT_FOUND');
  } catch (err) {
    const e = err instanceof ApiError ? err : new ApiError('INTERNAL');
    // Log only the code and path: never bodies, PNRs, emails or tokens.
    if (e.code === 'INTERNAL') console.error('INTERNAL', method, path, (err as Error)?.name);
    return json(e.status, { error: { code: e.code, message: e.message, hint: e.hint, details: e.details } });
  }
}

export const handler = (event: APIGatewayProxyEventV2): Promise<Result> => route(event, systemClock);
