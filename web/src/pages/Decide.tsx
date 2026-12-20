import { Navigate, useParams } from 'react-router-dom';
import { ruleText, useDecideText } from '../components/Decide';
import { Icon } from '../components/Icon';
import { Rich } from '../components/Rich';
import type { DecideBy } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { formatDate } from '../lib/time';
import { stn } from '../lib/ui';
import { useTrip } from '../lib/useTrip';

const IRCTC = 'https://www.irctc.co.in/nget/train-search';

/** S7: when to decide about train 2's ticket, and every rule with its source. */
export function Decide() {
  const { tripId = '' } = useParams();
  const { t, lang } = useI18n();
  const text = useDecideText();
  const { view, failed, now } = useTrip(tripId);
  const d = view?.decideBy;
  if (failed) return <Navigate to={`/t/${tripId}`} replace />; // the status page explains what went wrong
  if (!d) return <div className="sk sk-block" aria-busy="true" />;

  const { title, body } = text(d, now);
  const own = d.lines.find((l) => l.ruleId === d.ruleId);
  const source = (l: DecideBy['lines'][number]) => (
    <p className="hint">
      <a href={l.sourceUrl} target="_blank" rel="noopener noreferrer">
        {t('decide_source')}
      </a>{' '}
      · {t('decide_checked', { date: formatDate(l.checkedOn, lang) })}
      {l.status !== 'OK' && ` · ${t('decide_unsure')}`}
    </p>
  );
  return (
    <>
      <h1>{t('decide_title')}</h1>
      <section className="option" data-tone="tight">
        {title && (
          <div className="head">
            <span className="tile" data-tone="tight"><Icon name="clock" /></span>
            <h2>{title}</h2>
          </div>
        )}
        <p><Rich text={body} /></p>
        {title && <p className="hint">{t('decide_basis', { stn: stn(view.legs[1].fromStn, view.names) })}</p>}
        {own && source(own)}
      </section>
      <a className="btn btn-main" href={IRCTC} target="_blank" rel="noopener noreferrer">
        {t('decide_irctc')}
        <Icon name="external" />
      </a>
      <section className="rules option" aria-labelledby="rules">
        <h2 id="rules">{t('decide_know')}</h2>
        <ul>
          {d.lines.filter((l) => l !== own).map((l) => (
            <li key={l.ruleId}>
              <p>{ruleText(l, lang)}</p>
              {source(l)}
            </li>
          ))}
        </ul>
      </section>
      <p className="hint">{t('decide_disclaimer')}</p>
    </>
  );
}
