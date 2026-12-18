import { describe, expect, it } from 'vitest';
import { previewConnection } from '../src/core/preview';
import type { TrainSchedule, Weekday } from '../src/providers/types';

const ALL: Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
// Synthetic trains (99xxx), never shown as real data.
const t1 = (runDays = ALL): TrainSchedule => ({
  trainNo: '99901', trainName: 'Test One', runDays,
  stops: [
    { code: 'LKO', name: 'Lucknow', day: 1, arr: null, dep: '20:00' },
    { code: 'CNB', name: 'Kanpur', day: 1, arr: '22:00', dep: '22:05' },
    { code: 'NZM', name: 'Nizamuddin', day: 2, arr: '05:00', dep: '05:10' },
    { code: 'NDLS', name: 'New Delhi', day: 2, arr: '06:00', dep: null },
  ],
});
const t2 = (runDays = ALL): TrainSchedule => ({
  trainNo: '99902', trainName: 'Test Two', runDays,
  stops: [
    { code: 'NDLS', name: 'New Delhi', day: 1, arr: null, dep: '08:00' },
    { code: 'AGC', name: 'Agra', day: 1, arr: '10:00', dep: '10:05' },
    { code: 'BPL', name: 'Bhopal', day: 1, arr: '15:00', dep: null },
  ],
});
const req = (over: { boardStn?: string; boardDate?: string; alightStn?: string } = {}) => ({
  leg1: { trainNo: '99901', boardStn: over.boardStn ?? 'LKO', boardDate: over.boardDate ?? '2026-12-18' },
  leg2: { trainNo: '99902', alightStn: over.alightStn ?? 'BPL' },
});
const err = (f: () => unknown) => { try { f(); } catch (e) { return e as { code: string; message: string; details: Record<string, unknown> }; } throw new Error('no error'); };

describe('previewConnection', () => {
  it('finds a same-city and a same-station change, most spare time first', () => {
    const { options, warnings } = previewConnection(req(), t1(), t2());
    expect(warnings).toEqual([]);
    expect(options.map((o) => o.optionId)).toEqual(['NZM>NDLS', 'NDLS>NDLS']);
    expect(options[0]).toEqual({
      optionId: 'NZM>NDLS', arriveStn: 'NZM', departStn: 'NDLS', sameStation: false, cityGroup: 'DELHI',
      baseTransferMin: 45, mode: 'metro', estimate: 'estimated',
      leg1RunDate: '2026-12-18', leg2RunDate: '2026-12-19',
      schedArrChange: '2026-12-18T23:30:00Z', schedDepChange: '2026-12-19T02:30:00Z', schedSlackMin: 135,
    });
    expect(options[1]).toMatchObject({ sameStation: true, baseTransferMin: 25, mode: 'walk', schedSlackMin: 95 });
  });

  it('refuses the same train twice', () => {
    expect(err(() => previewConnection({ ...req(), leg2: { trainNo: '99901', alightStn: 'NDLS' } }, t1(), t1())).code).toBe('SAME_TRAIN');
  });

  it('says when train 1 does not leave that station on that date, with the next date', () => {
    const e = err(() => previewConnection(req(), t1(['MON']), t2()));
    expect(e.code).toBe('NOT_RUNNING_ON_DATE');
    expect(e.details.nextRunDate).toBe('2026-12-21');
  });

  it('flags a boarding station that is not on train 1', () => {
    const e = err(() => previewConnection(req({ boardStn: 'XYZ' }), t1(), t2()));
    expect(e.code).toBe('VALIDATION');
    expect(e.details.field).toBe('leg1.boardStn');
  });

  it('finds no connection point when the trains never meet', () => {
    const far: TrainSchedule = { ...t2(), stops: [{ code: 'BPL', name: 'Bhopal', day: 1, arr: null, dep: '08:00' }, { code: 'JBP', name: 'Jabalpur', day: 1, arr: '14:00', dep: null }] };
    expect(err(() => previewConnection(req({ alightStn: 'JBP' }), t1(), far)).code).toBe('NO_CONNECTION_POINT');
  });

  it('calls it impossible when train 2 has no run soon after train 1 arrives', () => {
    // Train 1 reaches Delhi Sat 19 Dec; train 2 only runs on Wednesdays (more than 2 days later).
    expect(err(() => previewConnection(req(), t1(), t2(['WED']))).code).toBe('IMPOSSIBLE_ON_SCHEDULE');
  });

  it('asks for a get-off station after the change station', () => {
    const e = err(() => previewConnection(req({ alightStn: 'NDLS' }), t1(), t2()));
    expect(e.code).toBe('VALIDATION');
    expect(e.message).toBe('Pick a station after New Delhi (NDLS).');
    expect(e.details.field).toBe('leg2.alightStn');
  });

  it('only offers change stations after where you get on', () => {
    const { options } = previewConnection(req({ boardStn: 'NZM', boardDate: '2026-12-19' }), t1(), t2());
    expect(options.map((o) => o.optionId)).toEqual(['NDLS>NDLS']);
  });
});
