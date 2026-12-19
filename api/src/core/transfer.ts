// Change point and transfer time (TRD §7.1, BACKEND_SCHEMA §6.1/6.2).
import buffers from '../data/station-buffers.json';
import groups from '../data/station-groups.json';
import type { TrainSchedule } from '../providers/types';

const FOG_MARGIN_MIN = 10;
const UNKNOWN_PAIR_MIN = 60; // BACKEND_SCHEMA §6.2 fallback (cab, "rough estimate")

export interface ChangeInfo {
  arriveStn: string;
  departStn: string;
  sameStation: boolean;
  cityGroup: string | null;
  baseTransferMin: number;
  mode: 'walk' | 'metro' | 'cab';
  estimate: 'estimated' | 'rough';
}

type Group = { stations: string[]; transfers: { a: string; b: string; metro: number; cab: number }[] };
const GROUPS = groups as Record<string, Group>;

function groupOf(code: string): string | null {
  for (const [name, g] of Object.entries(GROUPS)) if (g.stations.includes(code)) return name;
  return null;
}

/** Every station of this station's city (itself when it has no group). */
export function cityStations(code: string): string[] {
  const g = groupOf(code);
  return g ? GROUPS[g]!.stations : [code];
}

/** Base transfer between where train 1 arrives and train 2 leaves; null if not the same city. */
export function transferBetween(arriveStn: string, departStn: string): ChangeInfo | null {
  const cityGroup = groupOf(arriveStn);
  const base = { arriveStn, departStn, cityGroup };
  if (arriveStn === departStn) {
    const min = buffers.large.stations.includes(arriveStn) ? buffers.large.minutes : buffers.default;
    return { ...base, sameStation: true, baseTransferMin: min, mode: 'walk', estimate: 'estimated' };
  }
  if (!cityGroup || groupOf(departStn) !== cityGroup) return null;
  const t = GROUPS[cityGroup]!.transfers.find(
    (x) => (x.a === arriveStn && x.b === departStn) || (x.a === departStn && x.b === arriveStn),
  );
  // Unknown pair: assume cab and still add the fog margin (safer for the traveller).
  if (!t) {
    return { ...base, sameStation: false, baseTransferMin: UNKNOWN_PAIR_MIN + FOG_MARGIN_MIN, mode: 'cab', estimate: 'rough' };
  }
  const metro = t.metro <= t.cab;
  return {
    ...base,
    sameStation: false,
    baseTransferMin: (metro ? t.metro : t.cab) + FOG_MARGIN_MIN,
    mode: metro ? 'metro' : 'cab',
    estimate: 'estimated',
  };
}

/** Every place train 1 (after boarding) meets train 2 (where it still departs): same station or same city. */
export function findChangeOptions(t1: TrainSchedule, boardStn: string, t2: TrainSchedule): ChangeInfo[] {
  const from = t1.stops.findIndex((s) => s.code === boardStn);
  if (from < 0) return [];
  const arrivals = t1.stops.slice(from + 1).filter((s) => s.arr);
  const departures = t2.stops.filter((s) => s.dep);
  const out: ChangeInfo[] = [];
  for (const a of arrivals)
    for (const d of departures) {
      const c = transferBetween(a.code, d.code);
      if (c) out.push(c);
    }
  return out;
}
