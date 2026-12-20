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
  ['NOT_STARTED', { unchecked: true }, 'clock', 'idle', 'Checking your trains…', 'On schedule you have 55 min to spare. The first live check can take up to 5 minutes.'],
  ['NOT_STARTED', {}, 'clock', 'idle', "Watching. Trains haven't started yet.", "On schedule you have 55 min to spare. We'll check again as they start."],
  ['ON_TRACK', {}, 'ok', 'ok', 'On track', 'About 55 min to spare at New Delhi (40–70 min).'],
  ['TIGHT', {}, 'tight', 'tight', 'Tight but likely OK', 'About 55 min to spare. Be ready to move quickly.'],
  ['AT_RISK', {}, 'warn', 'risk', 'At risk', 'Only about 55 min to spare. Train 1 is 40 min late.'],
  ['LIKELY_MISS', { slackMin: -12 }, 'miss', 'risk', "You'll probably miss train 2", "Train 1 reaches about 12 min after you'd need to. See your options below."],
  ['LIKELY_MISS', { slackMin: 4 }, 'miss', 'risk', "You'll probably miss train 2", 'Only about 4 min to spare. Train 1 is 40 min late.'],
  ['AT_RISK', { slackMin: -3 }, 'warn', 'risk', 'At risk', "Train 1 reaches about 3 min after you'd need to. See your options below."],
  ['MISSED', {}, 'left', 'risk', 'Train 2 has left', 'See later trains to Bhopal below.'],
  ['DONE', {}, 'done', 'ok', 'Connection done', "Have a safe journey. We'll delete this trip soon."],
  ['CANCELLED', { reason: 'CANCELLED_2' }, 'ban', 'risk', 'Train 99902 is cancelled', 'Refunds for cancelled trains are automatic. See other trains below.'],
  ['CANCELLED', { reason: 'CANCELLED_1' }, 'ban', 'risk', 'Train 99901 is cancelled', "The refund for train 1 is automatic. If you can't reach New Delhi another way, decide about train 2 below."],
  ['DIVERTED', { reason: 'DIVERTED_1', skips: ['LKO', 'NDLS'] }, 'divert', 'risk', 'Train 99901 has changed its route', 'It may not stop at Lucknow or New Delhi. Check NTES, and see other trains below.'],
  ['DIVERTED', { reason: 'DIVERTED_2', skips: ['BPL'] }, 'divert', 'risk', 'Train 99902 has changed its route', 'It may not stop at Bhopal. Check NTES, and see other trains below.'],
  ['RESCHEDULED', { reason: 'RESCHEDULED_2' }, 'calendar', 'tight', 'Train 99902 was rescheduled', "New departure 8:00\u00a0am. We've updated your connection."],
];

describe('StatusCard', () => {
  it.each(CASES)('%s: icon, headline and a plain sentence', (state, status, icon, tone, headline, line) => {
    const v = view(state);
    show({ ...v, status: { ...v.status, ...status } });
    const card = screen.getByRole('status');
    expect(card.getAttribute('data-tone')).toBe(tone);
    expect(card.getAttribute('aria-live')).toBe('polite');
    expect(card.querySelector('svg')!.dataset.icon).toBe(icon);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(headline);
    expect(card.querySelector('p')!.textContent).toBe(line);
  });

  it('drops the range when it would be long numbers', () => {
    const v = view('ON_TRACK');
    show({ ...v, status: { ...v.status, slackMin: 768, slackLowMin: 740, slackHighMin: 800 } });
    expect(screen.getByRole('status').querySelector('p')!.textContent).toBe('About 12 hr 48 min to spare at New Delhi.');
  });

  it('splits the time between the trains into what changing takes and what is left', () => {
    const v = view('ON_TRACK');
    const bar = (slackMin: number, state: State = 'ON_TRACK') => {
      cleanup();
      show({ ...v, change: { ...v.change, requiredTransferMin: 25 }, status: { ...v.status, state, slackMin } });
      const box = document.querySelector('.safety');
      return box && [box.querySelector('h2')!.textContent, box.querySelector('.safety-key')!.textContent, [...box.querySelectorAll('[data-part]')].map((e) => e.getAttribute('data-part')).join()];
    };
    expect(bar(30)).toEqual(['55 min between your trains', 'You need 25 min 30 min to spare', 'need,spare']);
    expect(bar(0, 'AT_RISK')).toEqual(['25 min between your trains', 'You need 25 min 0 min to spare', 'need']);
    expect(bar(-12, 'LIKELY_MISS')).toEqual(['13 min between your trains', 'You need 25 min 12 min too short', 'need,short']);
    expect(bar(-40, 'LIKELY_MISS')).toEqual(['Train 1 gets in after train 2 leaves', 'You need 25 min 40 min too short', 'short']);
    expect(bar(30, 'CANCELLED')).toBeNull();
  });

  it('speaks Hindi', () => {
    show(view('AT_RISK'), 'hi');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('कनेक्शन ख़तरे में है');
    expect(screen.getByRole('status').textContent).toContain('40 मिनट लेट');
  });
});
