import { useState } from 'react';
import { ApiErr, patchTrip, type TripChoices, type TripView } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { ownerToken } from '../lib/store';
import { useErrorText } from '../lib/ui';
import { Icon } from './Icon';
import { Questions } from './Questions';

/** S5 owner control "Edit extra time": the setup questions again. Each tap is saved at once. */
export function EditTrip({ tripId, owner, onChanged }: { tripId: string; owner: NonNullable<TripView['owner']>; onChanged: (v: TripView) => void }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const [pending, setPending] = useState<Partial<TripChoices> | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: true } | null>(null);

  async function change(c: Partial<TripChoices>) {
    const token = ownerToken(tripId);
    if (!token || pending) return; // one save at a time, so the last tap always matches what is stored
    setPending(c);
    setMsg(null);
    try {
      onChanged(await patchTrip(tripId, token, c));
      setMsg({ text: t('edit_saved') });
    } catch (e) {
      const x = e instanceof ApiErr ? e : new ApiErr('INTERNAL', String(e));
      setMsg({ text: errorText(x.code, x.message), error: true });
    } finally {
      setPending(null);
    }
  }

  return (
    <details className="edit">
      <summary>
        <Icon name="edit" />
        {t('edit_title')}
      </summary>
      <Questions values={{ ...owner, ...pending }} onChange={change} />
      <p role="status" className="hint">
        {pending ? t('edit_saving') : !msg?.error && msg?.text}
      </p>
      {msg?.error && (
        <p className="alert" role="alert">
          {msg.text}
        </p>
      )}
    </details>
  );
}
