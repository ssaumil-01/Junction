// Phone alerts (TRD §10, APP_FLOW §5). Copy must make sense without opening the app.
// Never logs endpoints, keys or anything else that identifies a person.
import webpush from 'web-push';
import { formatIst } from '../core/runDate';
import type { RiskState } from '../providers/types';
import type { Db, PushSub, TripItem } from './db';

export interface Notice {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** Sends one Web Push. Fails with web-push's error, whose `statusCode` says 404/410 for a dead subscription. */
export type PushSender = (sub: PushSub, payload: string, topic: string) => Promise<void>;

export const MAX_ALERTS_PER_TRIP = 8;
const RISKY: RiskState[] = ['TIGHT', 'AT_RISK', 'LIKELY_MISS'];

/** "45 min", "2 hr", "1 hr 5 min". */
export function dur(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  if (!h) return `${m} min`;
  return m % 60 ? `${h} hr ${m % 60} min` : `${h} hr`;
}

const notice = (trip: TripItem, title: string, body: string): Notice => ({ title, body, url: `/t/${trip.tripId}`, tag: trip.tripId });
const stnName = (trip: TripItem, code: unknown) => trip.names?.[String(code)] ?? String(code);

/** Sent once to a phone when it signs up, so the owner sees alerts work: the current warning if there is one. */
export function watchNotice(trip: TripItem): Notice {
  const s = trip.status!;
  const warning = noticeFor(trip, s.state, undefined);
  if (warning) return warning;
  const stn = stnName(trip, trip.change.arriveStn);
  const slack = s.state === 'NOT_STARTED' ? `On schedule you have ${dur(s.slackMin)}` : `Right now you have about ${dur(s.slackMin)}`;
  return notice(trip, 'Watching your connection',
    `${trip.legs[0].trainNo} → ${trip.legs[1].trainNo} at ${stn}. ${slack} to change. We'll alert you if fog changes that.`);
}

/** The alert for a new state, or null when this change is not worth a buzz. `prev` = last state we alerted about. */
export function noticeFor(trip: TripItem, state: RiskState, prev: RiskState | undefined): Notice | null {
  const s = trip.status!;
  const [l1, l2] = trip.legs;
  const stn = stnName(trip, trip.change.arriveStn);
  const late = s.delay1Min > 0 ? `${l1.trainNo} is ${dur(s.delay1Min)} late.` : `${l1.trainNo} is on time.`;
  // Decide-by (3.4) and Plan B (3.5) lines join these bodies once those exist.
  switch (state) {
    case 'TIGHT':
      return notice(trip, '🟡 Connection getting tight', `About ${dur(s.slackMin)} to change at ${stn}. ${late}`);
    case 'AT_RISK':
      return notice(trip, '⚠️ Connection at risk', `Only about ${dur(s.slackMin)} to change at ${stn}. ${late}`);
    case 'LIKELY_MISS':
      return notice(trip, `❌ You'll probably miss ${l2.trainNo}`,
        `${late} It reaches ${stn} around ${formatIst(s.eta1)}; ${l2.trainNo} leaves at ${formatIst(s.etd2)}.`);
    case 'ON_TRACK':
      return prev && RISKY.includes(prev) ? notice(trip, '✅ Back on track', `Delays eased. About ${dur(s.slackMin)} to change at ${stn}.`) : null;
    case 'CANCELLED': {
      const no = s.reason === 'CANCELLED_2' ? l2.trainNo : l1.trainNo;
      return notice(trip, `🚫 ${no} cancelled`, 'Confirm on NTES or call 139, then look for a later train.');
    }
    case 'MISSED':
      return notice(trip, `⛔ ${l2.trainNo} has left`, `Ask at the enquiry counter or check NTES for later trains to ${stnName(trip, l2.toStn)}.`);
    default:
      return null;
  }
}

/** Sends to every phone on the trip (or just `onlyId`). Dead subscriptions (404/410) are removed. */
export async function sendToTrip(
  d: { db: Pick<Db, 'listPush' | 'deletePush'>; push: PushSender },
  trip: TripItem,
  n: Notice,
  onlyId?: string,
): Promise<number> {
  const subs = (await d.db.listPush(trip.tripId)).filter((p) => !onlyId || p.SK === `PUSH#${onlyId}`);
  const sent = await Promise.all(
    subs.map(async (sub) => {
      try {
        await d.push(sub, JSON.stringify(n), trip.tripId);
        return 1;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await d.db.deletePush(trip.tripId, sub.SK.slice('PUSH#'.length));
        else console.error('push failed', code ?? (e as Error)?.name);
        return 0;
      }
    }),
  );
  return sent.reduce<number>((a, b) => a + b, 0);
}

/** The real sender: TTL 1 h, high urgency, topic = trip id so a newer alert replaces an older one in transit. */
export function webPushSender(privateKey: () => Promise<string>, publicKey: string, subject: string): PushSender {
  return async (sub, payload, topic) => {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
      TTL: 3600, urgency: 'high', topic, vapidDetails: { subject, publicKey, privateKey: await privateKey() },
    });
  };
}
