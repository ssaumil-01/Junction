import type { State, Train, TripView } from '../src/lib/api';

// Synthetic trains (99xxx), never shown as real data.
export const T1: Train = {
  trainNo: '99901', trainName: 'Test One', runDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'],
  stops: [
    { code: 'LKO', name: 'Lucknow', day: 1, arr: null, dep: '20:00' },
    { code: 'CNB', name: 'Kanpur Central', day: 1, arr: '22:00', dep: '22:05' },
    { code: 'NDLS', name: 'New Delhi', day: 2, arr: '06:00', dep: null },
  ],
};
export const T2: Train = {
  trainNo: '99902', trainName: 'Test Two', runDays: T1.runDays,
  stops: [
    { code: 'NDLS', name: 'New Delhi', day: 1, arr: null, dep: '08:00' },
    { code: 'BPL', name: 'Bhopal', day: 1, arr: '15:00', dep: null },
  ],
};

export function view(state: State = 'ON_TRACK', over: Partial<TripView> = {}): TripView {
  return {
    tripId: 'TRIPaaaaaaaaaaaaaaaaa',
    isOwner: true,
    legs: [
      { trainNo: '99901', trainName: 'Test One', runDate: '2026-12-18', fromStn: 'LKO', toStn: 'NDLS', schedArr: '2026-12-19T00:30:00Z', eta: '2026-12-19T01:10:00Z', delayMin: 40, ntesUrl: 'https://enquiry.indianrail.gov.in/mntes/' },
      { trainNo: '99902', trainName: 'Test Two', runDate: '2026-12-19', fromStn: 'NDLS', toStn: 'BPL', schedDep: '2026-12-19T02:30:00Z', etd: '2026-12-19T02:30:00Z', delayMin: 0, etaFinal: '2026-12-19T09:30:00Z', ntesUrl: 'https://enquiry.indianrail.gov.in/mntes/' },
    ],
    change: { arriveStn: 'NDLS', departStn: 'NDLS', sameStation: true, requiredTransferMin: 25, mode: 'walk' },
    status: {
      state, stale: false, slackMin: 55, slackLowMin: 40, slackHighMin: 70, reason: 'LEG1_DELAY',
      computedAt: '2026-12-18T20:00:00Z', dataAsOf: '2026-12-18T20:00:00Z', source: 'RailRadar',
    },
    names: { LKO: 'Lucknow', NDLS: 'New Delhi', BPL: 'Bhopal' },
    replay: false,
    ...over,
  };
}

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export const apiError = (status: number, code: string, message = code, details: Record<string, unknown> = {}) => json({ error: { code, message, details } }, status);
