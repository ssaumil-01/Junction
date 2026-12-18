import { Link } from 'react-router-dom';
import { useI18n } from '../lib/i18n';

export function NotFound() {
  const { t } = useI18n();
  return (
    <>
      <h1>{t('not_found_title')}</h1>
      <Link to="/" className="btn btn-main">
        {t('go_home')}
      </Link>
    </>
  );
}
