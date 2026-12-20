import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Questions } from '../components/Questions';
import { ApiErr, createTrip } from '../lib/api';
import { requestOf, useDraft } from '../lib/draft';
import { useI18n } from '../lib/i18n';
import { cacheView, saveOwner } from '../lib/store';
import { enablePush, pushAllowed } from '../lib/push';
import { useErrorText, useGo, useToast } from '../lib/ui';

/** S3: three questions with safe defaults already chosen, then Start watching. */
export function SetupOptions() {
  const { t, lang } = useI18n();
  const errorText = useErrorText();
  const go = useGo();
  const navigate = useNavigate();
  const toast = useToast();
  const { draft: d, update, reset } = useDraft();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  if (!d.preview || !d.optionId) return <Navigate to="/" replace />;
  const optionId = d.optionId;

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const c = await createTrip(requestOf(d), optionId, { extraBufferMin: d.extraBufferMin, linkedPnr: d.linkedPnr, ticketStatus2: d.ticketStatus2, lang }, d.idemKey);
      saveOwner(c.tripId, c.ownerToken);
      // Alerts are on by default: a phone that already allowed them signs the new trip up without asking again.
      const auto = pushAllowed() && (await enablePush(c.tripId, c.ownerToken).catch(() => null)) === 'ok';
      cacheView(auto && c.trip.owner ? { ...c.trip, owner: { ...c.trip.owner, alerts: { ...c.trip.owner.alerts, push: true } } } : c.trip);
      // Plain navigate, batched with the reset: a view transition would render this page once more with an empty draft.
      navigate(auto ? `/t/${c.tripId}` : `/setup/alerts?t=${c.tripId}`, { replace: true });
      reset();
      if (auto) toast({ text: t('alerts_on'), ms: 4000 });
    } catch (e) {
      const x = e instanceof ApiErr ? e : new ApiErr('INTERNAL', String(e));
      if (x.code === 'VALIDATION' && x.details.field === 'optionId') return go('/setup/change');
      setError(errorText(x.code, x.message));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>{t('options_title')}</h1>
      <Questions values={d} onChange={update} cards />
      {error && (
        <p className="alert" ref={errorRef} tabIndex={-1} role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn btn-main" onClick={start} disabled={busy} aria-busy={busy || undefined}>
        {busy ? t('starting') : t('start_btn')}
      </button>
    </>
  );
}
