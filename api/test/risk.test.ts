import { describe, expect, it } from 'vitest';
import { evaluateRisk, trendPerHour, type RiskInput } from '../src/core/risk';
import type { LiveStatus } from '../src/providers/types';

// Synthetic connection: train 1 due at NZM 00:00Z, train 2 leaves NDLS 02:00Z, 45 min to change.
// Schedule slack = 120 - 45 = 75 min.
const base: RiskInput = {
  now: '2026-12-19T22:00:00Z',
  arriveStn: 'NZM',
  boardStn: 'AAA',
  toStn: 'ZZT',
  departStn: 'NDLS',
  a1s: '2026-12-20T00:00:00Z',
  d2s: '2026-12-20T02:00:00Z',
  requiredTransferMin: 45,
  leg1Stops: ['AAA', 'NZM', 'ZZZ'],
  leg2Stops: ['NDLS', 'CNB', 'LKO'],
};

const live = (trainNo: string, p: Partial<LiveStatus>): LiveStatus => ({
  trainNo,
  runDate: '2026-12-18',
  observedAt: '2026-12-19T21:55:00Z',
  state: 'RUNNING',
  delayMin: 0,
  ...p,
});
const run1 = (delayMin: number, p: Partial<LiveStatus> = {}) => live('99921', { delayMin, lastStn: 'AAA', ...p });

describe('evaluateRisk: slack states', () => {
  it('NOT_STARTED when neither train has started, slack from schedule', () => {
    const r = evaluateRisk({ ...base, now: '2026-12-19T12:00:00Z' });
    expect(r).toMatchObject({ state: 'NOT_STARTED', slackMin: 75, slackLowMin: 15, slackHighMin: 135, reason: 'SCHEDULE', stale: false });
  });

  it.each([
    [30, 'ON_TRACK', 45],
    [45, 'ON_TRACK', 30],
    [60, 'TIGHT', 15],
    [65, 'TIGHT', 10],
    [70, 'AT_RISK', 5],
    [75, 'AT_RISK', 0],
    [90, 'LIKELY_MISS', -15],
  ] as const)('delay %i -> %s (slack %i)', (delay, state, slack) => {
    const r = evaluateRisk({ ...base, live1: run1(delay) });
    expect(r.state).toBe(state);
    expect(r.slackMin).toBe(slack);
    expect(r.reason).toBe('LEG1_DELAY');
  });

  it('band widens with hours to arrival and caps at 60', () => {
    const r = evaluateRisk({ ...base, live1: run1(30) }); // h1 = 2.5 -> band 22.5
    expect([r.slackLowMin, r.slackHighMin]).toEqual([23, 68]);
    expect(r.eta1).toBe('2026-12-20T00:30:00Z');
    expect(r.delay1Min).toBe(30);
  });

  it('projects a growing delay, damped and capped at +90', () => {
    const r = evaluateRisk({ ...base, live1: run1(30), trend1PerHour: 30 }); // 2 h ahead: +30
    expect(r.slackMin).toBe(15);
    expect(r.state).toBe('TIGHT');
    expect(evaluateRisk({ ...base, live1: run1(30), trend1PerHour: 500 }).slackMin).toBe(-45);
    expect(evaluateRisk({ ...base, live1: run1(30), trend1PerHour: -40 }).slackMin).toBe(45);
  });

  it('a small growth never becomes hours of delay because the change is far away', () => {
    const r = evaluateRisk({ ...base, now: '2026-12-19T10:00:00Z', live1: run1(15, { observedAt: '2026-12-19T10:00:00Z' }), trend1PerHour: 12 }); // 14 h before the change
    expect(r).toMatchObject({ state: 'ON_TRACK', slackMin: 48 });
  });

  it('prefers the upstream ETA at the change station over delayMin', () => {
    const r = evaluateRisk({ ...base, live1: run1(10, { stationEtas: { NZM: '2026-12-20T00:50:00Z' } }) });
    expect(r.delay1Min).toBe(50);
    expect(r.slackMin).toBe(25);
  });

  it('uses train 2 live delay once it has started (BOTH)', () => {
    const r = evaluateRisk({ ...base, live1: run1(60), live2: live('99922', { delayMin: 20, lastStn: 'XXX' }) });
    expect(r).toMatchObject({ slackMin: 35, delay2Min: 20, etd2: '2026-12-20T02:20:00Z', reason: 'BOTH' });
  });

  it('uses the station board delay for train 2 when not started (LEG2_DELAY)', () => {
    const r = evaluateRisk({ ...base, live1: run1(0), board2DelayMin: 15 });
    expect(r).toMatchObject({ slackMin: 90, reason: 'LEG2_DELAY' });
  });

  it('rescheduled train 2 is never NOT_STARTED; reason RESCHEDULED_2', () => {
    const r = evaluateRisk({
      ...base,
      now: '2026-12-19T12:00:00Z',
      live2: live('99922', { state: 'NOT_STARTED', rescheduledMin: 90 }),
    });
    expect(r).toMatchObject({ state: 'ON_TRACK', slackMin: 165, reason: 'RESCHEDULED_2' });
  });
});

