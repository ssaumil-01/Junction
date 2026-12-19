import { describe, expect, it } from 'vitest';
import { previewConnection } from '../src/core/preview';
import { buildTrip } from '../src/core/trip';
import { trainPk, type TripItem, type WatchItem } from '../src/lib/db';
import { processWatch, refreshTrip, runWatcher, type WatcherDeps } from '../src/handlers/watcher';
import type { ReplayFrame } from '../src/providers/replay';
import { FakeProvider, type FakeScript } from '../src/providers/fake';
import type { LiveStatus, TrainSchedule, Weekday } from '../src/providers/types';

const ALL: Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
// Synthetic trains (99xxx), never shown as real data. Train 1 reaches NDLS 06:00 IST, train 2 leaves 08:00 IST.
const t1: TrainSchedule = {
  trainNo: '99901', trainName: 'Test One', runDays: ALL,
  stops: [
    { code: 'LKO', name: 'Lucknow', day: 1, arr: null, dep: '20:00' },
    { code: 'CNB', name: 'Kanpur', day: 1, arr: '22:00', dep: '22:05' },
    { code: 'NDLS', name: 'New Delhi', day: 2, arr: '06:00', dep: null },
  ],
};
const t2: TrainSchedule = {
  trainNo: '99902', trainName: 'Test Two', runDays: ALL,
  stops: [
    { code: 'NDLS', name: 'New Delhi', day: 1, arr: null, dep: '08:00' },
    { code: 'AGC', name: 'Agra', day: 1, arr: '10:00', dep: '10:05' },
    { code: 'BPL', name: 'Bhopal', day: 1, arr: '15:00', dep: null },
  ],
};
const W1 = 'TRAIN#99901#2026-12-18';
const W2 = 'TRAIN#99902#2026-12-19';
const L1 = '99901#2026-12-18';
const L2 = '99902#2026-12-19';
const run1 = (observedAt: string, delayMin: number, extra: Partial<LiveStatus> = {}): LiveStatus =>
  ({ trainNo: '99901', runDate: '2026-12-18', observedAt, state: 'RUNNING', delayMin, lastStn: 'LKO', ...extra });

