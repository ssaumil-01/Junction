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
  lang?: 'en' | 'hi';
}

/** Sends one Web Push. Fails with web-push's error, whose `statusCode` says 404/410 for a dead subscription. */
export type PushSender = (sub: PushSub, payload: string, topic: string) => Promise<void>;

/** Sends one alert email. Fails with the SES error, whose message may contain the address: log only its name. */
export type EmailSender = (to: string, n: Notice) => Promise<void>;

export const MAX_ALERTS_PER_TRIP = 8;
const RISKY: RiskState[] = ['TIGHT', 'AT_RISK', 'LIKELY_MISS'];

type Lang = TripItem['lang'];
type Opt = { no: string; from: string; dep: string; to: string; arr: string };

/** "45 min", "2 hr", "1 hr 5 min" (en) / "45 मिनट", "1 घंटा 5 मिनट" (hi). */
export function dur(min: number, lang: Lang = 'en'): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  const [hr, mn] = lang === 'hi' ? [h === 1 ? 'घंटा' : 'घंटे', 'मिनट'] : ['hr', 'min'];
  if (!h) return `${m} ${mn}`;
  return m % 60 ? `${h} ${hr} ${m % 60} ${mn}` : `${h} ${hr}`;
}

// Every alert sentence, side by side in both languages. Times and durations arrive already formatted.
const COPY = {
  en: {
    replay: 'Replay',
    late: (no: string, d: string) => `${no} is ${d} late.`,
    onTime: (no: string) => `${no} is on time.`,
    saves: (pct: number | null) => `save ${pct === null ? 'most' : `about ${pct}%`} of the train 2 fare`,
    ifConfirmed: ', if your ticket is confirmed',
    decide: (by: string, saves: string) => `Decide by ${by} to ${saves}.`,
    option: (o: Opt) => `Next option: ${o.no} from ${o.from} at ${o.dep}, reaches ${o.to} at ${o.arr}.`,
    remindTitle: (d: string) => `⏰ ${d} left to decide`,
    remind: (no: string, by: string, saves: string) => `Cancel ${no} before ${by} to ${saves}.`,
    probablyMiss: "You'll probably miss it.",
    atRisk: 'Your connection is at risk.',
    isCancelled: (no: string) => `${no} is cancelled.`,
    routeChanged: (no: string) => `${no} has changed its route`,
    stop: '.',
    watchTitle: 'Watching your connection',
    watch: (a: string, b: string, stn: string, slack: string, started: boolean) =>
      `${a} → ${b} at ${stn}. ${started ? 'Right now you have about' : 'On schedule you have'} ${slack} to change. We'll alert you if fog changes that.`,
    tightTitle: '🟡 Connection getting tight',
    tight: (slack: string, stn: string) => `About ${slack} to change at ${stn}.`,
    riskTitle: '⚠️ Connection at risk',
    risk: (slack: string, stn: string) => `Only about ${slack} to change at ${stn}.`,
    missTitle: (no: string) => `❌ You'll probably miss ${no}`,
    times: (stn: string, eta: string, no: string, etd: string) => `It reaches ${stn} around ${eta}; ${no} leaves at ${etd}.`,
    backTitle: '✅ Back on track',
    back: (slack: string, stn: string) => `Delays eased. About ${slack} to change at ${stn}.`,
    cancelledTitle: (no: string) => `🚫 ${no} cancelled`,
    confirm: 'Confirm on NTES or call 139.',
    lookLater: 'Then look for a later train.',
    or: ' or ',
    mayNotStop: (stops: string) => `It may not stop at ${stops}.`,
    leftTitle: (no: string) => `⛔ ${no} has left`,
    askLater: (to: string) => `Ask at the enquiry counter or check NTES for later trains to ${to}.`,
  },
  hi: {
    replay: 'रीप्ले',
    late: (no: string, d: string) => `${no} ${d} लेट है।`,
    onTime: (no: string) => `${no} समय पर है।`,
    saves: (pct: number | null) => `दूसरी ट्रेन का ${pct === null ? 'ज़्यादातर किराया' : `लगभग ${pct}% किराया`} बच सकता है`,
    ifConfirmed: ', अगर आपका टिकट कन्फ़र्म है',
    decide: (by: string, saves: string) => `${by} तक फ़ैसला करें: ${saves}।`,
    option: (o: Opt) => `अगली ट्रेन: ${o.no}, ${o.from} से ${o.dep}, ${o.to} पहुँचेगी ${o.arr}।`,
    remindTitle: (d: string) => `⏰ फ़ैसला करने के लिए ${d} बचे हैं`,
    remind: (no: string, by: string, saves: string) => `${no} का टिकट ${by} से पहले रद्द करें: ${saves}।`,
    probablyMiss: 'यह ट्रेन छूटने की संभावना है।',
    atRisk: 'आपका कनेक्शन ख़तरे में है।',
    isCancelled: (no: string) => `${no} रद्द है।`,
    routeChanged: (no: string) => `${no} का रास्ता बदला गया है`,
    stop: '।',
    watchTitle: 'आपके कनेक्शन पर नज़र है',
    watch: (a: string, b: string, stn: string, slack: string, started: boolean) =>
      `${a} → ${b}, ${stn} पर। ${started ? 'अभी ट्रेन बदलने के लिए लगभग' : 'समय-सारणी के अनुसार ट्रेन बदलने के लिए'} ${slack} हैं। कोहरे से कुछ बदला तो हम बताएँगे।`,
    tightTitle: '🟡 ट्रेन बदलने का समय कम हो रहा है',
    tight: (slack: string, stn: string) => `${stn} पर ट्रेन बदलने के लिए लगभग ${slack}।`,
    riskTitle: '⚠️ कनेक्शन ख़तरे में है',
    risk: (slack: string, stn: string) => `${stn} पर ट्रेन बदलने के लिए सिर्फ़ लगभग ${slack}।`,
    missTitle: (no: string) => `❌ ${no} छूटने की संभावना है`,
    times: (stn: string, eta: string, no: string, etd: string) => `यह ${stn} लगभग ${eta} को पहुँचेगी; ${no} ${etd} को निकलेगी।`,
    backTitle: '✅ अब सब ठीक है',
    back: (slack: string, stn: string) => `देरी कम हुई है। ${stn} पर ट्रेन बदलने के लिए लगभग ${slack}।`,
    cancelledTitle: (no: string) => `🚫 ${no} रद्द है`,
    confirm: 'NTES पर या 139 पर कॉल करके पक्का करें।',
    lookLater: 'फिर बाद की ट्रेन देखें।',
    or: ' या ',
    mayNotStop: (stops: string) => `हो सकता है यह ${stops} पर न रुके।`,
    leftTitle: (no: string) => `⛔ ${no} निकल चुकी है`,
    askLater: (to: string) => `${to} की बाद की ट्रेनों के लिए पूछताछ काउंटर पर पूछें या NTES देखें।`,
  },
} satisfies Record<Lang, object>;
const langOf = (trip: TripItem): Lang => (trip.lang === 'hi' ? 'hi' : 'en');

