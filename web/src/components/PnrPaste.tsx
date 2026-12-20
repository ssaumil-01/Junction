import { useEffect, useState } from 'react';
import { ApiErr, lookupPnr, type PnrInfo } from '../lib/api';
import type { Draft } from '../lib/draft';
import { useI18n, type Key } from '../lib/i18n';
import { formatDate } from '../lib/time';
import { useErrorText } from '../lib/ui';
import { Icon } from './Icon';

/** One PNR box. The number lives only here: never in the saved draft, a URL or storage. */
function PnrField({ id, label, onFound }: { id: string; label: Key; onFound: (p: PnrInfo) => void }) {
  const { t, lang } = useI18n();
  const errorText = useErrorText();
  const [value, setValue] = useState('');
  const [found, setFound] = useState<PnrInfo>();
  const [error, setError] = useState<string>();
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    setFound(undefined);
    setError(undefined);
    if (value.length !== 10) return;
    const ac = new AbortController();
    lookupPnr(value, ac.signal).then(
      (p) => {
        setFound(p);
        onFound(p);
      },
      (e: unknown) => !ac.signal.aborted && setError(e instanceof ApiErr ? errorText(e.code, e.message) : errorText('INTERNAL', '')),
    );
    return () => ac.abort();
    // The lookup depends only on the number; the callbacks change on every render of the form.
  }, [value]);

  const msg = error ?? (touched && value && value.length < 10 ? t('err_pnr_digits') : undefined);
  return (
    <div className="field">
      <label htmlFor={id}>{t(label)}</label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className="num"
        value={value}
        aria-invalid={msg ? true : undefined}
        aria-describedby={`${id}-msg`}
        onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, 10))}
        onBlur={() => setTouched(true)}
      />
      <p id={`${id}-msg`} className={msg ? 'error' : found ? 'found' : 'hint'} aria-live="polite">
        {msg ?? (found ? t('pnr_found', { no: found.trainNo, date: formatDate(found.journeyDate, lang) }) : value.length === 10 ? t('pnr_checking') : null)}
      </p>
    </div>
  );
}

/** "Have your PNRs? Paste them instead" (APP_FLOW S1): fills the same form, which stays there to check and change. */
export function PnrPaste({ onFill }: { onFill: (p: Partial<Draft>) => void }) {
  const { t } = useI18n();
  return (
    <details className="edit">
      <summary>
        <Icon name="ticket" />
        {t('pnr_open')}
      </summary>
      <p className="hint">{t('pnr_help')}</p>
      <PnrField id="pnr1" label="pnr_1" onFound={(p) => onFill({ train1: p.trainNo, board: p.boardStn, date: p.journeyDate })} />
      <PnrField id="pnr2" label="pnr_2" onFound={(p) => onFill({ train2: p.trainNo, alight: p.toStn, ...(p.ticketStatus ? { ticketStatus2: p.ticketStatus } : {}) })} />
    </details>
  );
}