function setup(script: FakeScript = {}, replay: TripItem['replay'] = null, frames: ReplayFrame[] = []) {
  let now = new Date('2026-12-18T09:00:00Z');
  const clock = { now: () => now };
  const req = { leg1: { trainNo: '99901', boardStn: 'LKO', boardDate: '2026-12-18' }, leg2: { trainNo: '99902', alightStn: 'BPL' } };
  const option = previewConnection(req, t1, t2).options[0]!;
  const choices = { extraBufferMin: 0 as const, linkedPnr: 'UNSURE' as const, ticketStatus2: 'CONFIRMED' as const, lang: 'en' as const };
  const built = buildTrip({ req, option, t1, t2, choices, tripId: 'T'.repeat(21), ownerTokenHash: 'h', now });

  if (replay) Object.assign(built.trip, { mode: 'REPLAY', replay });
  const trips = new Map<string, TripItem>([[built.trip.tripId, built.trip]]);
  const watches = new Map<string, WatchItem>();
  const obs = new Map<string, LiveStatus[]>();
  for (const s of built.watches) {
    const PK = trainPk(s.trainNo, s.runDate, replay?.set);
    watches.set(PK, { PK, trainNo: s.trainNo, runDate: s.runDate, version: 1, active: true, nextPollAt: s.nextPollAt, linkedTrips: 1, watchUntil: s.watchUntil, expiresAt: 0 });
  }
  const provider = new FakeProvider(script, clock);
  const subs = new Map<string, { SK: string; endpoint: string; p256dh: string; auth: string; createdAt: string }>([
    ['PUSH#abc', { SK: 'PUSH#abc', endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh: 'p', auth: 'a', createdAt: '2026-12-18T09:00:00Z' }],
  ]);
  const sent: { title: string; body: string; url: string; tag: string }[] = [];
  let pushStatus = 201;
  const mailed: string[] = [];
  let emailFails = false;
  const d: WatcherDeps = {
    clock, provider, quotaUsedFrac: () => 0,
    async push(_sub, payload) {
      if (pushStatus >= 400) throw Object.assign(new Error('push'), { statusCode: pushStatus });
      sent.push(JSON.parse(payload));
    },
    async email(to, n) {
      if (emailFails) throw new Error('ses');
      mailed.push(`${to} ${n.title}`);
    },
    db: {
      async dueWatches(at) { return [...watches.values()].filter((w) => w.active && w.nextPollAt <= at.toISOString()).sort((a, b) => a.nextPollAt.localeCompare(b.nextPollAt)); },
      async getWatch(pk) { return watches.get(pk); },
      async updateWatch(pk, version, f) {
        const w = watches.get(pk)!;
        if (w.version !== version) return false;
        watches.set(pk, { ...w, version: version + 1, nextPollAt: f.nextPollAt, consecutiveErrors: f.consecutiveErrors, ...(f.last ? { last: f.last } : {}), ...(f.finish ? { active: false } : {}) });
        return true;
      },
      async linkedTripIds() { return [...trips.keys()]; },
      async getTrip(id) { return trips.get(id); },
      async updateTrip(id, version, fields) {
        const t = trips.get(id)!;
        if (t.version !== version) return false;
        trips.set(id, { ...t, ...fields, version: version + 1 });
        return true;
      },
      async putObs(pk, o) { obs.set(pk, [...(obs.get(pk) ?? []), o]); },
      async claimNotification(id, state, statusVersion, max) {
        const t = trips.get(id)!;
        if (t.lastNotifiedState === state || (t.notifyCount ?? 0) >= max) return false;
        trips.set(id, { ...t, lastNotifiedState: state, lastNotifiedVersion: statusVersion, notifyCount: (t.notifyCount ?? 0) + 1 });
        return true;
      },
      async claimReminder(id, deadline) {
        const t = trips.get(id)!;
        if (t.remindedDeadline === deadline) return false;
        trips.set(id, { ...t, remindedDeadline: deadline });
        return true;
      },
      async getEmail() { return { email: 'a@example.com' }; },
      async listPush() { return [...subs.values()]; },
      async deletePush(_id, idHash) { subs.delete(`PUSH#${idHash}`); },
      async getCache() { return undefined; },
      async putCache() {},
      async replayFrames(_set, endpoint, key) { return frames.filter((f) => f.endpoint === endpoint && f.key === key); },
      async recentObs(pk, at) { return (obs.get(pk) ?? []).filter((o) => at.getTime() - Date.parse(o.observedAt) <= 120 * 60_000); },
    },
  };
  const at = async (iso: string, pk: string) => {
    now = new Date(iso);
    return processWatch(d, watches.get(pk)!);
  };
  const trip = () => trips.get(built.trip.tripId)!;
  return { d, at, trip, watches, provider, sent, subs, mailed, failEmail: () => (emailFails = true), failPush: (code: number) => (pushStatus = code), setNow: (iso: string) => (now = new Date(iso)) };
}

