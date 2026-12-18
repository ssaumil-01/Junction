import { describe, expect, it } from 'vitest';
import {
  addDays,
  findLeg2Run,
  istDateOf,
  istToUtc,
  leg1Run,
  stopTimes,
  weekdayOf,
} from '../src/core/runDate';
import { fixedClock, offsetClock } from '../src/lib/clock';
import type { TrainSchedule } from '../src/providers/types';

const ALL = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;

// Synthetic 3-day train, runs Fridays only.
const longTrain: TrainSchedule = {
  trainNo: '99901',
  trainName: 'Test Long',
  runDays: ['FRI'],
  stops: [
    { code: 'AAA', name: 'A', day: 1, arr: null, dep: '20:00' },
    { code: 'MID', name: 'Mid', day: 1, arr: '23:55', dep: '00:05' }, // halt crosses midnight
    { code: 'BBB', name: 'B', day: 2, arr: '10:00', dep: '10:10' },
    { code: 'CCC', name: 'C', day: 3, arr: '05:00', dep: '05:10' },
    { code: 'DDD', name: 'D', day: 3, arr: '09:00', dep: null },
  ],
};

const daily: TrainSchedule = {
  trainNo: '99902',
  trainName: 'Test Daily',
  runDays: [...ALL],
  stops: [
    { code: 'XXX', name: 'X', day: 1, arr: null, dep: '03:45' },
    { code: 'YYY', name: 'Y', day: 1, arr: '11:00', dep: null },
  ],
};

describe('IST <-> UTC', () => {
  it('converts IST evening to UTC same day', () => {
    expect(istToUtc('2026-12-18', '21:15')).toBe('2026-12-18T15:45:00Z');
  });
  it('converts IST early morning to UTC previous day', () => {
    expect(istToUtc('2026-12-19', '02:00')).toBe('2026-12-18T20:30:00Z');
  });
  it('gets the IST date of a UTC instant across midnight', () => {
    expect(istDateOf('2026-12-18T20:30:00Z')).toBe('2026-12-19');
    expect(istDateOf('2026-12-18T18:29:00Z')).toBe('2026-12-18');
  });
  it('adds days across month/year end', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
  });
  it('knows 18 Dec 2026 is a Friday', () => {
    expect(weekdayOf('2026-12-18')).toBe('FRI');
  });
});

describe('stopTimes', () => {
  it('puts a departure after midnight on the next day', () => {
    const t = stopTimes(longTrain.stops[1]!, '2026-12-18');
    expect(t.arr).toBe(istToUtc('2026-12-18', '23:55'));
    expect(t.dep).toBe(istToUtc('2026-12-19', '00:05'));
  });
  it('applies the day offset on a day-3 stop', () => {
    expect(stopTimes(longTrain.stops[3]!, '2026-12-18').arr).toBe(istToUtc('2026-12-20', '05:00'));
  });
});

describe('leg1Run', () => {
  it('finds the run date when boarding on day 3', () => {
    expect(leg1Run(longTrain, 'CCC', '2026-12-20')).toEqual({
      ok: true,
      runDate: '2026-12-18',
      schedDep: istToUtc('2026-12-20', '05:10'),
    });
  });
  it('handles a boarding halt that departs after midnight', () => {
    const r = leg1Run(longTrain, 'MID', '2026-12-19');
    expect(r).toMatchObject({ ok: true, runDate: '2026-12-18' });
  });
  it('reports not running and suggests the next board date', () => {
    expect(leg1Run(longTrain, 'CCC', '2026-12-21')).toEqual({
      ok: false,
      code: 'NOT_RUNNING_ON_DATE',
      nextBoardDate: '2026-12-27',
    });
  });
  it('rejects a station not on the route or the last stop', () => {
    expect(leg1Run(longTrain, 'ZZZ', '2026-12-18')).toEqual({ ok: false, code: 'STATION_NOT_ON_ROUTE' });
    expect(leg1Run(longTrain, 'DDD', '2026-12-20')).toEqual({ ok: false, code: 'STATION_NOT_ON_ROUTE' });
  });
});

describe('findLeg2Run', () => {
  it('picks the next-day run when today has gone', () => {
    // leg 1 arrives 05:55 IST on 20 Dec; train leaves X 03:45 daily -> 21 Dec run
    const r = findLeg2Run(daily, 'XXX', istToUtc('2026-12-20', '05:55'));
    expect(r).toEqual({ runDate: '2026-12-21', schedDep: istToUtc('2026-12-21', '03:45') });
  });
  it('picks a departure just after midnight following a late-night arrival', () => {
    const r = findLeg2Run(daily, 'XXX', istToUtc('2026-12-19', '23:30'));
    expect(r).toEqual({ runDate: '2026-12-20', schedDep: istToUtc('2026-12-20', '03:45') });
  });
  it('accepts a departure exactly at the earliest time', () => {
    expect(findLeg2Run(daily, 'XXX', istToUtc('2026-12-20', '03:45'))?.runDate).toBe('2026-12-20');
  });
  it('works for a departure stop on day 3 of a weekly train', () => {
    // Friday run reaches CCC on Sunday 05:10
    const r = findLeg2Run(longTrain, 'CCC', istToUtc('2026-12-20', '01:00'));
    expect(r).toEqual({ runDate: '2026-12-18', schedDep: istToUtc('2026-12-20', '05:10') });
  });
  it('returns null when no run within 2 days', () => {
    expect(findLeg2Run(longTrain, 'AAA', istToUtc('2026-12-19', '00:00'))).toBeNull();
  });
});

describe('clock', () => {
  it('fixed and offset clocks', () => {
    const base = fixedClock('2026-12-19T10:00:00Z');
    expect(base.now().toISOString()).toBe('2026-12-19T10:00:00.000Z');
    expect(offsetClock(86400, base).now().toISOString()).toBe('2026-12-18T10:00:00.000Z');
    expect(() => fixedClock('nope')).toThrow();
  });
});
