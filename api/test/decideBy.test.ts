import { describe, expect, it } from 'vitest';
import { decideBy, reminderDue, strictRefund, type DecideInput } from '../src/core/decideBy';
import { addMinutes, formatIst } from '../src/core/runDate';

const d2s = '2026-12-20T03:45:00Z'; // 9:15 am IST, 20 Dec
const hoursBefore = (h: number) => addMinutes(d2s, -h * 60);
const base: DecideInput = {
  now: hoursBefore(10),
  d2s,
  ticketStatus2: 'CONFIRMED',
  linkedPnr: 'NO',
  delay2Min: 0,
  state: 'AT_RISK',
};
const ids = (r: ReturnType<typeof decideBy>) => r.lines.map((l) => l.ruleId);

describe('formatIst', () => {
  it('12-hour IST with day and month', () => {
    expect(formatIst('2026-12-19T19:45:00Z')).toBe('1:15 am, 20 Dec');
    expect(formatIst('2026-12-20T06:30:00Z')).toBe('12:00 pm, 20 Dec');
    expect(formatIst('2026-12-19T18:35:00Z')).toBe('12:05 am, 20 Dec');
  });
});

describe('decideBy slabs', () => {
  it.each([
    [100, 'CANCEL_GT_72H', 72, null],
    [50, 'CANCEL_72_24H', 24, 25],
    [10, 'CANCEL_24_8H', 8, 50],
  ] as const)('%i h before -> %s, deadline %i h before', (h, ruleId, dh, pct) => {
    const r = decideBy({ ...base, now: hoursBefore(h) });
    expect(r).toMatchObject({ ruleId, deadline: hoursBefore(dh), deductionPct: pct });
    expect(r.lines[0]).toMatchObject({ ruleId, checkedOn: '2026-12-19', status: 'OK' });
    expect(r.lines[0]!.sourceUrl).toMatch(/^https:\/\//);
  });

  it('50% slab text names the deadline and warns no refund after', () => {
    expect(decideBy(base).lines[0]!.text).toBe('Cancel before 1:15 am, 20 Dec: 50% of the fare is deducted. After that, no refund.');
  });

  it('exactly at the 8h boundary the window is closed', () => {
    expect(decideBy({ ...base, now: hoursBefore(8) })).toMatchObject({ ruleId: 'CANCEL_LT_8H', deadline: null, deductionPct: 100 });
  });
});

describe('trains with stricter refund rules', () => {
  it.each([
    [100, 'CANCEL_STRICT_GT_72H', 72, 25],
    [50, 'CANCEL_STRICT_72_8H', 8, 50],
    [10, 'CANCEL_STRICT_72_8H', 8, 50],
  ] as const)('%i h before -> %s, deadline %i h before, %i%%', (h, ruleId, dh, pct) => {
    const r = decideBy({ ...base, now: hoursBefore(h), strictRefund: true });
    expect(r).toMatchObject({ ruleId, deadline: hoursBefore(dh), deductionPct: pct });
    expect(ids(r)).toContain('STRICT_TRAIN');
  });
  it('is known by name; a Vande Bharat only when it runs overnight (sleeper)', () => {
    expect(strictRefund('SMVT Bengaluru - Alipur Duar Amrit Bharat Express', 3)).toBe(true);
    expect(strictRefund('Howrah - Kamakhya Vande Bharat Express', 2)).toBe(true);
    expect(strictRefund('New Delhi - Varanasi Vande Bharat Express', 1)).toBe(false);
    expect(strictRefund('Howrah Rajdhani Express', 2)).toBe(false);
  });
});

describe('decideBy context lines', () => {
  it('always has the TDR line and the disclaimer', () => {
    const r = decideBy(base);
    expect(ids(r)).toEqual(['CANCEL_24_8H', 'CHART', 'TDR']);
    expect(r.disclaimer).toContain('not official advice');
  });
  it('linked tickets, train 2 > 3h late (not at exactly 3h), cancelled', () => {
    expect(ids(decideBy({ ...base, linkedPnr: 'YES' }))).toContain('LINKED_PNR');
    expect(ids(decideBy({ ...base, delay2Min: 181 }))).toContain('LEG2_LATE_3H');
    expect(ids(decideBy({ ...base, delay2Min: 180 }))).not.toContain('LEG2_LATE_3H');
    expect(ids(decideBy({ ...base, state: 'CANCELLED' }))).toContain('CANCELLED_AUTO');
  });
  it('train 2 cancelled: never tells people to cancel it themselves; train 1 cancelled: train 2 still has its deadline', () => {
    const two = decideBy({ ...base, state: 'CANCELLED', train2Cancelled: true });
    expect(two).toMatchObject({ show: true, deadline: null });
    expect(ids(two)).toEqual(['CANCELLED_AUTO', 'TDR']);
    const one = decideBy({ ...base, state: 'CANCELLED' });
    expect(one).toMatchObject({ show: true, deadline: hoursBefore(8) });
  });
  it('RAC/WL: no deadline, RAC line first', () => {
    const r = decideBy({ ...base, ticketStatus2: 'RAC_WL' });
    expect(r.deadline).toBeNull();
    expect(ids(r)[0]).toBe('RAC_WL');
  });
  it('Not sure: deadline plus a caution line', () => {
    const r = decideBy({ ...base, ticketStatus2: 'UNSURE' });
    expect(r.deadline).toBe(hoursBefore(8));
    expect(ids(r)).toContain('UNSURE_STATUS');
  });
  it('shown only when at risk or likely to miss', () => {
    expect(decideBy(base).show).toBe(true);
    expect(decideBy({ ...base, state: 'LIKELY_MISS' }).show).toBe(true);
    expect(decideBy({ ...base, state: 'TIGHT' }).show).toBe(false);
  });
});

describe('reminderDue', () => {
  const deadline = hoursBefore(8);
  it('in the last hour before the deadline, AT_RISK or worse, once', () => {
    expect(reminderDue(addMinutes(deadline, -60), deadline, 'AT_RISK', false)).toBe(true);
    expect(reminderDue(addMinutes(deadline, -61), deadline, 'AT_RISK', false)).toBe(false);
    expect(reminderDue(deadline, deadline, 'AT_RISK', false)).toBe(false);
    expect(reminderDue(addMinutes(deadline, -30), deadline, 'TIGHT', false)).toBe(false);
    expect(reminderDue(addMinutes(deadline, -30), deadline, 'LIKELY_MISS', true)).toBe(false);
    expect(reminderDue(addMinutes(deadline, -30), null, 'LIKELY_MISS', false)).toBe(false);
  });
});
