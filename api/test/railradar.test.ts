import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { fixedClock } from '../src/lib/clock';
import { RailRadarProvider, mapBetween, mapBoard, mapLive, mapSchedule } from '../src/providers/railradar';
import { UpstreamError } from '../src/providers/types';

// Trimmed real responses recorded Fri 18 Dec 2026 16:37 IST (halts only, a few rows).
const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/railradar/${name}.json`, import.meta.url), 'utf8'));
const NOW = '2026-12-18T11:07:30Z';

describe('mapSchedule', () => {
  const s = mapSchedule(fx('schedule-12951'));
  it('maps train, run days and halts only', () => {
    expect(s.trainNo).toBe('12951');
    expect(s.trainName).toBe('Mumbai Central - New Delhi Tejas Rajdhani Express');
    expect(s.runDays).toEqual(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);
    expect(s.stops).toHaveLength(8);
  });
  it('keeps day offsets and leaves origin arrival / destination departure empty', () => {
    expect(s.stops[0]).toEqual({ code: 'MMCT', name: 'Mumbai Central', day: 1, arr: null, dep: '17:00', distanceKm: 0 });
    expect(s.stops.at(-1)).toEqual({ code: 'NDLS', name: 'New Delhi', day: 2, arr: '08:32', dep: null, distanceKm: 1386.5 });
  });
});

describe('mapLive', () => {
  it('maps a running train that started yesterday', () => {
    const l = mapLive(fx('live-12627'), NOW);
    expect(l).toMatchObject({ trainNo: '12627', runDate: '2026-12-17', state: 'RUNNING', delayMin: 40, lastStn: 'MMR', observedAt: '2026-12-18T11:07:10Z' });
    expect(l.stationEtas?.NDLS).toBe('2026-12-19T04:54:00Z'); // predicted 10:24 am IST, 84 min late
    expect(l.stationEtas?.JL).toBe('2026-12-18T12:05:17Z');
    expect(l.departedStations?.SBC).toBe('2026-12-17T13:59:02Z'); // observed 7:29 pm IST
    expect(l.departedStations?.JL).toBeUndefined();
    expect(l.raw).toBeUndefined();
  });
  it('maps a train that has not started, stamped with fetch time (its lastUpdatedAt is hours old)', () => {
    const l = mapLive(fx('live-12951'), NOW);
    expect(l).toMatchObject({ trainNo: '12951', runDate: '2026-12-18', state: 'NOT_STARTED', delayMin: 0, observedAt: NOW });
    expect(l.departedStations).toEqual({});
    expect(l.stationEtas?.NDLS).toBe('2026-12-19T04:31:00Z'); // RailRadar predicts 89 min late before departure
  });
  it.each([
    ['running', 'RUNNING'], ['not-started', 'NOT_STARTED'], ['completed', 'ARRIVED'], ['arrived', 'ARRIVED'],
    ['cancelled', 'CANCELLED'], ['diverted', 'DIVERTED'], ['something-new', 'UNKNOWN'],
  ])('status %s -> %s', (status, state) => {
    const body = fx('live-12951');
    body.data.status = status;
    expect(mapLive(body, NOW).state).toBe(state);
  });
  it('a diverted train keeps running, with the stations it skips', () => {
    const body = fx('live-12951'); // exception shape as seen live for 12245 on 19 Dec 2026
    body.data.exceptions = [{ type: 'DIVERTED', message: '[Train is Diverted between: A to B]', diverted: { from: { code: 'GDR' }, to: { code: 'MLPM' }, cancelledStationCodes: ['RU'] } }];
    expect(mapLive(body, NOW)).toMatchObject({ state: mapLive(fx('live-12951'), NOW).state, divertedSkips: ['RU'] });
    body.data.exceptions = [{ type: 'DIVERTED' }];
    expect(mapLive(body, NOW).state).toBe('DIVERTED');
  });
  it('a train cut short, or starting late on its route, keeps running and skips only the cut stations', () => {
    const body = fx('live-12951'); // exception shape as seen live for 68053 and 68054 on 19 Dec 2026
    const cut = (changeType: string, code: string) => [{ type: 'PARTIALLY_CANCELLED', message: '[Train is Partially Cancelled]', partiallyCancelled: { changeType, originalStation: { code: 'X' }, newStation: { code } } }];
    body.data.exceptions = cut('DESTINATION', 'KOTA');
    expect(mapLive(body, NOW)).toMatchObject({ state: 'NOT_STARTED', divertedSkips: ['NDLS'] });
    body.data.exceptions = cut('SOURCE', 'ST');
    expect(mapLive(body, NOW)).toMatchObject({ state: 'NOT_STARTED', divertedSkips: ['MMCT', 'BVI'] });
    body.data.exceptions = cut('SOURCE', 'NOWHERE'); // can't tell which stations are cut: the careful answer
    expect(mapLive(body, NOW).state).toBe('CANCELLED');
  });
  it('a cancelled run is stamped now: its last update can be days old', () => {
    const body = fx('live-12951');
    Object.assign(body.data, { status: 'cancelled', lastUpdatedAt: '2026-12-01T00:00:00Z' });
    expect(mapLive(body, NOW).observedAt).toBe(NOW);
  });
  it('treats a cancellation exception as cancelled', () => {
    const body = fx('live-12951');
    body.data.exceptions = [{ type: 'CANCELLED' }];
    expect(mapLive(body, NOW).state).toBe('CANCELLED');
  });
});

describe('mapBoard', () => {
  it('maps expected times, delay, platform and cancellations', () => {
    const b = mapBoard(fx('board-NDLS'), 'NDLS', NOW);
    expect(b.stationCode).toBe('NDLS');
    expect(b.observedAt).toBe(NOW);
    expect(b.entries).toHaveLength(4);
    expect(b.entries[0]).toEqual({ trainNo: '12314', runDate: '2026-12-18', expectedDep: '2026-12-18T11:06:00Z', delayMin: 6, platform: '13', cancelled: false });
    expect(b.entries.find((e) => e.cancelled)).toBeDefined();
    expect(b.entries.find((e) => e.delayMin === -2)?.expectedDep).toBe('2026-12-18T11:03:00Z');
  });
});

describe('mapBetween', () => {
  it('turns HH:MM + day into UTC instants for the travel date', () => {
    const t = mapBetween(fx('between-NDLS-LKO'), '2026-12-19');
    expect(t).toHaveLength(3);
    expect(t[0]).toEqual({
      trainNo: '20504', trainName: 'New Delhi - Dibrugarh Rajdhani Express', fromName: 'New Delhi',
      dep: '2026-12-19T05:55:00Z', arr: '2026-12-19T13:10:00Z', runDate: '2026-12-19', runDays: ['MON', 'TUE', 'WED', 'FRI', 'SAT'],
    });
  });
  it('a train that joins on its second day started the day before', () => {
    const b = fx('between-NDLS-LKO');
    b.data.trains[0].from.day = 2;
    b.data.trains[0].to.day = 2;
    expect(mapBetween(b, '2026-12-19')[0]).toMatchObject({ runDate: '2026-12-18', dep: '2026-12-19T05:55:00Z', arr: '2026-12-19T13:10:00Z' });
  });
  it('returns [] when no trains run between the stations', () => {
    expect(mapBetween(fx('between-NZM-LKO'), '2026-12-19')).toEqual([]);
  });
});

describe('RailRadarProvider HTTP', () => {
  const ok = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers });
  const err = (status: number, code: string) => new Response(JSON.stringify({ success: false, error: { code, message: code } }), { status });
  const make = (fetchFn: typeof fetch, onCall = vi.fn()) => ({
    onCall,
    p: new RailRadarProvider({ apiKey: async () => 'test-key-123', clock: fixedClock(NOW), fetchFn, sleep: async () => {}, onCall }),
  });

  it('sends the key as a Bearer header and reports quota from headers', async () => {
    const fetchFn = vi.fn(async () => ok(fx('schedule-12951'), { 'x-ratelimit-remaining-month': '29500' }));
    const { p, onCall } = make(fetchFn as unknown as typeof fetch);
    await p.getSchedule('12951');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.railradar.in/v1/trains/12951');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-key-123');
    expect(onCall).toHaveBeenCalledWith({ endpoint: 'schedule', status: 200, remainingMonth: 29500 });
  });

  it('asks for the run date on live calls', async () => {
    const fetchFn = vi.fn(async () => ok(fx('live-12627')));
    await make(fetchFn as unknown as typeof fetch).p.getLive('12627', '2026-12-17');
    expect((fetchFn.mock.calls[0] as unknown[])[0]).toBe('https://api.railradar.in/v1/trains/12627/live?date=2026-12-17');
  });

  it('reads a PNR, drops passenger details, and never puts the number in an error', async () => {
    const ticket = (...passengers: object[]) => ({ success: true, data: {
      pnrNumber: '0000000000', train: { number: '99901', name: 'Test', source: { code: 'AAA' }, destination: { code: 'DDD' }, boardingPoint: { code: 'BBB' } },
      journey: { date: '2026-12-21', class: '3A', quota: 'GN', bookingFare: '1' }, passengers,
    } });
    const cnf = { isConfirmed: true, isCancelled: false, berthNumber: 58, coach: 'B4' };
    const read = (b: object) => make((async () => ok(b)) as unknown as typeof fetch).p.lookupPnr('0000000000');
    expect(await read(ticket(cnf, cnf))).toEqual({ trainNo: '99901', boardStn: 'BBB', toStn: 'DDD', journeyDate: '2026-12-21', ticketStatus: 'CONFIRMED' });
    expect((await read(ticket(cnf, { isConfirmed: false, isWaitlisted: true }))).ticketStatus).toBe('RAC_WL');
    expect(await read(ticket({ ...cnf, isCancelled: true }))).not.toHaveProperty('ticketStatus');
    const e = await make((async () => err(404, 'NOT_FOUND')) as unknown as typeof fetch).p.lookupPnr('0000000000').catch((x) => x);
    expect(e).toMatchObject({ status: 404 });
    expect(e.message).not.toContain('0000000000');
  });

  it('retries a 5xx twice, then succeeds', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(err(503, 'X')).mockResolvedValueOnce(err(502, 'X')).mockResolvedValueOnce(ok(fx('schedule-12951')));
    expect((await make(fetchFn).p.getSchedule('12951')).trainNo).toBe('12951');
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('gives up after 2 retries with the last status', async () => {
    const fetchFn = vi.fn(async () => err(500, 'X'));
    await expect(make(fetchFn as unknown as typeof fetch).p.getSchedule('12951')).rejects.toMatchObject({ status: 500 });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it.each([[404, 'TRAIN_NOT_FOUND'], [422, 'TRAIN_NOT_RUNNING'], [429, 'TOO_MANY_REQUESTS']])('does not retry %i', async (status, code) => {
    const fetchFn = vi.fn(async () => err(status, code));
    const e = await make(fetchFn as unknown as typeof fetch).p.getSchedule('12951').catch((x) => x);
    expect(e).toBeInstanceOf(UpstreamError);
    expect(e.status).toBe(status);
    expect(e.message).toContain(code);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('treats a timeout as status 0 and never leaks the key', async () => {
    const fetchFn = vi.fn(async () => { throw new DOMException('timed out', 'TimeoutError'); });
    const e = await make(fetchFn as unknown as typeof fetch).p.getSchedule('12951').catch((x) => x);
    expect(e).toMatchObject({ status: 0 });
    expect(String(e.message)).not.toContain('test-key-123');
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('rejects a bad train number before calling upstream', async () => {
    const fetchFn = vi.fn();
    await expect(make(fetchFn).p.getSchedule('12/../x')).rejects.toMatchObject({ status: 400 });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
