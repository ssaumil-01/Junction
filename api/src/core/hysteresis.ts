// Hysteresis so alerts don't flip-flop (TRD §7.4).
import type { RiskState } from '../providers/types';

export interface HysteresisState {
  state: RiskState;
  candidateState: RiskState | null;
  candidateCount: number;
}

const LEVELS: RiskState[] = ['ON_TRACK', 'TIGHT', 'AT_RISK', 'LIKELY_MISS'];
const SEVERITY: Partial<Record<RiskState, number>> = { ON_TRACK: 0, TIGHT: 1, AT_RISK: 2, LIKELY_MISS: 3 };
/** Lowest slack of each state; "better" must clear it by 5 min. */
const LOWER_BOUND: Partial<Record<RiskState, number>> = { ON_TRACK: 30, TIGHT: 10, AT_RISK: 0 };
const BETTER_MARGIN_MIN = 5;

export function applyHysteresis(prev: HysteresisState, next: { state: RiskState; slackMin: number }): HysteresisState {
  const settled = (state: RiskState): HysteresisState => ({ state, candidateState: null, candidateCount: 0 });
  const from = SEVERITY[prev.state];
  let target = next.state;
  let to = SEVERITY[target];
  // NOT_STARTED and special/terminal states (either side) apply immediately.
  if (from === undefined || to === undefined) return settled(next.state);
  if (to === from) return settled(prev.state);
  if (to - from >= 2) return settled(next.state);
  // Not clearly past that state's limit: take the next better one that is, so an old "probably miss" can't stay stuck.
  while (to < from && next.slackMin < LOWER_BOUND[target]! + BETTER_MARGIN_MIN) {
    to++;
    target = LEVELS[to]!;
  }
  if (to === from) return settled(prev.state);

  const count = prev.candidateState === target ? prev.candidateCount + 1 : 1;
  return count >= 2 ? settled(target) : { state: prev.state, candidateState: target, candidateCount: count };
}
