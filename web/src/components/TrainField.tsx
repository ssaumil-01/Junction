import { useEffect, useRef, useState } from 'react';
import { ApiErr, getTrain, type Train } from '../lib/api';
import { useI18n, type Key } from '../lib/i18n';
import { useErrorText } from '../lib/ui';
import { Icon } from './Icon';

type Props = {
  id: string;
  label: Key;
  value: string;
  train?: Train;
  onValue: (v: string) => void;
  onTrain: (t: Train | undefined) => void;
  error?: string; // set by the form, e.g. "both trains are the same"
};

type Check = { kind: 'idle' } | { kind: 'checking' } | { kind: 'error'; text: string; retry: boolean };

/** Train number box: digits only, checks the number with the server as soon as it has 5 digits. */
export function TrainField({ id, label, value, train, onValue, onTrain, error }: Props) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const [check, setCheck] = useState<Check>({ kind: 'idle' });
  const [touched, setTouched] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const known = useRef(train);
  known.current = train;

  useEffect(() => {
    if (value.length !== 5) {
      if (known.current) onTrain(undefined);
      setCheck({ kind: 'idle' });
      return;
    }
    if (known.current?.trainNo === value) return;
    const ac = new AbortController();
    setCheck({ kind: 'checking' });
    getTrain(value, ac.signal)
      .then((tr) => {
        onTrain(tr);
        setCheck({ kind: 'idle' });
      })
      .catch((e: unknown) => {
        if (ac.signal.aborted) return;
        const err = e instanceof ApiErr ? e : new ApiErr('INTERNAL', String(e));
        onTrain(undefined);
        if (err.code === 'TRAIN_NOT_FOUND' || err.code === 'INVALID_TRAIN_NO') setCheck({ kind: 'error', text: t('err_not_found', { no: value }), retry: false });
        else setCheck({ kind: 'error', text: errorText(err.code, err.message), retry: true });
      });
    return () => ac.abort();
    // onTrain/t change identity on every render of the parent; the check only depends on the number.
  }, [value, attempt]);

  const short = touched && value.length > 0 && value.length < 5;
  const msg = error ?? (short ? t('err_digits') : check.kind === 'error' ? check.text : undefined);
  const ok = !msg && train?.trainNo === value;

  return (
    <div className="field">
      <label htmlFor={id}>{t(label)}</label>
      <div className="box">
      <Icon name="train" />
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        enterKeyHint="next"
        placeholder={t('f_train_ph')}
        className="num"
        value={value}
        aria-invalid={msg ? true : undefined}
        aria-describedby={`${id}-msg`}
        onChange={(e) => onValue(e.target.value.replace(/\D/g, '').slice(0, 5))}
        onBlur={() => setTouched(true)}
      />
      </div>
      <p id={`${id}-msg`} className={msg ? 'error' : ok ? 'found' : 'hint'} aria-live="polite">
        {msg ?? (ok ? <><Icon name="check" /><span>{t('train_found', { no: train.trainNo, name: train.trainName })}</span></> : check.kind === 'checking' ? t('train_checking', { no: value }) : null)}
        {msg && check.kind === 'error' && check.retry && !error && (
          <button type="button" className="link" onClick={() => setAttempt((n) => n + 1)}>
            {t('retry')}
          </button>
        )}
      </p>
    </div>
  );
}
