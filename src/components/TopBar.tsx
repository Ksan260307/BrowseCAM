import { useI18n } from '../i18n/I18nProvider';
import { LANGS } from '../i18n/dictionaries';
import type { Role } from '../lib/types';
import { CameraIcon, MonitorIcon, PhoneIcon, SettingsIcon } from './Icons';

interface Props {
  role: Role;
  cameraCount: number;
  onSwitchRole: (role: 'monitor' | 'camera') => void;
  onOpenSettings: () => void;
}

export function TopBar({ role, cameraCount, onSwitchRole, onOpenSettings }: Props) {
  const { t, lang, setLang } = useI18n();
  const other = LANGS.find((entry) => entry.id !== lang) ?? LANGS[0];
  const isMonitor = role === 'monitor';

  return (
    <header className="topbar">
      <div className="topbar__brand">
        <CameraIcon size={22} />
        <div>
          <h1 className="topbar__title">{t('app.title')}</h1>
          <p className="topbar__tagline">{t('app.tagline')}</p>
        </div>
      </div>

      {isMonitor && (
        <div className="topbar__meta">
          <span className="topbar__stat">{t('cameras.count', { count: cameraCount })}</span>
        </div>
      )}

      <div className="topbar__actions">
        <button
          type="button"
          className="button button--ghost"
          onClick={() => onSwitchRole(isMonitor ? 'camera' : 'monitor')}
        >
          {isMonitor ? <PhoneIcon size={16} /> : <MonitorIcon size={16} />}
          <span className="topbar__switchLabel">
            {isMonitor ? t('role.switchToCamera') : t('role.switchToMonitor')}
          </span>
        </button>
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
