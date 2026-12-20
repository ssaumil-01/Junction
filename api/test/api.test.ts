import { describe, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { route } from '../src/handlers/api';
import { fixedClock, type Clock } from '../src/lib/clock';
import type { Deps } from '../src/lib/context';
import type { TripItem } from '../src/lib/db';
import { FakeProvider } from '../src/providers/fake';
import { UpstreamError, type TrainDataProvider, type TrainSchedule } from '../src/providers/types';

const clock = fixedClock('2026-12-18T09:00:00Z');
const req = (method: string, path: string, ip = '203.0.113.7') =>
  ({ rawPath: path, requestContext: { http: { method, path, sourceIp: ip } } }) as unknown as APIGatewayProxyEventV2;
const body = (res: { body?: string }) => JSON.parse(res.body as string);

const schedule: TrainSchedule = {
  trainNo: '99931', trainName: 'Test Express', runDays: ['SAT'],
  stops: [
    { code: 'NDLS', name: 'New Delhi', day: 1, arr: null, dep: '21:15', distanceKm: 0 },
    { code: 'LKO', name: 'Lucknow', day: 2, arr: '06:30', dep: null, distanceKm: 512 },
  ],
};

function deps(over: { provider?: TrainDataProvider; clock?: Clock; rlCount?: number } = {}) {
  const cache = new Map<string, unknown>();
  const trips = new Map<string, TripItem>();
  const puts: unknown[][] = [];
  const rlKeys: string[] = [];
  const sent: { title: string }[] = [];
  const emails = new Map<string, string>();
  const mailed: [string, string][] = [];
  const pushes = new Map<string, { SK: string; endpoint: string; p256dh: string; auth: string; createdAt: string }>();
  const d: Deps = {
    clock: over.clock ?? clock,
    provider: over.provider ?? new FakeProvider({ schedules: { '99931': schedule } }, clock),
    salt: async () => 'test-salt',
    async push(_sub, payload) {
      sent.push(JSON.parse(payload));
    },
    async email(to, n) {
      mailed.push([to, n.title]);
    },
    db: {
      async getCache<T>(kind: string, key: string) {
        const v = cache.get(`${kind}#${key}`);
        return v === undefined ? undefined : { data: v as T, fetchedAt: '2026-12-18T08:00:00Z' };
      },
      async putCache(kind, key, data, ttlSec) {
        puts.push([kind, key, ttlSec]);
        cache.set(`${kind}#${key}`, data);
      },
      async hitRateLimit(key) {
        rlKeys.push(key);
        return over.rlCount ?? 1;
      },
      async createTrip(trip) {
        if (trips.has(trip.tripId)) return 'EXISTS';
        trips.set(trip.tripId, trip);
        return 'CREATED';
      },
      async getTrip(id) {
        return trips.get(id);
      },
      async deleteTrip(trip) {
        trips.delete(trip.tripId);
      },
      async listPush(id) {
        return [...pushes.entries()].filter(([k]) => k.startsWith(`${id}|`)).map(([, v]) => v);
      },
      async putPush(id, idHash, sub) {
        pushes.set(`${id}|${idHash}`, { SK: `PUSH#${idHash}`, ...sub });
      },
      async deletePush(id, idHash) {
        pushes.delete(`${id}|${idHash}`);
      },
      async getEmail(id) {
        const email = emails.get(id);
        return email ? { email } : undefined;
      },
      async putEmail(id, email) {
        emails.set(id, email);
      },
      async deleteEmail(id) {
        emails.delete(id);
      },
      async getWatch(pk) {
        const [, trainNo, runDate] = pk.split('#') as [string, string, string];
        return { PK: pk, trainNo, runDate, version: 1, active: true, nextPollAt: '', linkedTrips: 1, watchUntil: '', expiresAt: 0 };
      },
      async updateWatch() {
        return true;
      },
      async updateTrip(id, version, fields) {
        trips.set(id, { ...trips.get(id)!, ...fields, version: version + 1 });
        return true;
      },
      async putObs() {},
      async replayFrames() { return []; },
      async recentObs() {
        return [];
      },
      async claimNotification() {
        return false;
      },
      async claimReminder() {
        return false;
      },
    },
  };
  return { d, puts, rlKeys, trips, pushes, sent, emails, mailed };
}

describe('api router', () => {
  it('GET /health returns ok, version and time', async () => {
    const res = await route(req('GET', '/health'), deps().d);
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['content-type']).toBe('application/json');
    expect(body(res)).toEqual({ ok: true, version: 'dev', time: '2026-12-18T09:00:00.000Z' });
  });

  it('GET /config/public gives the VAPID public key and provider', async () => {
    process.env.VAPID_PUBLIC_KEY = 'BTestKey';
    const res = await route(req('GET', '/config/public'), deps().d);
    delete process.env.VAPID_PUBLIC_KEY;
    expect(body(res)).toEqual({ vapidPublicKey: 'BTestKey', provider: 'railradar', replay: false });
  });

  it('unknown route uses the error envelope with 404', async () => {
    const res = await route(req('GET', '/nope'), deps().d);
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe('NOT_FOUND');
    expect(typeof body(res).error.message).toBe('string');
  });

  it('answers the browser CORS preflight with 204 on any path (API Gateway adds the CORS headers)', async () => {
    expect((await route(req('OPTIONS', '/connections/preview'), deps().d)).statusCode).toBe(204);
    expect((await route(req('OPTIONS', '/trips/abc'), deps().d)).statusCode).toBe(204);
  });

  it('wrong method on a known path is also NOT_FOUND', async () => {
    expect((await route(req('POST', '/health'), deps().d)).statusCode).toBe(404);
  });

  it('a thrown error becomes INTERNAL 500 without leaking details', async () => {
    const boom = { now: () => { throw new Error('secret detail'); } };
    const res = await route(req('GET', '/health'), deps({ clock: boom }).d);
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret detail');
    expect(body(res).error.code).toBe('INTERNAL');
  });
});

