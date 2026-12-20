// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StatusCard } from '../src/components/StatusCard';
import type { State, TripView } from '../src/lib/api';
import { I18nProvider, type Lang } from '../src/lib/i18n';
import { view } from './fixtures';

afterEach(cleanup);

const show = (v: TripView, lang: Lang = 'en') =>
  render(
    <I18nProvider lang={lang}>
      <StatusCard view={v} />
    </I18nProvider>,
  );

const CASES: [State, Partial<TripView['status']>, string, string, string, string][] = [
  ['NOT_STARTED', { unchecked: true }, '🕓', 'idle', 'Checking your trains…', 'On schedule you have 55 min to change. The first live check can take up to 5 minutes.'],
  ['NOT_STARTED', {}, '🕓', 'idle', "Watching. Trains haven't started yet.", "On schedule you have 55 min to change. We'll check again as they start."],
  ['ON_TRACK', {}, '✅', 'ok', 'On track', 'About 55 min to change at New Delhi (40–70 min).'],
  ['TIGHT', {}, '🟡', 'tight', 'Tight but likely OK', 'About 55 min to change. Be ready to move quickly.'],
  ['AT_RISK', {}, '⚠️', 'risk', 'At risk', 'Only about 55 min to change. Train 1 is 40 min late.'],
  ['LIKELY_MISS', { slackMin: -12 }, '❌', 'risk', "You'll probably miss train 2", "Train 1 reaches about 12 min after you'd need to. See your options below."],
  ['MISSED', {}, '⛔', 'risk', 'Train 2 has left', 'See later trains to Bhopal below.'],
  ['DONE', {}, '🎉', 'ok', 'Connection done', "Have a safe journey. We'll delete this trip soon."],
  ['CANCELLED', { reason: 'CANCELLED_2' }, '🚫', 'risk', 'Train 99902 is cancelled', 'Refunds for cancelled trains are automatic. See other trains below.'],
  ['CANCELLED', { reason: 'CANCELLED_1' }, '🚫', 'risk', 'Train 99901 is cancelled', "The refund for train 1 is automatic. If you can't reach New Delhi another way, decide about train 2 below."],
  ['DIVERTED', { reason: 'DIVERTED_1', skips: ['LKO', 'NDLS'] }, '↪️', 'risk', 'Train 99901 has changed its route', 'It may not stop at Lucknow or New Delhi. Check NTES, and see other trains below.'],
  ['DIVERTED', { reason: 'DIVERTED_2', skips: ['BPL'] }, '↪️', 'risk', 'Train 99902 has changed its route', 'It may not stop at Bhopal. Check NTES, and see other trains below.'],
  ['RESCHEDULED', { reason: 'RESCHEDULED_2' }, '🕒', 'tight', 'Train 99902 was rescheduled', "New departure 8:00\u00a0am. We've updated your connection."],
];

describe('StatusCard', () => {
  it.each(CASES)('%s: icon, headline and a plain sentence', (state, status, icon, tone, headline, line) => {
    const v = view(state);
    show({ ...v, status: { ...v.status, ...status } });
    const card = screen.getByRole('status');
    expect(card.getAttribute('data-tone')).toBe(tone);
    expect(card.getAttribute('aria-live')).toBe('polite');
    expect(card.textContent).toContain(icon);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(headline);
    expect(card.querySelector('p')!.textContent).toBe(line);
  });

  it('drops the range when it would be long numbers', () => {
    const v = view('ON_TRACK');
    show({ ...v, status: { ...v.status, slackMin: 768, slackLowMin: 740, slackHighMin: 800 } });
    expect(screen.getByRole('status').querySelector('p')!.textContent).toBe('About 12 hr 48 min to change at New Delhi.');
  });

  it('speaks Hindi', () => {
    show(view('AT_RISK'), 'hi');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('कनेक्शन ख़तरे में है');
    expect(screen.getByRole('status').textContent).toContain('40 मिनट लेट');
  });
});
