// Capability IDs and owner tokens (TRD §15): random, URL-safe, owner token stored only as SHA-256.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'; // 64 chars: no modulo bias

export function randomId(len: number): string {
  let s = '';
  for (const b of randomBytes(len)) s += ALPHABET[b & 63];
  return s;
}

export const newTripId = (): string => randomId(21); // ~126 bits, the read-only family link
export const newOwnerToken = (): string => randomId(32); // ~192 bits, returned once
export const TRIP_ID = /^[A-Za-z0-9_-]{21}$/;

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Timing-safe check of a presented owner token against the stored hash. */
export function tokenMatches(token: string | undefined, storedHash: string | undefined): boolean {
  if (!token || !storedHash) return false;
  const a = Buffer.from(hashToken(token), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