describe('watcher scenarios', () => {
  it('walks on-track → tight → at-risk → missed as fog delays train 1', async () => {
    const s = setup({
      live: {
        [L1]: [
          run1('2026-12-18T15:00:00Z', 30), run1('2026-12-18T19:00:00Z', 80), run1('2026-12-18T19:30:00Z', 80),
          run1('2026-12-18T22:00:00Z', 90), run1('2026-12-18T22:05:00Z', 90),
        ],
        [L2]: [{ trainNo: '99902', runDate: '2026-12-19', observedAt: '2026-12-19T02:50:00Z', state: 'RUNNING', delayMin: 0, lastStn: 'NDLS', departedStations: { NDLS: '2026-12-19T02:35:00Z' } }],
      },
    });
    expect(s.trip().status!.state).toBe('NOT_STARTED');
    await s.at('2026-12-18T15:00:00Z', W1);
    expect(s.trip().status).toMatchObject({ state: 'ON_TRACK', slackMin: 65, delay1Min: 30 });
    await s.at('2026-12-18T19:00:00Z', W1);
    expect(s.trip()).toMatchObject({ status: { state: 'ON_TRACK', slackMin: 15 }, candidateState: 'TIGHT', candidateCount: 1 }); // one reading is not enough
    await s.at('2026-12-18T19:30:00Z', W1);
    expect(s.trip().status!.state).toBe('TIGHT');
    await s.at('2026-12-18T22:00:00Z', W1);
    await s.at('2026-12-18T22:05:00Z', W1);
    expect(s.trip().status).toMatchObject({ state: 'AT_RISK', slackMin: 5 });
    // Train 2 leaves while train 1 is still on the way.
    expect(await s.at('2026-12-19T02:50:00Z', W2)).toBe('MISSED');
    expect(s.trip().status).toMatchObject({ state: 'MISSED', detection: 'L2_DEPARTED_STATIONS' });
    // Nothing left to watch for a missed trip.
    expect(await s.at('2026-12-19T02:55:00Z', W1)).toBe('finished');
    expect(s.watches.get(W1)!.active).toBe(false);

    // One alert per real change (not for NOT_STARTED → ON_TRACK), each tagged with the trip so a newer one replaces it.
    expect(s.sent.map((n) => n.title)).toEqual(['🟡 Connection getting tight', '⚠️ Connection at risk', '⛔ 99902 has left']);
    expect(s.sent[0]).toMatchObject({ body: 'About 15 min to change at New Delhi. 99901 is 1 hr 20 min late.', url: `/t/${'T'.repeat(21)}`, tag: 'T'.repeat(21) });
    expect(s.mailed).toEqual(s.sent.map((n) => `a@example.com ${n.title}`)); // the email goes out alongside
    expect(s.trip()).toMatchObject({ lastNotifiedState: 'MISSED', notifyCount: 3 });
  });

  it('reminds once in the last hour before the refund deadline, and never when the change looks fine', async () => {
    // Train 2 leaves 8:00 am IST, so the 8 h deadline is midnight IST (18:30Z).
    const bad = setup({ live: { [L1]: [run1('2026-12-18T15:00:00Z', 200), run1('2026-12-18T17:45:00Z', 200), run1('2026-12-18T18:00:00Z', 200), run1('2026-12-18T18:40:00Z', 200)] } });
    await bad.at('2026-12-18T15:00:00Z', W1);
    await bad.at('2026-12-18T15:05:00Z', W1);
    expect(bad.sent.map((n) => n.title)).toEqual(["❌ You'll probably miss 99902"]);
    expect(bad.sent[0]!.body).toContain('Decide by 12:00 am, 19 Dec');
    for (const t of ['17:45', '18:00', '18:40']) await bad.at(`2026-12-18T${t}:00Z`, W1);
    expect(bad.sent.slice(1).map((n) => n.title)).toEqual(['⏰ 45 min left to decide']);
    expect(bad.mailed).toHaveLength(2);

    const fine = setup({ live: { [L1]: [run1('2026-12-18T17:45:00Z', 0)] } });
    await fine.at('2026-12-18T17:45:00Z', W1);
    expect(fine.sent).toEqual([]);
  });

  it('train 1 cancelled: keeps watching until the train 2 refund deadline has had its reminder', async () => {
    const s = setup({ live: { [L1]: [run1('2026-12-18T15:00:00Z', 0, { state: 'CANCELLED' })] } });
    for (const t of ['15:00', '15:15', '17:45']) expect(await s.at(`2026-12-18T${t}:00Z`, W1)).toBe('CANCELLED');
    expect(s.sent.map((n) => n.title)).toEqual(['🚫 99901 cancelled', '⏰ 45 min left to decide']);
    expect(s.sent[1]!.body).toContain('99901 is cancelled.');
    expect(await s.at('2026-12-18T17:50:00Z', W1)).toBe('finished');
  });

  it('puts the next train in the "you will probably miss it" alert', async () => {
    const s = setup({
      live: { [L1]: [run1('2026-12-18T15:00:00Z', 200)] },
      between: { 'NDLS#BPL#2026-12-19': [{ trainNo: '99910', trainName: 'Test Three', fromName: 'New Delhi', dep: '2026-12-19T05:30:00Z', arr: '2026-12-19T12:00:00Z', runDate: '2026-12-19', runDays: ALL }] },
    });
    await s.at('2026-12-18T15:00:00Z', W1);
    await s.at('2026-12-18T15:05:00Z', W1);
    expect(s.sent[0]!.body).toContain('Next option: 99910 from New Delhi at 11:00 am, 19 Dec, reaches Bhopal at 5:30 pm, 19 Dec. Decide by');
  });

  it('gives the same spare time whichever train was checked last while a delay is growing', async () => {
    const s = setup({
      live: {
        [L1]: [run1('2026-12-18T22:30:00Z', 10), run1('2026-12-18T23:30:00Z', 40)],
        [L2]: [{ trainNo: '99902', runDate: '2026-12-19', observedAt: '2026-12-18T23:30:00Z', state: 'NOT_STARTED', delayMin: 0 }],
      },
    });
    await s.at('2026-12-18T22:30:00Z', W1);
    await s.at('2026-12-18T23:30:00Z', W1);
    const slack = s.trip().status!.slackMin;
    await s.at('2026-12-18T23:30:00Z', W2);
    expect(s.trip().status!.slackMin).toBe(slack);
    expect(slack).toBeLessThan(55); // 120 - 40 late - 25 to change = 55, less because the delay is growing
  });

  it('removes a phone whose subscription is gone (410), keeping the new state', async () => {
    const s = setup({ live: { [L1]: [{ ...run1('2026-12-18T15:00:00Z', 0), state: 'CANCELLED' }] } });
    s.failPush(410);
    await s.at('2026-12-18T15:00:00Z', W1);
    expect(s.mailed).toEqual(['a@example.com 🚫 99901 cancelled']); // a dead phone never blocks the email
    expect(s.trip()).toMatchObject({ status: { state: 'CANCELLED' }, lastNotifiedState: 'CANCELLED' });
    expect(s.subs.size).toBe(0);
  });

  it('still alerts the phone and saves the state when the email fails', async () => {
    const s = setup({ live: { [L1]: [{ ...run1('2026-12-18T15:00:00Z', 0), state: 'CANCELLED' }] } });
    s.failEmail();
    await s.at('2026-12-18T15:00:00Z', W1);
    expect(s.sent).toHaveLength(1);
    expect(s.trip().status!.state).toBe('CANCELLED');
  });

  it('marks the trip CANCELLED when train 1 is cancelled', async () => {
    const s = setup({ live: { [L1]: [run1('2026-12-18T15:00:00Z', 0, { state: 'CANCELLED' })] } });
    await s.at('2026-12-18T15:00:00Z', W1);
    expect(s.trip().status).toMatchObject({ state: 'CANCELLED', reason: 'CANCELLED_1' });
  });

  it('keeps the "train 2 has left" result when both trains are checked in the same second', async () => {
    const s = setup({
      live: {
        [L1]: [run1('2026-12-19T02:50:00Z', 200)],
        [L2]: [{ trainNo: '99902', runDate: '2026-12-19', observedAt: '2026-12-19T02:50:00Z', state: 'RUNNING', delayMin: 0, lastStn: 'NDLS', departedStations: { NDLS: '2026-12-19T02:35:00Z' } }],
      },
    });
    await Promise.all([s.at('2026-12-19T02:50:00Z', W1), s.at('2026-12-19T02:50:00Z', W2)]);
    expect(s.trip().status!.state).toBe('MISSED');
  });

  it('stops asking about train 1 once it has arrived', async () => {
    const s = setup({ live: { [L1]: [run1('2026-12-19T00:35:00Z', 5, { state: 'ARRIVED', lastStn: 'NDLS' })] } });
    await s.at('2026-12-19T00:35:00Z', W1);
    expect(s.trip().status!.state).toBe('ON_TRACK');
    expect(await s.at('2026-12-19T00:45:00Z', W1)).toBe('finished');
    expect(s.provider.calls).toEqual([`live:${L1}`]);
  });

  it('refresh on demand asks only about trains that still matter, and settles a trip whose watch is over', async () => {
    const s = setup({
      live: {
        [L1]: [run1('2026-12-18T15:00:00Z', 10), run1('2026-12-19T00:35:00Z', 5, { state: 'ARRIVED', lastStn: 'NDLS' })],
        [L2]: [{ trainNo: '99902', runDate: '2026-12-19', observedAt: '2026-12-19T06:00:00Z', state: 'RUNNING', delayMin: 0, lastStn: 'AGC', departedStations: { NDLS: '2026-12-19T02:32:00Z' } }],
      },
    });
    const refreshAt = async (iso: string) => {
      s.setNow(iso);
      s.provider.calls.length = 0;
      await refreshTrip(s.d, s.trip());
      return s.provider.calls;
    };
    expect(await refreshAt('2026-12-18T15:00:00Z')).toEqual([`live:${L1}`]); // train 2 leaves in over 4 h
    expect(await refreshAt('2026-12-19T00:35:00Z')).toEqual([`live:${L1}`, `live:${L2}`]);
    expect(s.trip().status!.state).toBe('ON_TRACK');
    expect(await refreshAt('2026-12-19T06:00:00Z')).toEqual([`live:${L2}`]);
    expect(s.trip().status!.state).toBe('DONE');
    expect(s.watches.get(W1)!.nextPollAt).toBe('2026-12-18T09:00:00.000Z'); // the watcher's own plan is untouched
  });

  it('flags stale data when the newest upstream reading is old', async () => {
    const s = setup({ live: { [L1]: [run1('2026-12-18T15:00:00Z', 10)] } });
    await s.at('2026-12-18T15:00:00Z', W1);
    expect(s.trip().status!.stale).toBe(false);
    await s.at('2026-12-18T16:00:00Z', W1); // still the 15:00 reading; 15-min polling allows 25 min
    expect(s.trip().status!.stale).toBe(true);
  });

  it('backs off 15 min on 429 and keeps the trip as it was', async () => {
    const s = setup({ failures: [{ call: `live:${L1}`, from: '2026-12-18T15:00:00Z', until: '2026-12-18T16:00:00Z', status: 429 }] });
    const before = s.trip().status;
    expect(await s.at('2026-12-18T15:02:00Z', W1)).toBe('error 429');
    expect(s.watches.get(W1)).toMatchObject({ nextPollAt: '2026-12-18T15:20:00.000Z', consecutiveErrors: 1, active: true });
    expect(s.trip().status).toEqual(before);
  });

  it('a replay runs on recorded readings by a shifted clock, next to live trips, and says so in every alert', async () => {
    const day = 86_400;
    const rec = (observedAt: string, delayMin: number): ReplayFrame => ({ endpoint: 'live', key: L1, observedAt, body: { reading: { state: 'RUNNING', delayMin, lastStn: 'LKO' } } });
    const s = setup({}, { set: 'x', offsetSec: day }, [rec('2026-12-18T15:00:00Z', 10), rec('2026-12-18T18:00:00Z', 200), rec('2026-12-18T18:05:00Z', 200)]);
    const pk = trainPk('99901', '2026-12-18', 'x');
    await s.at('2026-12-19T15:01:00Z', pk);
    expect(s.trip().status).toMatchObject({ state: 'ON_TRACK', delay1Min: 10, computedAt: '2026-12-18T15:01:00.000Z' });
    expect(s.watches.get(pk)!.nextPollAt > '2026-12-19T15:01').toBe(true); // stored in real time, or it would be due for ever
    await s.at('2026-12-19T18:01:00Z', pk);
    await s.at('2026-12-19T18:06:00Z', pk);
    expect(s.trip().status!.state).toBe('LIKELY_MISS');
    expect(s.sent.map((n) => n.title)).toEqual(["Replay · ❌ You'll probably miss 99902", 'Replay · ⏰ 24 min left to decide']);
    expect(s.provider.calls.filter((c) => JSON.stringify(c).includes('live'))).toEqual([]); // never asks for live data
  });

  it('does not call upstream for train 2 until 4 h before it leaves', async () => {
    const s = setup();
    expect(await s.at('2026-12-18T15:00:00Z', W2)).toBe('waiting');
    expect(s.provider.calls).toEqual([]);
    expect(s.watches.get(W2)!.nextPollAt).toBe('2026-12-18T22:30:00Z');
  });

  it('polls every 30 min while the connection is more than 12 h away', async () => {
    const s = setup();
    await s.at('2026-12-18T09:00:00Z', W1);
    expect(s.watches.get(W1)).toMatchObject({ nextPollAt: '2026-12-18T09:30:00Z', last: { state: 'NOT_STARTED', intervalMin: 30 } });
    expect(s.watches.get(W1)!.last).not.toHaveProperty('raw');
  });

  it('finishes a watch with no linked trips, and runWatcher only touches due watches', async () => {
    const s = setup();
    s.watches.set(W1, { ...s.watches.get(W1)!, linkedTrips: 0 });
    s.watches.set(W2, { ...s.watches.get(W2)!, nextPollAt: '2026-12-18T22:30:00Z' });
    s.setNow('2026-12-18T09:00:00Z');
    expect(await runWatcher(s.d)).toEqual({ checked: 1, errors: 0 });
    expect(s.watches.get(W1)!.active).toBe(false);
    expect(s.watches.get(W2)!.version).toBe(1);
  });
});
