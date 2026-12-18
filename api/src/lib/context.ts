// Per-container wiring: secrets from SSM (loaded once), the table repository and the train data provider.
import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { RailRadarProvider } from '../providers/railradar';
import type { TrainDataProvider } from '../providers/types';
import { systemClock, type Clock } from './clock';
import { Db } from './db';

export interface Secrets {
  railradarKey: string;
  rateLimitSalt: string;
}

/** What handlers need; tests pass fakes. */
export interface Deps {
  clock: Clock;
  db: Pick<Db, 'getCache' | 'putCache' | 'hitRateLimit' | 'createTrip' | 'getTrip' | 'deleteTrip' | 'listPush' | 'putPush' | 'deletePush' | 'getEmail'>;
  provider: TrainDataProvider;
  salt: () => Promise<string>;
}

let secretsPromise: Promise<Secrets> | undefined;

/** Reads /cnj/railradar/apiKey and /cnj/ratelimit/salt once per container. Values are never logged. */
export function loadSecrets(prefix = process.env.SSM_PREFIX ?? '/cnj', ssm = new SSMClient({})): Promise<Secrets> {
  secretsPromise ??= (async () => {
    const names = { railradarKey: `${prefix}/railradar/apiKey`, rateLimitSalt: `${prefix}/ratelimit/salt` };
    const r = await ssm.send(new GetParametersCommand({ Names: Object.values(names), WithDecryption: true }));
    const get = (n: string) => {
      const v = r.Parameters?.find((p) => p.Name === n)?.Value;
      if (!v) throw new Error(`missing SSM parameter ${n}`);
      return v;
    };
    return { railradarKey: get(names.railradarKey), rateLimitSalt: get(names.rateLimitSalt) };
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
  deps = { clock, db, provider, salt: async () => (await loadSecrets()).rateLimitSalt, quotaUsedFrac: () => used / quota };
  return deps;
}