const notice = (trip: TripItem, title: string, ...body: (string | undefined | false)[]): Notice =>
  ({ title: trip.mode === 'REPLAY' ? `${COPY[langOf(trip)].replay} · ${title}` : title, body: body.filter(Boolean).join(' '), url: `/t/${trip.tripId}`, tag: trip.tripId, lang: langOf(trip) });
const stnName = (trip: TripItem, code: unknown) => trip.names?.[String(code)] ?? String(code);

/** The next refund deadline and what cancelling before it saves, or null when none is left. */
function refund(trip: TripItem): { by: string; saves: string } | null {
  const c = COPY[langOf(trip)];
  const d = decideFor(trip, trip.status!.computedAt);
  if (!d.deadline) return null;
  return { by: formatIst(d.deadline, langOf(trip)), saves: c.saves(d.deductionPct === null ? null : 100 - d.deductionPct) + (trip.ticketStatus2 === 'CONFIRMED' ? '' : c.ifConfirmed) };
}

/** Sent in the last hour before a refund deadline, when the change still looks bad. */
export function reminderNotice(trip: TripItem): Notice {
  const c = COPY[langOf(trip)];
  const s = trip.status!;
  const left = minutesBetween(s.computedAt, decideFor(trip, s.computedAt).deadline!);
  const { by, saves } = refund(trip)!;
  const no = trip.legs[s.reason.endsWith('_2') ? 1 : 0].trainNo;
  const why = s.state === 'LIKELY_MISS' ? c.probablyMiss : s.state === 'DIVERTED' ? c.routeChanged(no) + c.stop : s.state === 'CANCELLED' ? c.isCancelled(no) : c.atRisk;
  return notice(trip, c.remindTitle(dur(left, langOf(trip))), c.remind(trip.legs[1].trainNo, by, saves), why);
}

