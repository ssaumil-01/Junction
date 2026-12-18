import { SendEmailCommand, SESClient } from '@aws-sdk/client-ses';
import { mockClient } from 'aws-sdk-client-mock';
import { describe, expect, it } from 'vitest';
import { dur, noticeFor, sendToTrip, sesSender, watchNotice } from '../src/lib/notify';
import type { PushSub, TripItem } from '../src/lib/db';

// Synthetic trains (99xxx). Times are UTC; copy shows IST.
const trip = (over: Partial<NonNullable<TripItem['status']>> = {}): TripItem =>
  ({
    tripId: 'T'.repeat(21), legs: [{ trainNo: '99901', trainName: 'A', runDate: '2026-12-18' }, { trainNo: '99902', trainName: 'B', runDate: '2026-12-19', toStn: 'BPL' }],
    change: { arriveStn: 'NDLS', departStn: 'NDLS' }, names: { NDLS: 'New Delhi', BPL: 'Bhopal' },
    status: { state: 'ON_TRACK', stale: false, slackMin: 40, slackLowMin: 30, slackHighMin: 50, eta1: '2026-12-19T01:30:00Z', etd2: '2026-12-19T02:10:00Z', delay1Min: 45, delay2Min: 0, requiredTransferMin: 25, reason: 'LEG1_DELAY', dataAsOf: '2026-12-19T00:00:00Z', computedAt: '2026-12-19T00:00:00Z', ...over },
  }) as unknown as TripItem;

describe('alert copy', () => {
  it('formats durations in plain words', () => {
    expect([dur(45), dur(60), dur(65), dur(-3)]).toEqual(['45 min', '1 hr', '1 hr 5 min', '0 min']);
  });

  it('says what changed, with times in IST, readable without opening the app', () => {
    expect(noticeFor(trip({ slackMin: -20 }), 'LIKELY_MISS', 'AT_RISK')).toEqual({
      title: "❌ You'll probably miss 99902",
      body: '99901 is 45 min late. It reaches New Delhi around 7:00 am, 19 Dec; 99902 leaves at 7:40 am, 19 Dec.',
      url: `/t/${'T'.repeat(21)}`, tag: 'T'.repeat(21),
    });
    expect(noticeFor(trip({ reason: 'CANCELLED_2' }), 'CANCELLED', undefined)!.title).toBe('🚫 99902 cancelled');
  });

  it('only says "back on track" after a warning, and never for start-up states', () => {
    expect(noticeFor(trip(), 'ON_TRACK', undefined)).toBeNull();
    expect(noticeFor(trip(), 'ON_TRACK', 'TIGHT')!.title).toBe('✅ Back on track');
    expect(noticeFor(trip(), 'NOT_STARTED', undefined)).toBeNull();
    expect(noticeFor(trip(), 'DONE', 'ON_TRACK')).toBeNull();
  });

  it('confirms a new phone with the slack, or gives the current warning straight away', () => {
    expect(watchNotice(trip({ state: 'NOT_STARTED' })).body).toBe("99901 → 99902 at New Delhi. On schedule you have 40 min to change. We'll alert you if fog changes that.");
    expect(watchNotice(trip()).body).toMatch(/^99901 → 99902 at New Delhi\. Right now you have about 40 min to change\./);
    expect(watchNotice(trip({ state: 'LIKELY_MISS' })).title).toBe("❌ You'll probably miss 99902");
  });
});

describe('sendToTrip', () => {
  const sub = (id: string): PushSub & { SK: string } => ({ SK: `PUSH#${id}`, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: 'p', auth: 'a', createdAt: '' });
  it('sends to each phone (or just one), drops dead ones, and survives other failures', async () => {
    const deleted: string[] = [];
    const db = { listPush: async () => [sub('a'), sub('b'), sub('c')], deletePush: async (_t: string, id: string) => void deleted.push(id) };
    const codes: Record<string, number> = { b: 404, c: 500 };
    const push = async (s: PushSub) => {
      const id = s.endpoint.slice(-1);
      if (codes[id]) throw Object.assign(new Error('x'), { statusCode: codes[id] });
    };
    const n = { title: 't', body: 'b', url: '/', tag: 'x' };
    expect(await sendToTrip({ db, push }, trip(), n)).toBe(1);
    expect(deleted).toEqual(['b']);
    expect(await sendToTrip({ db, push }, trip(), n, 'a')).toBe(1);
  });
});

describe('sesSender', () => {
  it('sends the alert as plain text and escaped HTML, with a link to the trip', async () => {
    const ses = mockClient(SESClient);
    ses.on(SendEmailCommand).resolves({ MessageId: '1' });
    await sesSender('from@example.com', 'https://app.example')('to@example.com', { title: '⚠️ Connection at risk', body: 'Only 5 min at A <b>&</b> B.', url: '/t/abc', tag: 'abc' });
    const { Source, Destination, Message } = ses.commandCalls(SendEmailCommand)[0]!.args[0].input;
    expect([Source, Destination]).toEqual(['Junction <from@example.com>', { ToAddresses: ['to@example.com'] }]);
    expect(Message!.Subject!.Data).toBe('⚠️ Connection at risk');
    expect(Message!.Body!.Text!.Data).toContain('Only 5 min at A <b>&</b> B.\n\nSee your trip: https://app.example/t/abc');
    expect(Message!.Body!.Html!.Data).toContain('Only 5 min at A &lt;b&gt;&amp;&lt;/b&gt; B.');
    expect(Message!.Body!.Html!.Data).toContain('<a href="https://app.example/t/abc">');
  });
});
