import { SendEmailCommand, SESClient } from '@aws-sdk/client-ses';
import { mockClient } from 'aws-sdk-client-mock';
import { describe, expect, it } from 'vitest';
import { dur, noticeFor, reminderNotice, sendToTrip, sesSender, watchNotice } from '../src/lib/notify';
import type { PushSub, TripItem } from '../src/lib/db';

// Synthetic trains (99xxx). Times are UTC; copy shows IST.
const trip = (over: Partial<NonNullable<TripItem['status']>> = {}): TripItem =>
  ({
    tripId: 'T'.repeat(21), legs: [{ trainNo: '99901', trainName: 'A', runDate: '2026-12-18', boardStn: 'LKO', toStn: 'NDLS' }, { trainNo: '99902', trainName: 'B', runDate: '2026-12-19', fromStn: 'NDLS', toStn: 'BPL', schedDepChange: '2026-12-19T02:10:00Z' }],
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
      url: `/t/${'T'.repeat(21)}`, tag: 'T'.repeat(21), lang: 'en',
    });
    expect(noticeFor(trip({ reason: 'CANCELLED_2' }), 'CANCELLED', undefined)!.title).toBe('🚫 99902 cancelled');
  });

  it('adds the Decide-by time to a warning, and only while there is still money to save', () => {
    const at = (computedAt: string, ticketStatus2: string, state: 'AT_RISK' | 'CANCELLED' | 'DIVERTED' = 'AT_RISK', reason = 'LEG1_DELAY') => {
      const t = { ...trip({ slackMin: 7, computedAt, state, reason } as never), ticketStatus2 } as TripItem;
      return noticeFor(t, state, undefined)!.body;
    };
    // Train 2 leaves 7:40 am IST on 19 Dec, so the 8 h line is 11:40 pm on 18 Dec.
    expect(at('2026-12-18T12:00:00Z', 'CONFIRMED')).toBe('Only about 7 min to change at New Delhi. 99901 is 45 min late. Decide by 11:40 pm, 18 Dec to save about 50% of the train 2 fare.');
    expect(at('2026-12-18T12:00:00Z', 'UNSURE')).toMatch(/fare, if your ticket is confirmed\.$/);
    expect(at('2026-12-18T12:00:00Z', 'RAC_WL')).not.toContain('Decide by');
    expect(at('2026-12-18T18:30:00Z', 'CONFIRMED')).not.toContain('Decide by');
    expect(at('2026-12-18T12:00:00Z', 'CONFIRMED', 'CANCELLED', 'CANCELLED_1')).toContain('Decide by 11:40 pm, 18 Dec');
    expect(at('2026-12-18T12:00:00Z', 'CONFIRMED', 'CANCELLED', 'CANCELLED_2')).not.toContain('Decide by');
    expect(at('2026-12-18T12:00:00Z', 'CONFIRMED', 'DIVERTED')).toContain('may not stop at New Delhi');
  });

  it('speaks Hindi for a Hindi trip, with no English sentence left', () => {
    const hi = (over: Parameters<typeof trip>[0]) => ({ ...trip({ computedAt: '2026-12-18T17:25:00Z', ...over }), lang: 'hi', ticketStatus2: 'CONFIRMED' }) as TripItem;
    expect(noticeFor(hi({ slackMin: -20 }), 'LIKELY_MISS', undefined)).toMatchObject({
      title: '❌ 99902 छूटने की संभावना है', lang: 'hi',
      body: '99901 45 मिनट लेट है। यह New Delhi लगभग सुबह 7:00, 19 दिसंबर को पहुँचेगी; 99902 सुबह 7:40, 19 दिसंबर को निकलेगी। रात 11:40, 18 दिसंबर तक फ़ैसला करें: दूसरी ट्रेन का लगभग 50% किराया बच सकता है।',
    });
    const states = ['TIGHT', 'AT_RISK', 'LIKELY_MISS', 'CANCELLED', 'DIVERTED', 'MISSED'] as const;
    const all = [...states.map((st) => noticeFor(hi({ state: st }), st, undefined)!), noticeFor(hi({}), 'ON_TRACK', 'TIGHT')!, watchNotice(hi({})), reminderNotice(hi({ state: 'LIKELY_MISS' }))];
    for (const n of all) expect(`${n.title} ${n.body}`.replace(/New Delhi|Bhopal|NTES/g, '')).not.toMatch(/[A-Za-z]/);
  });

  it('names the next train when there is one', () => {
    const next = { trainNo: '99910', runDate: '2026-12-19', trainName: 'C', fromStn: 'NDLS', fromName: 'New Delhi', dep: '2026-12-19T04:30:00Z', arrFinal: '2026-12-19T12:00:00Z', delayMin: null, move: null, irctcUrl: '' };
    const line = 'Next option: 99910 from New Delhi at 10:00 am, 19 Dec, reaches Bhopal at 5:30 pm, 19 Dec.';
    expect(noticeFor(trip(), 'LIKELY_MISS', undefined, next)!.body).toBe(`99901 is 45 min late. ${line}`);
    expect(noticeFor(trip(), 'MISSED', undefined, next)!.body).toBe(line);
    expect(noticeFor(trip({ reason: 'CANCELLED_2' }), 'CANCELLED', undefined, next)!.body).toBe(`Confirm on NTES or call 139. ${line}`);
  });

  it('the reminder says how long is left and what cancelling saves', () => {
    expect(reminderNotice({ ...trip({ state: 'LIKELY_MISS', computedAt: '2026-12-18T17:25:00Z' }), ticketStatus2: 'CONFIRMED' } as TripItem)).toMatchObject({
      title: '⏰ 45 min left to decide',
      body: "Cancel 99902 before 11:40 pm, 18 Dec to save about 50% of the train 2 fare. You'll probably miss it.",
    });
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