describe('evaluateRisk: special states', () => {
  it('cancelled legs', () => {
    expect(evaluateRisk({ ...base, live1: run1(0, { state: 'CANCELLED' }) })).toMatchObject({ state: 'CANCELLED', reason: 'CANCELLED_1' });
    expect(evaluateRisk({ ...base, live2: live('99922', { state: 'CANCELLED' }) })).toMatchObject({ state: 'CANCELLED', reason: 'CANCELLED_2' });
  });

  it('diverted away from the change station only', () => {
    expect(evaluateRisk({ ...base, live1: run1(0, { state: 'DIVERTED', divertedSkips: ['NZM'] }) }).state).toBe('DIVERTED');
    expect(evaluateRisk({ ...base, live1: run1(0, { state: 'DIVERTED' }) }).state).toBe('DIVERTED');
    expect(evaluateRisk({ ...base, live1: run1(30, { state: 'DIVERTED', divertedSkips: ['ZZZ'] }) }).state).toBe('ON_TRACK');
    expect(evaluateRisk({ ...base, live1: live('99921', { state: 'NOT_STARTED', divertedSkips: ['NZM'] }) }).state).toBe('DIVERTED'); // known before it starts
  });

  it('train 1 no longer calls where the traveller boards', () => {
    expect(evaluateRisk({ ...base, live1: live('99921', { state: 'NOT_STARTED', divertedSkips: ['AAA'] }) })).toMatchObject({ state: 'DIVERTED', reason: 'DIVERTED_1' });
  });

  it('train 2 diverted past where you get on or off', () => {
    const at = (divertedSkips: string[]) => evaluateRisk({ ...base, live2: live('99922', { state: 'NOT_STARTED', divertedSkips }) });
    expect(at([base.departStn])).toMatchObject({ state: 'DIVERTED', reason: 'DIVERTED_2' });
    expect(at(['ZZT'])).toMatchObject({ state: 'DIVERTED', reason: 'DIVERTED_2', skips: ['ZZT'] });
    expect(at(['ZZZ']).state).not.toBe('DIVERTED');
  });

  it('MISSED: train 2 actually departed, train 1 not arrived', () => {
    const r = evaluateRisk({
      ...base,
      now: '2026-12-20T02:05:00Z',
      live1: run1(150, { observedAt: '2026-12-20T02:00:00Z' }),
      live2: live('99922', { observedAt: '2026-12-20T02:00:00Z', departedStations: { NDLS: '2026-12-20T02:01:00Z' } }),
    });
    expect(r).toMatchObject({ state: 'MISSED', detection: 'L2_DEPARTED_STATIONS' });
  });

  it('MISSED by the time rule when there are no actual times', () => {
    const r = evaluateRisk({
      ...base,
      now: '2026-12-20T02:20:00Z',
      live1: run1(150, { observedAt: '2026-12-20T02:15:00Z' }),
      live2: live('99922', { observedAt: '2026-12-20T02:15:00Z', lastStn: 'NDLS' }),
    });
    expect(r).toMatchObject({ state: 'MISSED', detection: 'L2_TIME' });
  });

  it('MISSED when train 1 arrived after the last safe moment', () => {
    const r = evaluateRisk({
      ...base,
      now: '2026-12-20T02:30:00Z',
      live1: run1(100, { state: 'ARRIVED', observedAt: '2026-12-20T02:25:00Z' }), // arr 01:40 > 01:15
      live2: live('99922', { observedAt: '2026-12-20T02:25:00Z', lastStn: 'CNB' }),
    });
    expect(r).toMatchObject({ state: 'MISSED', detection: 'L2_LAST_STN+L1_ARRIVED' });
  });

  it('DONE when train 1 arrived in time and train 2 left', () => {
    const r = evaluateRisk({
      ...base,
      now: '2026-12-20T02:30:00Z',
      live1: run1(20, { lastStn: 'ZZZ', observedAt: '2026-12-20T02:25:00Z' }),
      live2: live('99922', { observedAt: '2026-12-20T02:25:00Z', lastStn: 'CNB' }),
    });
    expect(r).toMatchObject({ state: 'DONE', detection: 'L2_LAST_STN+L1_LAST_STN' });
  });

  it('train 1 arrived, train 2 not yet left: no projection, normal slack state', () => {
    const r = evaluateRisk({
      ...base,
      now: '2026-12-20T01:00:00Z',
      live1: run1(40, { lastStn: 'NZM', observedAt: '2026-12-20T00:55:00Z' }),
      trend1PerHour: 60,
    });
    expect(r).toMatchObject({ state: 'ON_TRACK', slackMin: 35, slackLowMin: 25 });
  });
});

