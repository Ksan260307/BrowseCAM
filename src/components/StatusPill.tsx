import { useI18n } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/dictionaries';
import type { LinkState } from '../lib/types';

const STATE_KEYS: Record<LinkState, TranslationKey> = {
  idle: 'state.idle',
  preparing: 'state.preparing',
  awaiting: 'state.awaiting',
  connecting: 'state.connecting',
  live: 'state.live',
  closed: 'state.closed',
  failed: 'state.failed',
};

interface Props {
  state: LinkState;
}

export function StatusPill({ state }: Props) {
  const { t } = useI18n();
  return (
    <span className={`pill pill--${state}`} role="status" aria-live="polite" data-testid="status-pill">
      <span className="pill__dot" aria-hidden="true" />
      {t(STATE_KEYS[state])}
    </span>
  );
}
