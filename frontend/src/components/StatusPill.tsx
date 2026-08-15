import { useI18n } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/dictionaries';
import type { ConnectionStatus } from '../lib/types';

const STATUS_KEYS: Record<ConnectionStatus, TranslationKey> = {
  idle: 'status.idle',
  connecting: 'status.connecting',
  open: 'status.open',
  reconnecting: 'status.reconnecting',
  closed: 'status.closed',
  error: 'status.error',
};

interface Props {
  status: ConnectionStatus;
}

export function StatusPill({ status }: Props) {
  const { t } = useI18n();
  return (
    <span className={`pill pill--${status}`} role="status" aria-live="polite" data-testid="status-pill">
      <span className="pill__dot" aria-hidden="true" />
      {t(STATUS_KEYS[status])}
    </span>
  );
}
