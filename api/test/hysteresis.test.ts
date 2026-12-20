import { describe, expect, it } from 'vitest';
import { applyHysteresis, type HysteresisState } from '../src/core/hysteresis';

const at = (state: HysteresisState['state'], candidateState: HysteresisState['candidateState'] = null, candidateCount = 0): HysteresisState => ({
  state,
  candidateState,
  candidateCount,
});

describe('applyHysteresis', () => {
  it('same state clears any candidate', () => {
    expect(applyHysteresis(at('TIGHT', 'AT_RISK', 1), { state: 'TIGHT', slackMin: 20 })).toEqual(at('TIGHT'));
  });

  it('one level worse needs two agreeing evaluations', () => {
    const s1 = applyHysteresis(at('ON_TRACK'), { state: 'TIGHT', slackMin: 20 });
    expect(s1).toEqual(at('ON_TRACK', 'TIGHT', 1));
    expect(applyHysteresis(s1, { state: 'TIGHT', slackMin: 18 })).toEqual(at('TIGHT'));
  });

  it('two or more levels worse applies at once', () => {
    expect(applyHysteresis(at('ON_TRACK'), { state: 'AT_RISK', slackMin: 5 })).toEqual(at('AT_RISK'));
    expect(applyHysteresis(at('TIGHT', 'AT_RISK', 1), { state: 'LIKELY_MISS', slackMin: -5 })).toEqual(at('LIKELY_MISS'));
  });

  it('getting better needs 2 evaluations AND slack 5 min past the new state threshold', () => {
    // AT_RISK -> TIGHT needs slack >= 15
    const noMargin = applyHysteresis(at('AT_RISK'), { state: 'TIGHT', slackMin: 12 });
    expect(noMargin).toEqual(at('AT_RISK'));
    const s1 = applyHysteresis(at('AT_RISK'), { state: 'TIGHT', slackMin: 15 });
    expect(s1).toEqual(at('AT_RISK', 'TIGHT', 1));
    expect(applyHysteresis(s1, { state: 'TIGHT', slackMin: 16 })).toEqual(at('TIGHT'));
    // a dip below the margin resets the count
    expect(applyHysteresis(s1, { state: 'TIGHT', slackMin: 11 })).toEqual(at('AT_RISK'));
  });

  it('a better state that is not clear yet gives the next one that is, never a stuck warning', () => {
    const one = applyHysteresis({ state: 'LIKELY_MISS', candidateState: null, candidateCount: 0 }, { state: 'TIGHT', slackMin: 12 });
    expect(one).toEqual({ state: 'LIKELY_MISS', candidateState: 'AT_RISK', candidateCount: 1 });
    expect(applyHysteresis(one, { state: 'TIGHT', slackMin: 12 }).state).toBe('AT_RISK');
    expect(applyHysteresis({ state: 'LIKELY_MISS', candidateState: null, candidateCount: 0 }, { state: 'AT_RISK', slackMin: 3 })).toEqual({ state: 'LIKELY_MISS', candidateState: null, candidateCount: 0 });
  });

  it('a changed candidate restarts the count', () => {
    expect(applyHysteresis(at('LIKELY_MISS', 'AT_RISK', 1), { state: 'TIGHT', slackMin: 20 })).toEqual(at('LIKELY_MISS', 'TIGHT', 1));
  });

  it('NOT_STARTED and special/terminal states apply immediately', () => {
    expect(applyHysteresis(at('NOT_STARTED'), { state: 'TIGHT', slackMin: 20 })).toEqual(at('TIGHT'));
    expect(applyHysteresis(at('ON_TRACK', 'TIGHT', 1), { state: 'CANCELLED', slackMin: 40 })).toEqual(at('CANCELLED'));
    expect(applyHysteresis(at('AT_RISK'), { state: 'MISSED', slackMin: -3 })).toEqual(at('MISSED'));
  });
});
