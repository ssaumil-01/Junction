// Phone and email alerts (TRD §10, APP_FLOW §5). Copy must make sense without opening the app.
// Never logs endpoints, addresses, keys or anything else that identifies a person.
import { SendEmailCommand, SESClient } from '@aws-sdk/client-ses';
import webpush from 'web-push';
import { formatIst, minutesBetween } from '../core/runDate';
import type { PlanBTrain } from '../core/planB';
import { decideFor } from '../core/trip';
import type { RiskState } from '../providers/types';
import type { Clock } from './clock';
import type { Db, PushSub, TripItem } from './db';

export interface Notice {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** Sends one Web Push. Fails with web-push's error, whose `statusCode` says 404/410 for a dead subscription. */
export type PushSender = (sub: PushSub, payload: string, topic: string) => Promise<void>;

/** Sends one alert email. Fails with the SES error, whose message may contain the address: log only its name. */
export type EmailSender = (to: string, n: Notice) => Promise<void>;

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

/** "11:40 pm, 18 Dec to save about 50% of the train 2 fare", or '' when no refund deadline is left. */
function decideText(trip: TripItem): string {
  const d = decideFor(trip, trip.status!.computedAt);
  if (!d.deadline) return '';
  const saves = d.deductionPct === null ? 'most' : `about ${100 - d.deductionPct}%`;
  return `${formatIst(d.deadline)} to save ${saves} of the train 2 fare${trip.ticketStatus2 === 'CONFIRMED' ? '' : ', if your ticket is confirmed'}.`;
}
const decideLine = (trip: TripItem) => {
  const t = decideText(trip);
  return t && ` Decide by ${t}`;
};

/** Sent in the last hour before a refund deadline, when the change still looks bad. */
export function reminderNotice(trip: TripItem): Notice {
  const s = trip.status!;
  const left = minutesBetween(s.computedAt, decideFor(trip, s.computedAt).deadline!);
  const why = s.state === 'LIKELY_MISS' ? "You'll probably miss it." : s.state === 'DIVERTED' || s.state === 'CANCELLED' ? `${trip.legs[s.reason.endsWith('_2') ? 1 : 0].trainNo} is ${s.state.toLowerCase()}.` : 'Your connection is at risk.';
  return notice(trip, `⏰ ${dur(left)} left to decide`, `Cancel ${trip.legs[1].trainNo} before ${decideText(trip)} ${why}`);
}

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
export function noticeFor(trip: TripItem, state: RiskState, prev: RiskState | undefined, next?: PlanBTrain): Notice | null {
  const s = trip.status!;
  const [l1, l2] = trip.legs;
  const stn = stnName(trip, trip.change.arriveStn);
  const late = s.delay1Min > 0 ? `${l1.trainNo} is ${dur(s.delay1Min)} late.` : `${l1.trainNo} is on time.`;
  const option = next && `Next option: ${next.trainNo} from ${next.fromName} at ${formatIst(next.dep)}, reaches ${stnName(trip, l2.toStn)} at ${formatIst(next.arrFinal)}.`;
  switch (state) {
    case 'TIGHT':
      return notice(trip, '🟡 Connection getting tight', `About ${dur(s.slackMin)} to change at ${stn}. ${late}`);
    case 'AT_RISK':
      return notice(trip, '⚠️ Connection at risk', `Only about ${dur(s.slackMin)} to change at ${stn}. ${late}${decideLine(trip)}`);
    case 'LIKELY_MISS':
      return notice(trip, `❌ You'll probably miss ${l2.trainNo}`,
        `${late} ${option ?? `It reaches ${stn} around ${formatIst(s.eta1)}; ${l2.trainNo} leaves at ${formatIst(s.etd2)}.`}${decideLine(trip)}`);
    case 'ON_TRACK':
      return prev && RISKY.includes(prev) ? notice(trip, '✅ Back on track', `Delays eased. About ${dur(s.slackMin)} to change at ${stn}.`) : null;
    case 'CANCELLED': {
      const no = s.reason === 'CANCELLED_2' ? l2.trainNo : l1.trainNo;
      return notice(trip, `🚫 ${no} cancelled`, `Confirm on NTES or call 139. ${option ?? 'Then look for a later train.'}${decideLine(trip)}`);
    }
    case 'DIVERTED':
      if (s.reason === 'DIVERTED_2') {
        return notice(trip, `↪️ ${l2.trainNo} is diverted`, `It may not stop at ${stnName(trip, l2.fromStn)} or ${stnName(trip, l2.toStn)}. Confirm on NTES or call 139.${option ? ` ${option}` : ''}${decideLine(trip)}`);
      }
      return notice(trip, `↪️ ${l1.trainNo} is diverted`, `It may not stop at ${stn}. Confirm on NTES or call 139.${decideLine(trip)}`);
    case 'MISSED':
      return notice(trip, `⛔ ${l2.trainNo} has left`, option ?? `Ask at the enquiry counter or check NTES for later trains to ${stnName(trip, l2.toStn)}.`);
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

/** Emails the trip's address, if it has one. A failure is logged and never stops the phone alert. */
export async function emailTrip(d: { clock: Clock; db: Pick<Db, 'getEmail'>; email: EmailSender }, trip: TripItem, n: Notice): Promise<void> {
  try {
    const to = await d.db.getEmail(trip.tripId, d.clock.now());
    if (to) await d.email(to.email, n);
  } catch (e) {
    console.error('email failed', (e as Error)?.name);
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const EMAIL_FOOTER = 'Not official: confirm on NTES or call 139. You get this because your address was added to this trip on Junction. To stop, open the trip on the phone that set it up and tap "Stop emails".';

/** The real email sender (SES): plain text plus simple HTML. */
export function sesSender(from: string, appUrl: string, ses = new SESClient({ maxAttempts: 2 })): EmailSender {
  return async (to, n) => {
    const link = `${appUrl}${n.url}`;
    const utf8 = (Data: string) => ({ Data, Charset: 'UTF-8' });
    await ses.send(new SendEmailCommand({
      Source: `Junction <${from}>`,
      Destination: { ToAddresses: [to] },
      Message: {
        Subject: utf8(n.title),
        Body: {
          Text: utf8(`${n.body}\n\nSee your trip: ${link}\n\n${EMAIL_FOOTER}`),
          Html: utf8(`<div style="font:18px/1.5 sans-serif"><h1 style="font-size:24px">${esc(n.title)}</h1><p>${esc(n.body)}</p><p><a href="${esc(link)}">See your trip</a></p><p style="font-size:14px">${esc(EMAIL_FOOTER)}</p></div>`),
        },
      },
    }));
  };
}

/** The real sender: TTL 1 h, high urgency, topic = trip id so a newer alert replaces an older one in transit. */
export function webPushSender(privateKey: () => Promise<string>, publicKey: string, subject: string): PushSender {
  return async (sub, payload, topic) => {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
      TTL: 3600, urgency: 'high', topic, vapidDetails: { subject, publicKey, privateKey: await privateKey() },
    });
  };
}
