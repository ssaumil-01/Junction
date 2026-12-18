import { describe, expect, it } from 'vitest';
import { FakeProvider } from '../src/providers/fake';
import { fixedClock } from '../src/lib/clock';
import { UpstreamError, type LiveStatus } from '../src/providers/types';

const obs = (observedAt: string, delayMin: number): LiveStatus => ({
  trainNo: '99931', runDate: '2026-12-19', observedAt, state: 'RUNNING', delayMin,
});

const script = {
  schedules: { '99931': { trainNo: '99931', trainName: 'Fake', runDays: ['SAT' as const], stops: [] } },
  live: { '99931#2026-12-19': [obs('2026-12-19T10:00:00Z', 10), obs('2026-12-19T10:30:00Z', 40)] },
  failures: [{ call: 'live:99931#2026-12-19', from: '2026-12-19T11:00:00Z', until: '2026-12-19T11:15:00Z', status: 429 }],
};

describe('FakeProvider', () => {
  it('returns the latest observation at or before now', async () => {
    const p = new FakeProvider(script, fixedClock('2026-12-19T10:45:00Z'));
    expect((await p.getLive('99931', '2026-12-19')).delayMin).toBe(40);
    expect(p.calls).toEqual(['live:99931#2026-12-19']);
  });

  it('before any observation the train has not started', async () => {
    const p = new FakeProvider(script, fixedClock('2026-12-19T09:00:00Z'));
    expect(await p.getLive('99931', '2026-12-19')).toMatchObject({ state: 'NOT_STARTED', delayMin: 0, observedAt: '2026-12-19T09:00:00Z' });
  });

  it('throws scripted upstream failures inside their window', async () => {
    const p = new FakeProvider(script, fixedClock('2026-12-19T11:05:00Z'));
    await expect(p.getLive('99931', '2026-12-19')).rejects.toMatchObject({ status: 429 });
    const later = new FakeProvider(script, fixedClock('2026-12-19T11:15:00Z'));
    expect((await later.getLive('99931', '2026-12-19')).delayMin).toBe(40);
  });

  it('unknown schedule is a 404 UpstreamError; boards and between default to empty', async () => {
    const p = new FakeProvider(script, fixedClock('2026-12-19T10:00:00Z'));
    await expect(p.getSchedule('99999')).rejects.toBeInstanceOf(UpstreamError);
    expect((await p.getSchedule('99931')).trainName).toBe('Fake');
    expect((await p.getStationBoard('NDLS')).entries).toEqual([]);
    expect(await p.getTrainsBetween('NDLS', 'LKO', '2026-12-19')).toEqual([]);
  });
});
