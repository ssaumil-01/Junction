import { describe, expect, it } from 'vitest';
import { findChangeOptions, transferBetween } from '../src/core/transfer';
import type { TrainSchedule } from '../src/providers/types';

const sched = (trainNo: string, codes: string[]): TrainSchedule => ({
  trainNo,
  trainName: trainNo,
  runDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'],
  stops: codes.map((code, i) => ({
    code,
    name: code,
    day: 1,
    arr: i === 0 ? null : `0${i}:00`,
    dep: i === codes.length - 1 ? null : `0${i}:10`,
  })),
});

describe('transferBetween', () => {
  it('same large station uses the large buffer, no fog margin', () => {
    expect(transferBetween('NDLS', 'NDLS')).toEqual({
      arriveStn: 'NDLS', departStn: 'NDLS', sameStation: true, cityGroup: 'DELHI',
      baseTransferMin: 25, mode: 'walk', estimate: 'estimated',
    });
  });
  it('same small station uses the default buffer', () => {
    expect(transferBetween('XYZ', 'XYZ')).toMatchObject({ sameStation: true, cityGroup: null, baseTransferMin: 15 });
  });
  it('NZM -> NDLS: shorter of metro/cab (tie -> metro) + 10 fog margin, either order', () => {
    expect(transferBetween('NZM', 'NDLS')).toMatchObject({
      sameStation: false, cityGroup: 'DELHI', baseTransferMin: 45, mode: 'metro', estimate: 'estimated',
    });
    expect(transferBetween('NDLS', 'DEE')).toMatchObject({ baseTransferMin: 40, mode: 'cab' });
  });
  it('same city without data falls back to 60 cab + 10, rough estimate', () => {
    expect(transferBetween('LKO', 'LJN')).toMatchObject({ baseTransferMin: 70, mode: 'cab', estimate: 'rough' });
  });
  it('different cities -> null', () => {
    expect(transferBetween('NDLS', 'LKO')).toBeNull();
  });
});

describe('findChangeOptions', () => {
  it('finds same-station and same-city points after boarding, only where train 2 departs', () => {
    const t1 = sched('99911', ['SBC', 'BPL', 'NZM', 'NDLS']);
    const t2 = sched('99912', ['NDLS', 'CNB', 'LKO']);
    const opts = findChangeOptions(t1, 'SBC', t2).map((o) => `${o.arriveStn}>${o.departStn}`);
    expect(opts.sort()).toEqual(['NDLS>NDLS', 'NZM>NDLS']);
  });
  it('ignores stops before boarding and train 2 last stop', () => {
    const t1 = sched('99913', ['CNB', 'LKO', 'GKP']);
    const t2 = sched('99914', ['PNBE', 'CNB']); // CNB is train 2's last stop
    expect(findChangeOptions(t1, 'LKO', t2)).toEqual([]);
  });
});
