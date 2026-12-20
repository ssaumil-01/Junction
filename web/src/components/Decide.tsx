import { Link } from 'react-router-dom';
import type { DecideBy, TripView } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { formatDur, formatWhen } from '../lib/time';
import { Icon } from './Icon';
import { Rich } from './Rich';

export const ruleText = (l: DecideBy['lines'][number], lang: string) => (lang === 'hi' && l.textHi) || l.text;

/** The one answer about train 2's ticket: when to decide and what it costs. The status card and the Decide page share it. */
export function useDecideText() {
  const { t, lang } = useI18n();
  return (d: DecideBy, now: number): { title?: string; body: string } => {
    const left = d.deadline ? Date.parse(d.deadline) - now : 0;
    if (d.deadline && left > 0) {
      const cost = d.deductionPct === null ? t('decide_flat') : t('decide_pct', { pct: d.deductionPct });
      const after = d.deductionPct === 50 ? `${t('decide_last')} ${t('decide_early')}` : t('decide_more');
      return { title: t('decide_by', { when: formatWhen(d.deadline, lang, new Date(now)) }), body: `${t('decide_left', { dur: formatDur(left / 60_000, lang) })} ${cost} ${after}` };
    }
    if (d.deadline) return { body: t('decide_just_passed') };
    const own = d.lines.find((l) => l.ruleId === d.ruleId && !d.ruleId.startsWith('CANCEL_'));
    return { body: own ? ruleText(own, lang) : t('decide_passed') };
  };
}

/** S5 "Decide by" card, shown when the change is in danger. */
export function DecideCard({ view, now }: { view: TripView; now: number }) {
  const { t } = useI18n();
  const d = view.decideBy!;
  const { title, body } = useDecideText()(d, now);
  return (
    <section className="option" data-tone="tight" aria-label={t('decide_title')}>
      <div className="head">
        <span className="tile" data-tone="tight"><Icon name="clock" /></span>
        <h2>{title ?? t('decide_title')}</h2>
      </div>
      <p><Rich text={body} /></p>
      <Link to={`/t/${view.tripId}/decide`} className="btn btn-small">
        {t('decide_see')}
      </Link>
    </section>
  );
}
