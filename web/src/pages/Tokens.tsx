import { StatusCard } from '../components/StatusCard';
import type { State, TripView } from '../lib/api';

// Dev-only page (/dev/tokens) to review every status at once. Not included in production builds.
// Sample content only: these are not real trains.
const ntesUrl = 'https://enquiry.indianrail.gov.in/mntes/';
const at = '2026-12-19T02:30:00Z';
const sample = (state: State, slackMin: number): TripView => ({
  tripId: state, isOwner: false, names: { NDLS: 'New Delhi' }, replay: false,
  legs: [
    { trainNo: '99901', trainName: 'Sample One', runDate: '2026-12-18', fromStn: 'LKO', toStn: 'NDLS', schedArr: at, eta: at, delayMin: 40, ntesUrl },
    { trainNo: '99902', trainName: 'Sample Two', runDate: '2026-12-19', fromStn: 'NDLS', toStn: 'BPL', schedDep: at, etd: at, delayMin: 0, etaFinal: at, ntesUrl },
  ],
  change: { arriveStn: 'NDLS', departStn: 'NDLS', sameStation: true, requiredTransferMin: 25, mode: 'walk' },
  status: { state, stale: false, slackMin, slackLowMin: slackMin - 20, slackHighMin: slackMin + 20, reason: '', computedAt: at, source: 'Replay' },
});
const STATES: [State, number][] = [
  ['NOT_STARTED', 85], ['ON_TRACK', 62], ['TIGHT', 18], ['AT_RISK', 6], ['LIKELY_MISS', -15], ['LIKELY_MISS', -60], ['MISSED', 0], ['DONE', 0], ['CANCELLED', 0], ['DIVERTED', 0], ['RESCHEDULED', 70],
];

export const Tokens = () => <>{STATES.map(([s, n]) => <StatusCard key={s + n} view={sample(s, n)} />)}</>;