describe('stale flag and dataAsOf', () => {
  it('flags data older than the limit, reports the oldest observation', () => {
    const old = run1(30, { observedAt: '2026-12-19T21:30:00Z' });
    expect(evaluateRisk({ ...base, live1: old })).toMatchObject({ stale: true, dataAsOf: '2026-12-19T21:30:00Z' });
    expect(evaluateRisk({ ...base, live1: old, staleAfterMin: 40 }).stale).toBe(false);
  });

  it('never calls the data old because train 1 arrived hours ago', () => {
    const now = '2026-12-20T01:30:00Z';
    const done = run1(0, { state: 'ARRIVED', lastStn: 'NZM', observedAt: '2026-12-19T14:00:00Z' });
    const l2 = live('99922', { state: 'NOT_STARTED', observedAt: '2026-12-20T01:28:00Z' });
    expect(evaluateRisk({ ...base, now, live1: done, live2: l2 })).toMatchObject({ stale: false, dataAsOf: '2026-12-20T01:28:00Z' });
  });
});

describe('trendPerHour', () => {
  it('slope over the last 120 min, 0 with fewer than 2 points', () => {
    const now = '2026-12-19T22:00:00Z';
    expect(trendPerHour([{ observedAt: '2026-12-19T21:00:00Z', delayMin: 30 }], now)).toBe(0);
    expect(
      trendPerHour(
        [
          { observedAt: '2026-12-19T19:00:00Z', delayMin: 0 }, // older than 120 min, ignored
          { observedAt: '2026-12-19T20:30:00Z', delayMin: 30 },
          { observedAt: '2026-12-19T21:30:00Z', delayMin: 60 },
        ],
        now,
      ),
    ).toBe(30);
  });

  it('readings minutes apart are noise, not a trend', () => {
    const obs = [{ observedAt: '2026-12-19T21:50:00Z', delayMin: 5 }, { observedAt: '2026-12-19T21:56:00Z', delayMin: 14 }];
    expect(trendPerHour(obs, '2026-12-19T22:00:00Z')).toBe(0);
  });
});