/** Sent once to a phone when it signs up, so the owner sees alerts work: the current warning if there is one. */
export function watchNotice(trip: TripItem): Notice {
  const c = COPY[langOf(trip)];
  const s = trip.status!;
  const warning = noticeFor(trip, s.state, undefined);
  if (warning) return warning;
  return notice(trip, c.watchTitle,
    c.watch(trip.legs[0].trainNo, trip.legs[1].trainNo, stnName(trip, trip.change.arriveStn), dur(s.slackMin, langOf(trip)), s.state !== 'NOT_STARTED'));
}

/** The alert for a new state, or null when this change is not worth a buzz. `prev` = last state we alerted about. */
export function noticeFor(trip: TripItem, state: RiskState, prev: RiskState | undefined, next?: PlanBTrain): Notice | null {
  const lang = langOf(trip);
  const c = COPY[lang];
  const s = trip.status!;
  const [l1, l2] = trip.legs;
  const stn = stnName(trip, trip.change.arriveStn);
  const slack = dur(s.slackMin, lang);
  const late = s.delay1Min > 0 ? c.late(l1.trainNo, dur(s.delay1Min, lang)) : c.onTime(l1.trainNo);
  const option = next && c.option({ no: next.trainNo, from: next.fromName, dep: formatIst(next.dep, lang), to: stnName(trip, l2.toStn), arr: formatIst(next.arrFinal, lang) });
  const r = refund(trip);
  const decide = r && c.decide(r.by, r.saves);
  switch (state) {
    case 'TIGHT':
      return notice(trip, c.tightTitle, c.tight(slack, stn), late);
    case 'AT_RISK':
      return notice(trip, c.riskTitle, c.risk(slack, stn), late, decide ?? '');
    case 'LIKELY_MISS':
      return notice(trip, c.missTitle(l2.trainNo), late, option ?? c.times(stn, formatIst(s.eta1, lang), l2.trainNo, formatIst(s.etd2, lang)), decide ?? '');
    case 'ON_TRACK':
      return prev && RISKY.includes(prev) ? notice(trip, c.backTitle, c.back(slack, stn)) : null;
    case 'CANCELLED':
      return notice(trip, c.cancelledTitle(s.reason === 'CANCELLED_2' ? l2.trainNo : l1.trainNo), c.confirm, option ?? c.lookLater, decide ?? '');
    case 'DIVERTED': {
      const l = s.reason === 'DIVERTED_2' ? l2 : l1;
      const stops = (s.skips ?? [l.toStn]).map((x) => stnName(trip, x)).join(c.or);
      return notice(trip, `↪️ ${c.routeChanged(l.trainNo)}`, c.mayNotStop(stops), c.confirm, option, decide ?? '');
    }
    case 'MISSED':
      return notice(trip, c.leftTitle(l2.trainNo), option ?? c.askLater(stnName(trip, l2.toStn)));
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
const EMAIL = {
  en: { see: 'See your trip', footer: 'Not official: confirm on NTES or call 139. You get this because your address was added to this trip on Junction. To stop, open the trip on the phone that set it up and tap "Stop emails".' },
  hi: { see: 'अपनी यात्रा देखें', footer: 'यह आधिकारिक नहीं है: NTES पर या 139 पर कॉल करके पक्का करें। यह ईमेल इसलिए आया है क्योंकि Junction पर इस यात्रा में आपका पता जोड़ा गया था। बंद करने के लिए, जिस फ़ोन पर यात्रा बनाई थी उस पर यात्रा खोलें और "ईमेल बंद करें" दबाएँ।' },
};

/** The real email sender (SES): plain text plus simple HTML. */
export function sesSender(from: string, appUrl: string, ses = new SESClient({ maxAttempts: 2 })): EmailSender {
  return async (to, n) => {
    const link = `${appUrl}${n.url}`;
    const { see, footer } = EMAIL[n.lang ?? 'en'];
    const utf8 = (Data: string) => ({ Data, Charset: 'UTF-8' });
    await ses.send(new SendEmailCommand({
      Source: `Junction <${from}>`,
      Destination: { ToAddresses: [to] },
      Message: {
        Subject: utf8(n.title),
        Body: {
          Text: utf8(`${n.body}\n\n${see}: ${link}\n\n${footer}`),
          Html: utf8(`<div style="font:18px/1.5 sans-serif"><h1 style="font-size:24px">${esc(n.title)}</h1><p>${esc(n.body)}</p><p><a href="${esc(link)}">${see}</a></p><p style="font-size:14px">${esc(footer)}</p></div>`),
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
