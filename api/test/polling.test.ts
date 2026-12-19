import { describe, expect, it } from 'vitest';
import { nextPoll, staleLimitMin } from '../src/core/polling';
import { addMinutes } from '../src/core/runDate';

const now = '2026-12-19T10:02:00Z';
const inMin = (m: number) => addMinutes(now, m);

describe('nextPoll', () => {
  it.each([
    [13 * 60, 30, '2026-12-19T10:30:00Z'],
    [12 * 60, 15, '2026-12-19T10:15:00Z'],
    [5 * 60, 15, '2026-12-19T10:15:00Z'],
    [4 * 60, 5, '2026-12-19T10:05:00Z'],
    [59, 5, '2026-12-19T10:05:00Z'],
    [-20, 5, '2026-12-19T10:05:00Z'],
  ])('%i min to connection -> every %i min, next %s (aligned to 5-min tick)', (m, interval, at) => {
    expect(nextPoll({ now, connectionAt: inMin(m) })).toEqual({ intervalMin: interval, nextPollAt: at });
  });

  it('is due again on the very next watcher tick when polling every 5 min', () => {
    const tick = '2026-12-19T10:02:31Z';
    expect(nextPoll({ now: tick, connectionAt: inMin(60) })!.nextPollAt <= '2026-12-19T10:07:31Z').toBe(true);
  });

  it('stops 30 min after the connection', () => {
    expect(nextPoll({ now, connectionAt: inMin(-31) })).toBeNull();
  });

  it('waits until the poll window opens (leg 2: 4 h before departure)', () => {
    expect(nextPoll({ now, connectionAt: inMin(10 * 60), pollFrom: inMin(6 * 60 + 1) })?.nextPollAt).toBe('2026-12-19T16:00:00Z');
  });

  it('quota > 80% doubles the interval', () => {
    expect(nextPoll({ now, connectionAt: inMin(180), quotaUsedFrac: 0.85 })).toEqual({ intervalMin: 10, nextPollAt: '2026-12-19T10:10:00Z' });
  });

  it('quota > 95% only polls within the last hour', () => {
    expect(nextPoll({ now, connectionAt: inMin(180), quotaUsedFrac: 0.96 })?.nextPollAt).toBe('2026-12-19T12:00:00Z');
    expect(nextPoll({ now, connectionAt: inMin(40), quotaUsedFrac: 0.96 })?.nextPollAt).toBe('2026-12-19T10:05:00Z');
  });
});

describe('staleLimitMin', () => {
  it('is 25 min, or interval + 10 for slow polling', () => {
    expect(staleLimitMin(5)).toBe(25);
    expect(staleLimitMin(60)).toBe(70);
  });
});
