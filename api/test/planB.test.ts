import { describe, expect, it } from 'vitest';
import { pickPlanB, type PlanBInput } from '../src/core/planB';
import { findPlanB, type PlanBDeps } from '../src/lib/planB';
import type { TripItem } from '../src/lib/db';
import { FakeProvider } from '../src/providers/fake';
import { UpstreamError, type LiveStatus, type TrainBetween, type Weekday } from '../src/providers/types';

const ALL: Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
// Synthetic trains (99xxx). Train 1 reaches New Delhi at 03:00Z (8:30 am IST) on Sunday 20 Dec; 25 min to change there.
const eta1 = '2026-12-20T03:00:00Z';
const t = (trainNo: string, dep: string, arr: string, over: Partial<TrainBetween> = {}): TrainBetween =>
  ({ trainNo, trainName: `Test ${trainNo}`, fromName: 'New Delhi', dep: `2026-12-20T${dep}:00Z`, arr: `2026-12-20T${arr}:00Z`, runDate: '2026-12-20', runDays: ALL, ...over });
const input = (trains: TrainBetween[], over: Partial<PlanBInput> = {}): PlanBInput =>
  ({ now: '2026-12-20T01:00:00Z', arriveStn: 'NDLS', toStn: 'BPL', eta1, extraBufferMin: 0, train2: { trainNo: '99902', runDate: '2026-12-20' }, found: [{ fromStn: 'NDLS', trains }], ...over });
const nos = (i: PlanBInput) => pickPlanB(i).map((x) => x.trainNo);

describe('pickPlanB', () => {
  it('lists only trains the user can reach, soonest arrival first, at most 3', () => {
    const trains = [t('99910', '03:24', '06:00'), t('99911', '03:25', '12:00'), t('99912', '05:00', '08:00'), t('99913', '06:00', '09:00'), t('99914', '07:00', '10:00')];
    expect(nos(input(trains))).toEqual(['99912', '99913', '99914']); // 99910 leaves a minute too early; 99911 is slow
    expect(nos(input(trains.slice(0, 2)))).toEqual(['99911']);
    expect(nos(input(trains.slice(0, 2), { extraBufferMin: 15 }))).toEqual([]); // the user's own extra time counts
  });

  it('never lists train 2 itself, a train that does not run that day, or one that is cancelled or cut short before the final station', () => {
    const tue = { runDays: ['TUE'] as Weekday[] };
    const l = (trainNo: string, state: LiveStatus['state'], delayMin = 0, over: Partial<LiveStatus> = {}) => ({ [`${trainNo}#2026-12-20`]: { trainNo, runDate: '2026-12-20', observedAt: eta1, state, delayMin, ...over } });
    const live = { ...l('99912', 'CANCELLED'), ...l('99913', 'RUNNING', 90), ...l('99915', 'NOT_STARTED', 0, { divertedSkips: ['BPL'] }), ...l('99914', 'NOT_STARTED', 0, { divertedSkips: ['ET'] }) };
    const trains = [t('99902', '04:00', '06:00'), t('99911', '04:00', '06:00', tue), t('99912', '05:00', '08:00'), t('99913', '06:00', '09:00'), t('99914', '07:00', '10:00'), t('99915', '05:00', '07:00')];
    const r = pickPlanB(input(trains, { live }));
    expect(r.map((x) => [x.trainNo, x.delayMin])).toEqual([['99914', null], ['99913', 90]]); // 90 min late: now the slower choice
  });

  it('adds the trip across the city, and offers a train once though it stops at two stations', () => {
    const nzm = { fromStn: 'NZM', trains: [t('99920', '03:40', '08:00', { fromName: 'Nizamuddin' }), t('99921', '04:30', '09:00', { fromName: 'Nizamuddin' })] };
    const found = [{ fromStn: 'NDLS', trains: [t('99921', '04:00', '09:00')] }, nzm];
    expect(pickPlanB(input([], { found })).map((x) => `${x.trainNo} ${x.fromStn}`)).toEqual(['99921 NDLS']); // 45 min to reach NZM
    expect(pickPlanB(input([], { found: [nzm] }))[0]).toMatchObject({ trainNo: '99921', move: { mode: 'metro', min: 45 } });
  });

  it('counts from now once train 1 has long arrived', () => {
    expect(nos(input([t('99912', '05:00', '08:00'), t('99913', '06:00', '09:00')], { now: '2026-12-20T05:30:00Z' }))).toEqual(['99913']);
  });
});

describe('findPlanB', () => {
  const trip = {
    tripId: 'T', extraBufferMin: 0, change: { arriveStn: 'NDLS', departStn: 'NDLS' }, status: { eta1 },
    legs: [{ trainNo: '99901', runDate: '2026-12-19' }, { trainNo: '99902', runDate: '2026-12-20', toStn: 'BPL' }],
  } as unknown as TripItem;
  function deps(between: Record<string, TrainBetween[]>, failures: NonNullable<ConstructorParameters<typeof FakeProvider>[0]['failures']> = []) {
    const clock = { now: () => new Date('2026-12-20T01:00:00Z') };
    const provider = new FakeProvider({ between, failures }, clock);
    const cache = new Map<string, unknown>();
    const d: PlanBDeps = {
      clock, provider,
      db: {
        async getCache<T>(kind: string, key: string) { return cache.has(kind + key) ? { data: cache.get(kind + key) as T, fetchedAt: '' } : undefined; },
        async putCache(kind, key, data) { cache.set(kind + key, data); },
      },
    };
    return { d, provider };
  }

  it('asks every station of the city, adds tomorrow when today has too few, and caches the lists', async () => {
    const { d, provider } = deps({
      'NDLS#BPL#2026-12-20': [t('99912', '05:00', '08:00')],
      'ANVT#BPL#2026-12-20': [t('99930', '06:00', '07:30', { fromName: 'Anand Vihar' })],
      'NDLS#BPL#2026-12-21': [t('99912', '05:00', '08:00', { runDate: '2026-12-21', dep: '2026-12-21T02:00:00Z', arr: '2026-12-21T05:00:00Z' })],
    });
    expect((await findPlanB(d, trip)).map((x) => `${x.trainNo} ${x.fromStn} ${x.dep.slice(8, 10)}`)).toEqual(['99930 ANVT 20', '99912 NDLS 20', '99912 NDLS 21']);
    const calls = provider.calls.filter((c) => c.startsWith('between')).length;
    await findPlanB(d, trip);
    expect(provider.calls.filter((c) => c.startsWith('between'))).toHaveLength(calls);
  });

  it('works with part of the city missing, and fails only when nothing answers', async () => {
    const fail = (stn: string) => ['20', '21'].map((x) => ({ call: `between:${stn}#BPL#2026-12-${x}`, from: '2026-12-01T00:00:00Z', until: '2027-01-01T00:00:00Z', status: 503 }));
    const list = { 'NDLS#BPL#2026-12-20': [t('99912', '05:00', '08:00')] };
    expect(await findPlanB(deps(list, fail('NZM')).d, trip)).toHaveLength(1);
    await expect(findPlanB(deps(list, ['NDLS', 'DLI', 'NZM', 'ANVT', 'DEE', 'DSA'].flatMap(fail)).d, trip)).rejects.toBeInstanceOf(UpstreamError);
  });
});
