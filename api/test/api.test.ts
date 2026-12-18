import { describe, expect, it } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { route } from '../src/handlers/api';
import { fixedClock } from '../src/lib/clock';

const clock = fixedClock('2026-12-18T09:00:00Z');
const req = (method: string, path: string) =>
  ({ rawPath: path, requestContext: { http: { method, path } } }) as unknown as APIGatewayProxyEventV2;

describe('api router', () => {
  it('GET /health returns ok, version and time', async () => {
    const res = await route(req('GET', '/health'), clock);
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['content-type']).toBe('application/json');
    expect(JSON.parse(res.body as string)).toEqual({ ok: true, version: 'dev', time: '2026-12-18T09:00:00.000Z' });
  });

  it('unknown route uses the error envelope with 404', async () => {
    const res = await route(req('GET', '/nope'), clock);
    expect(res.statusCode).toBe(404);
    const body = JSON.parse(res.body as string);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(typeof body.error.message).toBe('string');
  });

  it('wrong method on a known path is also NOT_FOUND', async () => {
    const res = await route(req('POST', '/health'), clock);
    expect(res.statusCode).toBe(404);
  });

  it('a thrown error becomes INTERNAL 500 without leaking details', async () => {
    const boom = { now: () => { throw new Error('secret detail'); } };
    const res = await route(req('GET', '/health'), boom);
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret detail');
    expect(JSON.parse(res.body as string).error.code).toBe('INTERNAL');
  });
});
