import { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { EmailAlerts } from '../components/EmailAlerts';
import { Icon } from '../components/Icon';
import { Rich } from '../components/Rich';
import { ApiErr } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { enablePush, type PushResult } from '../lib/push';
import { ownerToken } from '../lib/store';
import { useErrorText, useToast } from '../lib/ui';

/** S4: turn on phone alerts for a trip (APP_FLOW). Alerts are never required: "Go to my status" is always there. */
export function SetupAlerts() {
  const { t } = useI18n();
  const errorText = useErrorText();
  const toast = useToast();
  const navigate = useNavigate();
  const tripId = useSearchParams()[0].get('t') ?? '';
  const token = ownerToken(tripId);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Exclude<PushResult, 'ok'> | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!token) return <Navigate to={tripId ? `/t/${tripId}` : '/'} replace />;
  const status = `/t/${tripId}`;

  async function allow() {
    setBusy(true);
    setError(null);
    try {
      const r = await enablePush(tripId, token!);
      if (r !== 'ok') return setResult(r);
      toast({ text: t('alerts_on'), ms: 4000 });
      navigate(status, { replace: true });
    } catch (e) {
      const x = e instanceof ApiErr ? e : new ApiErr('INTERNAL', String(e));
      setError(errorText(x.code, x.message));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="option">
        <div className="head">
          <span className="tile"><Icon name="bell" /></span>
          <h1>{t('alerts_title')}</h1>
        </div>
        <p><Rich text={t('alerts_text')} /></p>
      </section>
      {result && (
        <p className="alert" role="alert">
          {t(result === 'denied' ? 'alerts_blocked' : 'alerts_unsupported')}
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!result && (
        <button type="button" className="btn btn-main" onClick={allow} disabled={busy} aria-busy={busy || undefined}>
          {busy ? t('alerts_working') : t('alerts_btn')}
        </button>
      )}
      <Link to={status} replace className={result ? 'btn btn-main' : 'btn btn-quiet'}>
        {t('alerts_skip')}
      </Link>
      <EmailAlerts tripId={tripId} on={false} onChanged={() => navigate(status, { replace: true })} />
    </>
  );
}
