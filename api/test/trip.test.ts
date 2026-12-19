import { describe, expect, it } from 'vitest';
import { previewConnection } from '../src/core/preview';
import { buildTrip, tripView } from '../src/core/trip';
import type { TrainSchedule, Weekday } from '../src/providers/types';

const ALL: Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
// Synthetic trains (99xxx), never shown as real data.
const t1: TrainSchedule = {
  trainNo: '99901', trainName: 'Test One', runDays: ALL,
  stops: [
    { code: 'LKO', name: 'Lucknow', day: 1, arr: null, dep: '20:00' },
    { code: 'NDLS', name: 'New Delhi', day: 2, arr: '06:00', dep: null },
  ],
};
const t2: TrainSchedule = {
  trainNo: '99902', trainName: 'Test Two', runDays: ALL,
  stops: [
    { code: 'NDLS', name: 'New Delhi', day: 1, arr: null, dep: '08:00' },
    { code: 'BPL', name: 'Bhopal', day: 1, arr: '15:00', dep: null },
  ],
};
const req = { leg1: { trainNo: '99901', boardStn: 'LKO', boardDate: '2026-12-18' }, leg2: { trainNo: '99902', alightStn: 'BPL' } };
const now = new Date('2026-12-18T09:00:00Z');
const option = previewConnection(req, t1, t2).options[0]!;
const choices = { extraBufferMin: 15 as const, linkedPnr: 'UNSURE' as const, ticketStatus2: 'CONFIRMED' as const, lang: 'hi' as const };
const { trip, watches } = buildTrip({ req, option, t1, t2, choices, tripId: 'T'.repeat(21), ownerTokenHash: 'h', now });

describe('buildTrip', () => {
  it('stores both legs with scheduled times from the chosen option', () => {
    expect(trip.legs).toEqual([
      { trainNo: '99901', trainName: 'Test One', runDate: '2026-12-18', boardStn: 'LKO', toStn: 'NDLS', schedDepBoard: '2026-12-18T14:30:00Z', schedArrChange: '2026-12-19T00:30:00Z', stops: ['LKO', 'NDLS'] },
      { trainNo: '99902', trainName: 'Test Two', runDate: '2026-12-19', fromStn: 'NDLS', toStn: 'BPL', schedDepChange: '2026-12-19T02:30:00Z', schedArrFinal: '2026-12-19T09:30:00Z', stops: ['NDLS', 'BPL'], strictRefund: false },
    ]);
  });

  it('starts NOT_STARTED with extra time added to the transfer', () => {
    expect(trip.status).toMatchObject({ state: 'NOT_STARTED', requiredTransferMin: 40, slackMin: 80, computedAt: now.toISOString() });
    expect(trip.candidateState).toBe('NOT_STARTED');
  });

  it('expires 48 h after the trip ends and never stores the owner token', () => {
    expect(trip.tripEndsAt).toBe('2026-12-19T09:30:00Z');
    expect(trip.expiresAt).toBe(Date.parse('2026-12-21T09:30:00Z') / 1000);
    expect(JSON.stringify(trip)).not.toMatch(/ownerToken"/);
  });

  it('watches each run until 12 h after its last stop, polling now', () => {
    expect(watches).toEqual([
      { trainNo: '99901', runDate: '2026-12-18', legIndex: 0, nextPollAt: now.toISOString(), watchUntil: '2026-12-19T12:30:00Z' },
      { trainNo: '99902', runDate: '2026-12-19', legIndex: 1, nextPollAt: now.toISOString(), watchUntil: '2026-12-19T21:30:00Z' },
    ]);
  });
});

describe('tripView', () => {
  it('hides owner settings from the family link', () => {
    const v = tripView(trip, { isOwner: false, now });
    expect(v.isOwner).toBe(false);
    expect('owner' in v).toBe(false);
    expect(v.status).toMatchObject({ state: 'NOT_STARTED', source: 'RailRadar' });
    expect(v.change).toMatchObject({ arriveStn: 'NDLS', departStn: 'NDLS', requiredTransferMin: 40 });
    expect(v.replay).toBe(false);
    expect(v.names).toEqual({ LKO: 'Lucknow', NDLS: 'New Delhi', BPL: 'Bhopal' });
  });

  it('shows owner settings and alert switches to the owner', () => {
    const v = tripView(trip, { isOwner: true, now, alerts: { push: true, email: false } });
    expect(v.owner).toEqual({ extraBufferMin: 15, linkedPnr: 'UNSURE', ticketStatus2: 'CONFIRMED', alerts: { push: true, email: false } });
  });

  it('carries a Decide-by block with its disclaimer', () => {
    const v = tripView(trip, { isOwner: false, now });
    expect(v.decideBy.show).toBe(false); // NOT_STARTED is not at risk
    expect(typeof v.decideBy.disclaimer).toBe('string');
  });
});
