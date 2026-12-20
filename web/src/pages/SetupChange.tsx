import { Navigate } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { useDraft } from '../lib/draft';
import { useI18n, type Key } from '../lib/i18n';
import { formatDur, formatWhen } from '../lib/time';
import { stn, useGo } from '../lib/ui';

/** S2: only reached when the trains meet at more than one station. One tap picks and moves on. */
export function SetupChange() {
  const { t, lang } = useI18n();
  const go = useGo();
  const { draft: d, update } = useDraft();
  if (!d.preview || !d.t1 || !d.t2) return <Navigate to="/" replace />;
  const names = Object.fromEntries([...d.t1.stops, ...d.t2.stops].map((s) => [s.code, s.name]));

  return (
    <>
      <h1>{t('change_title')}</h1>
      <p>{t('change_help')}</p>
      <ul className="choices">
        {d.preview.options.map((o) => (
          <li key={o.optionId}>
            <button
              type="button"
              className="choice"
              aria-pressed={d.optionId === o.optionId}
              onClick={() => {
                update({ optionId: o.optionId });
                go('/setup/options');
              }}
            >
              <span className="tile"><Icon name={o.sameStation || o.mode === 'walk' ? 'walk' : o.mode === 'cab' ? 'cab' : 'train'} /></span>
              <span>
              <strong>
                {o.sameStation
                  ? t('change_same', { stn: stn(o.arriveStn, names) })
                  : t('change_city', { a: stn(o.arriveStn, names), b: stn(o.departStn, names) })}
              </strong>
              {!o.sameStation && <span>{t('change_move', { min: o.baseTransferMin, mode: t(`mode_${o.mode}` as Key) })}</span>}
              <span>{t('change_slack', { dur: formatDur(o.baseTransferMin + o.schedSlackMin, lang) })}</span>
              <span className="hint">{t('change_leaves', { when: formatWhen(o.schedDepChange, lang) })}</span>
              </span>
              <Icon name="next" />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
