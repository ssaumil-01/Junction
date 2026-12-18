// Connection preview (BACKEND_SCHEMA §3.5, APP_FLOW S1–S2): where the two trains meet and how much time there is.
import { ApiError } from '../lib/errors';
import type { IsoUtc, LocalDate, TrainSchedule } from '../providers/types';
import { findLeg2Run, findStop, leg1Run, minutesBetween, stopIndex, stopTimes, addMinutes } from './runDate';
import { findChangeOptions, type ChangeInfo } from './transfer';

export interface PreviewRequest {
  leg1: { trainNo: string; boardStn: string; boardDate: LocalDate };
  leg2: { trainNo: string; alightStn: string };
}
export interface ConnectionOption extends ChangeInfo {
  optionId: string;
  leg1RunDate: LocalDate;
  leg2RunDate: LocalDate;
  schedArrChange: IsoUtc;
  schedDepChange: IsoUtc;
  schedSlackMin: number;
}

const label = (s: TrainSchedule, code: string) => `${findStop(s, code)?.name ?? code} (${code})`;

export function previewConnection(req: PreviewRequest, t1: TrainSchedule, t2: TrainSchedule): { options: ConnectionOption[]; warnings: string[] } {
  if (req.leg1.trainNo === req.leg2.trainNo) throw new ApiError('SAME_TRAIN', undefined, 'Enter your second train.');

  const run1 = leg1Run(t1, req.leg1.boardStn, req.leg1.boardDate);
  if (!run1.ok && run1.code === 'STATION_NOT_ON_ROUTE') {
    throw new ApiError('VALIDATION', `Train ${t1.trainNo} doesn't leave from ${req.leg1.boardStn}.`, undefined, { field: 'leg1.boardStn' });
  }
  if (!run1.ok) {
    throw new ApiError('NOT_RUNNING_ON_DATE', `Train ${t1.trainNo} doesn't leave ${label(t1, req.leg1.boardStn)} on ${req.leg1.boardDate}.`, undefined, { nextRunDate: run1.nextBoardDate });
  }
  const alightIdx = stopIndex(t2, req.leg2.alightStn);
  if (alightIdx < 0) throw new ApiError('VALIDATION', `Train ${t2.trainNo} doesn't stop at ${req.leg2.alightStn}.`, undefined, { field: 'leg2.alightStn' });

  const changes = findChangeOptions(t1, req.leg1.boardStn, t2);
  if (!changes.length) throw new ApiError('NO_CONNECTION_POINT');

  const seen = new Set<string>();
  const options: ConnectionOption[] = [];
  let impossible = 0;
  let alightTooEarly: string | null = null;
  for (const c of changes) {
    const optionId = `${c.arriveStn}>${c.departStn}`;
    if (seen.has(optionId)) continue;
    seen.add(optionId);
    if (stopIndex(t2, c.departStn) >= alightIdx) {
      alightTooEarly ??= c.departStn;
      continue;
    }
    const arr = stopTimes(findStop(t1, c.arriveStn)!, run1.runDate).arr!;
    const run2 = findLeg2Run(t2, c.departStn, addMinutes(arr, c.baseTransferMin));
    if (!run2) {
      impossible++;
      continue;
    }
    options.push({
      optionId, ...c, leg1RunDate: run1.runDate, leg2RunDate: run2.runDate,
      schedArrChange: arr, schedDepChange: run2.schedDep,
      schedSlackMin: Math.round(minutesBetween(arr, run2.schedDep) - c.baseTransferMin),
    });
  }
  if (!options.length && impossible) throw new ApiError('IMPOSSIBLE_ON_SCHEDULE');
  if (!options.length && alightTooEarly) {
    throw new ApiError('VALIDATION', `Pick a station after ${label(t2, alightTooEarly)}.`, undefined, { field: 'leg2.alightStn' });
  }
  if (!options.length) throw new ApiError('NO_CONNECTION_POINT');
  // APP_FLOW S2: most scheduled spare time first, then same station before same city.
  options.sort((a, b) => b.schedSlackMin - a.schedSlackMin || Number(b.sameStation) - Number(a.sameStation));
  return { options, warnings: [] };
}
