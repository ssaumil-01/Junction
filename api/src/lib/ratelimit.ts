// Per-IP / per-trip rate limits in DynamoDB (TRD §15, AP10). HTTP APIs have no WAF, so this is our guard.
import { createHmac } from 'node:crypto';
import { ApiError } from './errors';

export const LIMITS = {
  trips: { limit: 10, windowSec: 3600 }, // POST /trips 10/hour per IP
  trains: { limit: 60, windowSec: 60 }, // /trains/* 60/min per IP
  pnr: { limit: 10, windowSec: 3600 }, // /pnr/lookup 10/hour per IP
  email: { limit: 5, windowSec: 3600 }, // each one sends a real email
  refresh: { limit: 1, windowSec: 120 }, // 1 per 2 min per trip
} as const;
export type Bucket = keyof typeof LIMITS;

/** HMAC of IP + UTC date with a secret salt: no raw IPs stored, unlinkable across days. */
export function ipHash(ip: string, salt: string, now: Date): string {
  return createHmac('sha256', salt).update(`${ip}|${now.toISOString().slice(0, 10)}`).digest('hex').slice(0, 32);
}

export interface RateLimitStore {
  hitRateLimit(key: string, bucket: string, windowStart: number, expiresAt: number): Promise<number>;
}

/** Counts this request; throws RATE_LIMITED (with retryAfterSec) once the window's limit is passed. */
export async function checkRateLimit(store: RateLimitStore, key: string, bucket: Bucket, now: Date): Promise<void> {
  const { limit, windowSec } = LIMITS[bucket];
  const nowSec = Math.floor(now.getTime() / 1000);
  const windowStart = nowSec - (nowSec % windowSec);
  const count = await store.hitRateLimit(key, bucket, windowStart, windowStart + windowSec + 60);
  if (count > limit) {
    throw new ApiError('RATE_LIMITED', undefined, undefined, { retryAfterSec: windowStart + windowSec - nowSec });
  }
}
