import { useI18n } from '../i18n/I18nProvider';
import { LANGS } from '../i18n/dictionaries';
import type { ConnectionStatus } from '../lib/types';
import { CameraIcon, SettingsIcon } from './Icons';
import { StatusPill } from './StatusPill';

interface Props {
  status: ConnectionStatus;
  cameraCount: number;
  viewerCount: number;
  onOpenSettings: () => void;
}

export function TopBar({ status, cameraCount, viewerCount, onOpenSettings }: Props) {
  const { t, lang, setLang } = useI18n();
  const other = LANGS.find((entry) => entry.id !== lang) ?? LANGS[0];

  return (
    <header className="topbar">
      <div className="topbar__brand">
        <CameraIcon size={22} />
        <div>
          <h1 className="topbar__title">{t('app.title')}</h1>
          <p className="topbar__tagline">{t('app.tagline')}</p>
        </div>
      </div>

      <div className="topbar__meta">
        <StatusPill status={status} />
        <span className="topbar__stat">{t('status.cameras', { count: cameraCount })}</span>
        <span className="topbar__stat">{t('status.viewers', { count: viewerCount })}</span>
      </div>

      <div className="topbar__actions">
        <button
          type="button"
          className="button button--ghost"
          onClick={() => setLang(other.id)}
          aria-label={`${t('nav.language')}: ${other.label}`}
        >
          {other.short}
        </button>
        <button type="button" className="icon-button" onClick={onOpenSettings} aria-label={t('nav.settings')}>
          <SettingsIcon />
        </button>
      </div>
    </header>
  );
}
