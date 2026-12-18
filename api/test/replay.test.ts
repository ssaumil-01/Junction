import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fixedClock } from '../src/lib/clock';
import { ReplayProvider, type ReplayFrame } from '../src/providers/replay';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/railradar/${name}.json`, import.meta.url), 'utf8'));

// Two recorded live frames for 12627: one 40 min late, a later one edited to 55 min.
const later = fx('live-12627');
later.data.delayMinutes = 55;
later.data.lastUpdatedAt = '2026-12-18T17:10:00+05:30';
const frames: ReplayFrame[] = [
  { endpoint: 'schedule', key: '12951', observedAt: '2026-12-18T11:07:00Z', body: fx('schedule-12951') },
  { endpoint: 'live', key: '12627#2026-12-17', observedAt: '2026-12-18T11:07:10Z', body: fx('live-12627') },
  { endpoint: 'live', key: '12627#2026-12-17', observedAt: '2026-12-18T11:40:00Z', body: later },
  { endpoint: 'board', key: 'NDLS', observedAt: '2026-12-18T11:07:00Z', body: fx('board-NDLS') },
  { endpoint: 'between', key: 'NDLS#LKO#2026-12-19', observedAt: '2026-12-18T11:07:00Z', body: fx('between-NDLS-LKO') },
];
const source = async (endpoint: string, key: string) => frames.filter((f) => f.endpoint === endpoint && f.key === key);
const at = (iso: string) => new ReplayProvider(source, fixedClock(iso));

describe('ReplayProvider', () => {
  it('serves the latest recorded frame at or before the replay clock', async () => {
    expect((await at('2026-12-18T11:20:00Z').getLive('12627', '2026-12-17')).delayMin).toBe(40);
    expect((await at('2026-12-18T12:00:00Z').getLive('12627', '2026-12-17')).delayMin).toBe(55);
  });

  it('fails like a missing upstream before the first frame, so the watcher marks data stale', async () => {
    await expect(at('2026-12-18T10:00:00Z').getLive('12627', '2026-12-17')).rejects.toMatchObject({ status: 503 });
  });

  it('serves schedules whenever they were recorded (they do not change)', async () => {
    expect((await at('2026-12-18T00:00:00Z').getSchedule('12951')).stops).toHaveLength(8);
  });

  it('maps boards and trains-between with the RailRadar mappers', async () => {
    const p = at('2026-12-18T11:30:00Z');
    expect((await p.getStationBoard('NDLS')).observedAt).toBe('2026-12-18T11:07:00Z');
    expect((await p.getTrainsBetween('NDLS', 'LKO', '2026-12-19'))[0]!.trainNo).toBe('20504');
  });

  it('answers 404 for a train it never recorded', async () => {
    await expect(at('2026-12-18T12:00:00Z').getSchedule('11111')).rejects.toMatchObject({ status: 404 });
  });
});