describe('GET /trains/{trainNo}', () => {
  it('returns the schedule and caches it for 7 days', async () => {
    const { d, puts } = deps();
    const res = await route(req('GET', '/trains/99931'), d);
    expect(res.statusCode).toBe(200);
    expect(body(res)).toEqual(schedule);
    expect(puts).toEqual([['SCHED', '99931', 7 * 86400]]);
  });

  it('serves the second request from the cache', async () => {
    const provider = new FakeProvider({ schedules: { '99931': schedule } }, clock);
    const { d } = deps({ provider });
    await route(req('GET', '/trains/99931'), d);
    const res = await route(req('GET', '/trains/99931'), d);
    expect(body(res).trainName).toBe('Test Express');
    expect(provider.calls).toEqual(['schedule:99931']);
  });

  it.each(['123', '12a45', '123456'])('rejects %s with INVALID_TRAIN_NO', async (no) => {
    const res = await route(req('GET', `/trains/${no}`), deps().d);
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe('INVALID_TRAIN_NO');
  });

  it('answers TRAIN_NOT_FOUND for an unknown train', async () => {
    const res = await route(req('GET', '/trains/11111'), deps().d);
    expect(res.statusCode).toBe(404);
    expect(body(res).error).toMatchObject({ code: 'TRAIN_NOT_FOUND', message: "We couldn't find train 11111." });
  });

  it.each([0, 429, 500])('maps upstream %i to UPSTREAM_UNAVAILABLE', async (status) => {
    const provider = { getSchedule: async () => { throw new UpstreamError(status, 'x'); } } as unknown as TrainDataProvider;
    const res = await route(req('GET', '/trains/99931'), deps({ provider }).d);
    expect(res.statusCode).toBe(503);
    expect(body(res).error.code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('rate-limits per hashed IP, 60 a minute', async () => {
    const { d, rlKeys } = deps({ rlCount: 61 });
    const res = await route(req('GET', '/trains/99931'), d);
    expect(res.statusCode).toBe(429);
    expect(body(res).error.code).toBe('RATE_LIMITED');
    expect(rlKeys[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(rlKeys[0]).not.toContain('203.0.113.7');
  });
});

describe('POST /pnr/lookup', () => {
  const ask = (pnr: unknown, over: object = {}) => route({ ...req('POST', '/pnr/lookup'), body: JSON.stringify({ pnr }) } as never, deps(over).d);
  const failing = (status: number) => ({ provider: { lookupPnr: async () => Promise.reject(new UpstreamError(status, 'x')) } as unknown as TrainDataProvider });
  it('answers with the ticket, and says what is wrong in the app\'s own codes', async () => {
    const info = { trainNo: '99931', boardStn: 'AAA', toStn: 'BBB', journeyDate: '2026-12-21', ticketStatus: 'CONFIRMED' };
    expect(body(await ask('0000000000', { provider: { lookupPnr: async () => info } as unknown as TrainDataProvider }))).toEqual(info);
    for (const bad of ['123', 'abcdefghij', 1234567890, undefined]) expect(body(await ask(bad)).error.code).toBe('INVALID_PNR');
    expect(body(await ask('0000000000', failing(404))).error.code).toBe('PNR_NOT_FOUND');
    expect(body(await ask('0000000000', failing(400))).error.code).toBe('PNR_NOT_FOUND');
    expect(body(await ask('0000000000', failing(503))).error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(body(await ask('0000000000', { rlCount: 11 })).error.code).toBe('RATE_LIMITED');
  });
});

describe('POST /connections/preview', () => {
  const t2: TrainSchedule = {
    trainNo: '99932', trainName: 'Test Two', runDays: ['SUN'],
    stops: [
      { code: 'LKO', name: 'Lucknow', day: 1, arr: null, dep: '09:00', distanceKm: 0 },
      { code: 'GKP', name: 'Gorakhpur', day: 1, arr: '14:00', dep: null, distanceKm: 270 },
    ],
  };
  const provider = () => new FakeProvider({ schedules: { '99931': schedule, '99932': t2 } }, clock);
  const post = (b: unknown) => ({ ...req('POST', '/connections/preview'), body: typeof b === 'string' ? b : JSON.stringify(b) }) as unknown as APIGatewayProxyEventV2;
  const ok = { leg1: { trainNo: '99931', boardStn: 'NDLS', boardDate: '2026-12-19' }, leg2: { trainNo: '99932', alightStn: 'GKP' } };

  it('returns change options for a real pair of schedules', async () => {
    const res = await route(post(ok), deps({ provider: provider() }).d);
    expect(res.statusCode).toBe(200);
    expect(body(res).options[0]).toMatchObject({ optionId: 'LKO>LKO', sameStation: true, leg1RunDate: '2026-12-19', leg2RunDate: '2026-12-20', schedSlackMin: 125 });
  });

  it.each([['not json'], ['[]'], ['']])('rejects a bad body %j with VALIDATION', async (b) => {
    const res = await route(post(b), deps().d);
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe('VALIDATION');
  });

  it('names the bad field', async () => {
    const res = await route(post({ ...ok, leg1: { ...ok.leg1, boardDate: '19/12/2026' } }), deps().d);
    expect(body(res).error).toMatchObject({ code: 'VALIDATION', details: { field: 'leg1.boardDate' } });
    const res2 = await route(post({ ...ok, leg2: { ...ok.leg2, trainNo: '9993' } }), deps().d);
    expect(body(res2).error).toMatchObject({ code: 'INVALID_TRAIN_NO', details: { field: 'leg2.trainNo' } });
  });

  it('passes through a train that does not exist', async () => {
    const res = await route(post({ ...ok, leg2: { trainNo: '11111', alightStn: 'GKP' } }), deps({ provider: provider() }).d);
    expect(res.statusCode).toBe(404);
    expect(body(res).error.message).toBe("We couldn't find train 11111.");
  });
});

describe('trips', () => {
  const t2: TrainSchedule = {
    trainNo: '99932', trainName: 'Test Two', runDays: ['SUN'],
    stops: [
      { code: 'LKO', name: 'Lucknow', day: 1, arr: null, dep: '09:00', distanceKm: 0 },
      { code: 'GKP', name: 'Gorakhpur', day: 1, arr: '14:00', dep: null, distanceKm: 270 },
    ],
  };
  const setup = () => deps({ provider: new FakeProvider({ schedules: { '99931': schedule, '99932': t2 } }, clock) });
  const ev = (method: string, path: string, b?: unknown, headers: Record<string, string> = {}) =>
    ({ ...req(method, path), headers, body: b === undefined ? undefined : JSON.stringify(b) }) as unknown as APIGatewayProxyEventV2;
  const create = { leg1: { trainNo: '99931', boardStn: 'NDLS', boardDate: '2026-12-19' }, leg2: { trainNo: '99932', alightStn: 'GKP' }, optionId: 'LKO>LKO', extraBufferMin: 15 };

  it('creates a trip with owner and family links, storing only the token hash', async () => {
    const { d, trips } = setup();
    const res = await route(ev('POST', '/trips', create), d);
    expect(res.statusCode).toBe(201);
    const r = body(res);
    expect(r.tripId).toMatch(/^[A-Za-z0-9_-]{21}$/);
    expect(r.ownerToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(r.ownerUrl).toBe(`http://localhost:5173/t/${r.tripId}#k=${r.ownerToken}`);
    expect(r.familyUrl).toBe(`http://localhost:5173/t/${r.tripId}`);
    expect(r.trip).toMatchObject({ isOwner: true, owner: { extraBufferMin: 15, linkedPnr: 'UNSURE', ticketStatus2: 'CONFIRMED' } });
    expect(JSON.stringify([...trips.values()])).not.toContain(r.ownerToken);
  });

  it('returns the same trip and token when retried with the same Idempotency-Key', async () => {
    const { d, trips } = setup();
    const h = { 'idempotency-key': 'k3y-abcdefghijklmnop' };
    const a = body(await route(ev('POST', '/trips', create, h), d));
    const res = await route(ev('POST', '/trips', create, h), d);
    expect(res.statusCode).toBe(200);
    expect(body(res)).toMatchObject({ tripId: a.tripId, ownerToken: a.ownerToken });
    expect(trips.size).toBe(1);
  });

  it('rejects an option the server does not find', async () => {
    const res = await route(ev('POST', '/trips', { ...create, optionId: 'NDLS>NDLS' }), setup().d);
    expect(body(res).error).toMatchObject({ code: 'VALIDATION', details: { field: 'optionId' } });
  });

  it('rejects a bad choice', async () => {
    const res = await route(ev('POST', '/trips', { ...create, extraBufferMin: 20 }), setup().d);
    expect(body(res).error).toMatchObject({ code: 'VALIDATION', details: { field: 'extraBufferMin' } });
  });

  it('shows owner fields only with the right token, and deletes only for the owner', async () => {
    const { d } = setup();
    const { tripId, ownerToken } = body(await route(ev('POST', '/trips', create), d));
    const family = body(await route(ev('GET', `/trips/${tripId}`), d));
    expect(family.isOwner).toBe(false);
    expect(family.owner).toBeUndefined();
    const owner = body(await route(ev('GET', `/trips/${tripId}`, undefined, { 'x-owner-token': ownerToken }), d));
    expect(owner.owner.alerts).toEqual({ push: false, email: false });

    const denied = await route(ev('DELETE', `/trips/${tripId}`, undefined, { 'x-owner-token': 'x'.repeat(32) }), d);
    expect(body(denied).error.code).toBe('UNAUTHORIZED');
    const del = await route(ev('DELETE', `/trips/${tripId}`, undefined, { 'x-owner-token': ownerToken }), d);
    expect(del.statusCode).toBe(204);
    expect(body(await route(ev('GET', `/trips/${tripId}`), d)).error.code).toBe('TRIP_NOT_FOUND');
  });

  it('adds, re-adds and removes push subscriptions for the owner only, max 2', async () => {
    const { d, pushes, sent } = setup();
    const { tripId, ownerToken } = body(await route(ev('POST', '/trips', create), d));
    const own = { 'x-owner-token': ownerToken };
    const sub = (n: number) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/abc${n}`, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } });
    const path = `/trips/${tripId}/push`;

    expect(body(await route(ev('POST', path, sub(1)), d)).error.code).toBe('UNAUTHORIZED');
    expect((await route(ev('POST', path, sub(1), own), d)).statusCode).toBe(201);
    expect((await route(ev('POST', path, sub(1), own), d)).statusCode).toBe(201); // same phone again: no new item
    expect((await route(ev('POST', path, sub(2), own), d)).statusCode).toBe(201);
    expect(pushes.size).toBe(2);
    expect(sent.map((n) => n.title)).toEqual(['Watching your connection', 'Watching your connection']); // once per new phone
    expect(body(await route(ev('POST', path, sub(3), own), d)).error.code).toBe('LIMIT_REACHED');
    expect(body(await route(ev('GET', `/trips/${tripId}`, undefined, own), d)).owner.alerts.push).toBe(true);

    expect((await route(ev('DELETE', path, { endpoint: sub(1).endpoint }, own), d)).statusCode).toBe(204);
    expect(pushes.size).toBe(1);
  });

  it('refuses push endpoints that are not a browser push service', async () => {
    const { d } = setup();
    const { tripId, ownerToken } = body(await route(ev('POST', '/trips', create), d));
    const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/fcm.googleapis.com/x', 'https://googleapis.com.evil.example/x']) {
      const res = await route(ev('POST', `/trips/${tripId}/push`, { endpoint, keys }, { 'x-owner-token': ownerToken }), d);
      expect(body(res).error).toMatchObject({ code: 'VALIDATION', details: { field: 'endpoint' } });
    }
  });

  it('sends a first email, then saves, replaces and removes the address, for the owner only', async () => {
    const { d, emails, mailed } = setup();
    const { tripId, ownerToken } = body(await route(ev('POST', '/trips', create), d));
    const own = { 'x-owner-token': ownerToken };
    const path = `/trips/${tripId}/email`;

    expect(body(await route(ev('POST', path, { email: 'a@example.com' }), d)).error.code).toBe('UNAUTHORIZED');
    expect((await route(ev('POST', path, { email: 'a@example.com' }, own), d)).statusCode).toBe(201);
    expect((await route(ev('POST', path, { email: 'b@mail.example.com' }, own), d)).statusCode).toBe(201);
    expect(mailed).toEqual([['a@example.com', 'Watching your connection'], ['b@mail.example.com', 'Watching your connection']]);
    expect([...emails.values()]).toEqual(['b@mail.example.com']);
    const view = (await route(ev('GET', `/trips/${tripId}`, undefined, own), d)).body!;
    expect(JSON.parse(view).owner.alerts.email).toBe(true);
    expect(view).not.toContain('mail.example.com'); // the address itself is never sent back

    expect(body(await route(ev('DELETE', path), d)).error.code).toBe('UNAUTHORIZED');
    expect((await route(ev('DELETE', path, undefined, own), d)).statusCode).toBe(204);
    expect(emails.size).toBe(0);
  });

  it('refuses malformed addresses, several addresses and header tricks', async () => {
    const { d, mailed } = setup();
    const { tripId, ownerToken } = body(await route(ev('POST', '/trips', create), d));
    for (const email of ['', 'a', 'a@b', 'a b@example.com', 'a@example.com,b@example.com', 'a@example.com\nBcc: x@example.com', `${'a'.repeat(65)}@example.com`, 7]) {
      const res = await route(ev('POST', `/trips/${tripId}/email`, { email }, { 'x-owner-token': ownerToken }), d);
      expect(body(res).error).toMatchObject({ code: 'VALIDATION', details: { field: 'email' } });
    }
    expect(mailed).toEqual([]);
  });

  it.each([['MessageRejected', 'EMAIL_NOT_ALLOWED'], ['Throttling', 'INTERNAL']])('saves nothing and never logs the address when SES answers %s', async (emailError, code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { d, emails } = setup();
    d.email = async (to) => {
      throw Object.assign(new Error(`not verified: ${to}`), { name: emailError });
    };
    const { tripId, ownerToken } = body(await route(ev('POST', '/trips', create), d));
    const res = await route(ev('POST', `/trips/${tripId}/email`, { email: 'a@example.com' }, { 'x-owner-token': ownerToken }), d);
    expect(body(res).error.code).toBe(code);
    expect(emails.size).toBe(0);
    expect(JSON.stringify(log.mock.calls)).not.toContain('example.com');
    log.mockRestore();
  });

  it('refresh asks upstream only when our last check is 5 min old, for anyone with the link', async () => {
    let now = new Date('2026-12-18T09:00:00Z');
    const { d, rlKeys } = setup();
    d.clock = { now: () => now };
    const provider = d.provider as FakeProvider;
    const { tripId } = body(await route(ev('POST', '/trips', create), d));
    const live = () => provider.calls.filter((c) => c.startsWith('live:'));

    // A new trip knows only the timetable: its first refresh asks at once.
    expect(body(await route(ev('GET', `/trips/${tripId}`), d)).status.unchecked).toBe(true);
    const checked = body(await route(ev('POST', `/trips/${tripId}/refresh`), d));
    expect(live()).toEqual(['live:99931#2026-12-19']);
    expect(checked.status).not.toHaveProperty('unchecked');
    provider.calls.length = 0;

    now = new Date('2026-12-18T09:04:00Z');
    expect((await route(ev('POST', `/trips/${tripId}/refresh`), d)).statusCode).toBe(200);
    expect(live()).toEqual([]);
    now = new Date('2026-12-18T09:05:00Z');
    const r = body(await route(ev('POST', `/trips/${tripId}/refresh`), d));
    expect(live()).toEqual(['live:99931#2026-12-19']);
    expect(r).toMatchObject({ isOwner: false, status: { computedAt: '2026-12-18T09:05:00.000Z' } });
    expect(rlKeys).toContain(tripId);

    now = new Date('2026-12-18T09:20:00Z');
    d.provider = { ...provider, getLive: async () => Promise.reject(new UpstreamError(503, 'down')) } as unknown as TrainDataProvider;
    expect(body(await route(ev('POST', `/trips/${tripId}/refresh`), d)).error.code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('PATCH changes the answers for the owner only and recomputes without asking upstream', async () => {
    const { d } = setup();
    const created = body(await route(ev('POST', '/trips', create), d));
    const getLive = vi.spyOn(d.provider, 'getLive');
    const path = `/trips/${created.tripId}`;
    const before = created.trip.status.slackMin;
    expect((await route(ev('PATCH', path, { extraBufferMin: 30 }), d)).statusCode).toBe(401);
    const owner = { 'x-owner-token': created.ownerToken };
    const res = await route(ev('PATCH', path, { extraBufferMin: 30, linkedPnr: 'YES', lang: 'hi' }, owner), d);
    expect(res.statusCode).toBe(200);
    expect(body(res)).toMatchObject({ lang: 'hi', owner: { extraBufferMin: 30, linkedPnr: 'YES', ticketStatus2: 'CONFIRMED' }, status: { slackMin: before - 15, unchecked: true } });
    expect(getLive).not.toHaveBeenCalled();
    expect((await route(ev('PATCH', path, { extraBufferMin: 7 }, owner), d)).statusCode).toBe(400);
    expect((await route(ev('PATCH', path, {}, owner), d)).statusCode).toBe(400);
    expect(body(await route(ev('GET', path, undefined, owner), d)).owner.extraBufferMin).toBe(30);
  });

  it('plan-b lists later trains for anyone with the link, and says so when train data is down', async () => {
    const { d } = setup();
    const { tripId } = body(await route(ev('POST', '/trips', create), d));
    expect(body(await route(ev('GET', `/trips/${tripId}/plan-b`), d))).toEqual({ alternatives: [], catchUp: [] });
    d.provider = { getTrainsBetween: async () => Promise.reject(new UpstreamError(503, 'down')) } as unknown as TrainDataProvider;
    d.db.getCache = async () => undefined;
    expect(body(await route(ev('GET', `/trips/${tripId}/plan-b`), d)).error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect((await route(ev('GET', `/trips/${'x'.repeat(21)}/plan-b`), d)).statusCode).toBe(404);
  });

  it('answers TRIP_NOT_FOUND for a malformed id', async () => {
    expect((await route(ev('GET', '/trips/abc'), setup().d)).statusCode).toBe(404);
  });
});
