import { describe, expect, it } from 'vitest';
import { hashToken, newOwnerToken, newTripId, TRIP_ID, tokenMatches } from '../src/lib/tokens';
import { checkRateLimit, ipHash, type RateLimitStore } from '../src/lib/ratelimit';

describe('tokens', () => {
  it('makes URL-safe ids of the right length, all different', () => {
    const ids = new Set(Array.from({ length: 500 }, newTripId));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id).toMatch(TRIP_ID);
    expect(newOwnerToken()).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
  it('matches a token only against its own hash', () => {
    const t = newOwnerToken();
    const h = hashToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenMatches(t, h)).toBe(true);
    expect(tokenMatches(newOwnerToken(), h)).toBe(false);
    expect(tokenMatches(undefined, h)).toBe(false);
    expect(tokenMatches(t, undefined)).toBe(false);
    expect(tokenMatches(t, 'abc')).toBe(false);
  });
});

describe('rate limit', () => {
  const store = (): RateLimitStore & { counts: Map<string, number>; calls: unknown[][] } => {
    const counts = new Map<string, number>();
    const calls: unknown[][] = [];
    return {
      counts, calls,
      async hitRateLimit(key, bucket, windowStart, expiresAt) {
        calls.push([key, bucket, windowStart, expiresAt]);
        const k = `${key}#${bucket}#${windowStart}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
        return counts.get(k)!;
      },
    };
  };

  it('hashes IPs with the salt and day, never storing the raw IP', () => {
    const now = new Date('2026-12-18T10:00:00Z');
    const h = ipHash('203.0.113.7', 'salt', now);
    expect(h).toHaveLength(32);
    expect(h).not.toContain('203');
    expect(ipHash('203.0.113.7', 'salt', new Date('2026-12-19T10:00:00Z'))).not.toBe(h);
    expect(ipHash('203.0.113.7', 'other', now)).not.toBe(h);
  });

  it('allows the limit, then refuses with the seconds left in the window', async () => {
    const s = store();
    const now = new Date('2026-12-18T10:00:30Z');
    await checkRateLimit(s, 'trip1', 'refresh', now); // 1 per 2 min
    const e = await checkRateLimit(s, 'trip1', 'refresh', now).catch((x) => x);
    expect(e.code).toBe('RATE_LIMITED');
    expect(e.details.retryAfterSec).toBe(90);
    expect(s.calls[0]).toEqual(['trip1', 'refresh', 1797588000, 1797588180]);
  });

  it('starts a fresh count in the next window', async () => {
    const s = store();
    await checkRateLimit(s, 'trip1', 'refresh', new Date('2026-12-18T10:00:30Z'));
    await expect(checkRateLimit(s, 'trip1', 'refresh', new Date('2026-12-18T10:02:01Z'))).resolves.toBeUndefined();
  });
});
