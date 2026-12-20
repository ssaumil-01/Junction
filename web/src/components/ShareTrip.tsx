import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/ui';
import { Icon } from './Icon';

/** Sends the read-only link through the phone's share sheet, or copies it. Built from the id alone, so the owner key can never be in it. */
export function ShareTrip({ tripId }: { tripId: string }) {
  const { t } = useI18n();
  const toast = useToast();
  const url = `${window.location.origin}/t/${tripId}`;
  async function share() {
    try {
      if (navigator.share) return await navigator.share({ text: t('share_text'), url });
    } catch (e) {
      if ((e as Error).name === 'AbortError') return; // closed the share sheet
    }
    const copied = await navigator.clipboard?.writeText(url).then(() => true, () => false);
    toast({ text: copied ? t('share_copied') : url, ms: copied ? 4000 : 15_000 });
  }
  return (
    <button type="button" className="btn btn-wide" onClick={share}>
      <Icon name="share" />
      {t('share_btn')}
    </button>
  );
}
