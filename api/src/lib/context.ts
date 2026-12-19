// Per-container wiring: secrets from SSM (loaded once), the table repository and the train data provider.
import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { RailRadarProvider } from '../providers/railradar';
import type { TrainDataProvider } from '../providers/types';
import { systemClock, type Clock } from './clock';
import { Db } from './db';
import { sesSender, webPushSender, type EmailSender, type PushSender } from './notify';

export interface Secrets {
  railradarKey: string;
  rateLimitSalt: string;
  vapidPrivateKey: string;
}

/** What handlers need; tests pass fakes. */
export interface Deps {
  clock: Clock;
  db: Pick<Db, 'getCache' | 'putCache' | 'hitRateLimit' | 'createTrip' | 'getTrip' | 'deleteTrip' | 'listPush' | 'putPush' | 'deletePush' | 'getEmail' | 'putEmail' | 'deleteEmail' | 'getWatch' | 'updateWatch' | 'updateTrip' | 'putObs' | 'recentObs' | 'claimNotification' | 'claimReminder' | 'replayFrames'>;
  provider: TrainDataProvider;
  salt: () => Promise<string>;
  push: PushSender;
  email: EmailSender;
}

let secretsPromise: Promise<Secrets> | undefined;

/** Reads /cnj/railradar/apiKey, /cnj/ratelimit/salt and /cnj/vapid/privateKey once per container. Values are never logged. */
export function loadSecrets(prefix = process.env.SSM_PREFIX ?? '/cnj', ssm = new SSMClient({})): Promise<Secrets> {
  secretsPromise ??= (async () => {
    const names = { railradarKey: `${prefix}/railradar/apiKey`, rateLimitSalt: `${prefix}/ratelimit/salt`, vapidPrivateKey: `${prefix}/vapid/privateKey` };
    const r = await ssm.send(new GetParametersCommand({ Names: Object.values(names), WithDecryption: true }));
    const get = (n: string) => {
      const v = r.Parameters?.find((p) => p.Name === n)?.Value;
      if (!v) throw new Error(`missing SSM parameter ${n}`);
      return v;
    };
    return { railradarKey: get(names.railradarKey), rateLimitSalt: get(names.rateLimitSalt), vapidPrivateKey: get(names.vapidPrivateKey) };
  })().catch((e) => {
    secretsPromise = undefined; // retry on the next request instead of caching the failure
    throw e;
  });
  return secretsPromise;
}

export type LiveDeps = Deps & { db: Db; quotaUsedFrac: () => number };
let deps: LiveDeps | undefined;

export function liveDeps(): LiveDeps {
  if (deps) return deps;
  const db = new Db(process.env.TABLE_NAME ?? 'cnj-main');
  const clock = systemClock;
  const quota = Number(process.env.QUOTA_MONTHLY ?? 30000);
  const provider = new RailRadarProvider({
    apiKey: async () => (await loadSecrets()).railradarKey,
    clock,
    ...(process.env.RAILRADAR_BASE_URL ? { baseUrl: process.env.RAILRADAR_BASE_URL } : {}),
    // AP11: count every upstream call; a failed count must never fail the user's request.
    onCall: () => db.countUpstreamCall(clock.now(), quota).then((n) => void (used = n), () => undefined),
  });
  let used = 0; // this month's upstream calls, as last counted by this container
  // VAPID subject: the app's https URL (allowed by RFC 8292), so no personal email ships in config.
  const appUrl = process.env.PUBLIC_APP_URL ?? 'https://junction.amplify.app';
  const push = webPushSender(async () => (await loadSecrets()).vapidPrivateKey, process.env.VAPID_PUBLIC_KEY ?? '', appUrl);
  const email = sesSender(process.env.SES_FROM ?? '', appUrl);
  deps = { clock, db, provider, push, email, salt: async () => (await loadSecrets()).rateLimitSalt, quotaUsedFrac: () => used / quota };
  return deps;
}
