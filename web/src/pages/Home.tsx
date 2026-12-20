import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '../components/Icon';
import { MyTrips } from '../components/MyTrips';
import { PnrPaste } from '../components/PnrPaste';
import { Rich } from '../components/Rich';
import { StationField } from '../components/StationField';
import { TrainField } from '../components/TrainField';
import { ApiErr, previewConnection, type Train } from '../lib/api';
import { requestOf, useDraft, type Draft } from '../lib/draft';
import { useI18n } from '../lib/i18n';
import { addDays, formatDate, istDate } from '../lib/time';
import { stn, useErrorText, useGo } from '../lib/ui';

type FormError = { text: string; nextDate?: string };
type FieldErrors = Partial<Record<'board' | 'alight', string>>;

const namesOf = (...trains: (Train | undefined)[]) =>
  Object.fromEntries(trains.flatMap((tr) => tr?.stops ?? []).map((s) => [s.code, s.name]));

/** Two tracks meeting at a station: what the app watches. */
function Tracks() {
  return (
    <svg className="hero-art" viewBox="0 0 328 72" fill="none" aria-hidden="true">
      <path d="M0 16h92c34 0 34 20 68 20h168M0 56h92c34 0 34-20 68-20" stroke="#c9d6ea" strokeOpacity=".3" strokeWidth="14" strokeDasharray="3 9" />
      <path d="M0 16h92c34 0 34 20 68 20h168" stroke="#5fd9c3" strokeWidth="4" />
      <path d="M0 56h92c34 0 34-20 68-20" stroke="#fff" strokeWidth="4" />
      <circle cx="164" cy="36" r="10" fill="#12294f" stroke="#fff" strokeWidth="4" />
      <path d="M18 44h50c10 0 16 6 18 12 0 5-3 8-8 8H18a4 4 0 0 1-4-4V48a4 4 0 0 1 4-4z" fill="#fff" />
      <path d="M228 24h50c10 0 16 6 18 12 0 5-3 8-8 8h-60a4 4 0 0 1-4-4V28a4 4 0 0 1 4-4z" fill="#5fd9c3" />
      <path d="M22 50h8M36 50h8M50 50h8M66 50h8M232 30h8M246 30h8M260 30h8M276 30h8" stroke="#12294f" strokeWidth="5" />
    </svg>
  );
}

export function Home() {
  const { t, lang } = useI18n();
  const errorText = useErrorText();
  const go = useGo();
  const { draft: d, update } = useDraft();
  // Any change to the journey makes an earlier search result out of date.
  const edit = useCallback((p: Partial<Draft>) => update({ ...p, preview: undefined, optionId: undefined }), [update]);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<FormError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const errorRef = useRef<HTMLDivElement>(null);
  const today = istDate();

  // Sensible defaults, so most people only type two numbers: get on at the first stop, get off at the last.
  useEffect(() => {
    if (d.t1 && !d.t1.stops.some((s) => s.code === d.board && s.dep)) edit({ board: d.t1.stops[0]!.code });
  }, [d.t1, d.board, edit]);
  useEffect(() => {
    if (d.t2 && !d.t2.stops.some((s) => s.code === d.alight && s.arr)) edit({ alight: d.t2.stops.at(-1)!.code });
  }, [d.t2, d.alight, edit]);
  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  const same = d.train1.length === 5 && d.train1 === d.train2;
  const ready = !!d.t1 && !!d.t2 && !same && !!d.board && !!d.alight && !!d.date;
  const names = namesOf(d.t1, d.t2);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const p = await previewConnection(requestOf(d));
      const only = p.options.length === 1 ? p.options[0]!.optionId : undefined;
      update({ preview: p, optionId: only });
      go(only ? '/setup/options' : '/setup/change');
    } catch (err) {
      const x = err instanceof ApiErr ? err : new ApiErr('INTERNAL', String(err));
      const field = x.details.field;
      if (x.code === 'NOT_RUNNING_ON_DATE' && typeof x.details.nextRunDate === 'string') {
        const next = x.details.nextRunDate;
        setFormError({
          text: t('err_not_running', { no: d.train1, station: stn(d.board, names), date: formatDate(d.date, lang), next: formatDate(next, lang) }),
          nextDate: next,
        });
      } else if (x.code === 'VALIDATION' && (field === 'leg1.boardStn' || field === 'leg2.alightStn')) {
        setFieldErrors({ [field === 'leg1.boardStn' ? 'board' : 'alight']: field === 'leg2.alightStn' && lang !== 'en' ? t('err_alight') : errorText(x.code, x.message) });
      } else if (x.code === 'TRAIN_NOT_FOUND') {
        setFormError({ text: t('err_check') });
      } else {
        setFormError({ text: errorText(x.code, x.message) });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="hero">
        <div className="hero-in">
          <h1>{t('hero')}</h1>
          <p>
            <Rich text={t('hero_sub')} />
          </p>
          <Tracks />
        </div>
      </section>
      <MyTrips />

      <form className="setup" onSubmit={submit} noValidate>
        <div className="pair">
        <fieldset className="card">
          <legend>
            <span className="tile"><Icon name="train" /></span>
            {t('step1')}
          </legend>
          <TrainField id="train1" label="f_train1" value={d.train1} train={d.t1} onValue={(v) => edit({ train1: v })} onTrain={(tr) => edit({ t1: tr })} />
          {d.t1 && (
            <>
              <StationField id="board" label="f_board" stops={d.t1.stops.filter((s) => s.dep)} value={d.board} onPick={(board) => edit({ board })} error={fieldErrors.board} />
              <div className="field">
                <label htmlFor="date">{t('f_date')}</label>
                <div className="box">
                  <Icon name="calendar" />
                  <input id="date" type="date" value={d.date} min={addDays(today, -1)} max={addDays(today, 120)} onChange={(e) => edit({ date: e.target.value })} />
                </div>
              </div>
            </>
          )}
        </fieldset>

        <fieldset className="card">
          <legend>
            <span className="tile"><Icon name="change" /></span>
            {t('step2')}
          </legend>
          <TrainField
            id="train2"
            label="f_train2"
            value={d.train2}
            train={d.t2}
            onValue={(v) => edit({ train2: v })}
            onTrain={(tr) => edit({ t2: tr })}
            error={same ? t('err_same') : undefined}
          />
          {d.t2 && !same && (
            <StationField id="alight" label="f_alight" stops={d.t2.stops.filter((s) => s.arr)} value={d.alight} onPick={(alight) => edit({ alight })} error={fieldErrors.alight} />
          )}
        </fieldset>
        </div>

        {formError && (
          <div className="alert" ref={errorRef} tabIndex={-1} role="alert">
            <p>{formError.text}</p>
            {formError.nextDate && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  edit({ date: formError.nextDate });
                  setFormError(null);
                }}
              >
                {t('use_date', { date: formatDate(formError.nextDate, lang) })}
              </button>
            )}
          </div>
        )}

        <button type="submit" className="btn btn-main" disabled={!ready || busy} aria-busy={busy || undefined}>
          {busy ? t('finding') : t('find_btn')}
        </button>

        <PnrPaste
          onFill={(p) =>
            // Forget a different train that was there before, or its stops would replace the station from the ticket.
            edit({ ...p, ...(p.train1 && p.train1 !== d.train1 ? { t1: undefined } : {}), ...(p.train2 && p.train2 !== d.train2 ? { t2: undefined } : {}) })
          }
        />
      </form>
    </>
  );
}
