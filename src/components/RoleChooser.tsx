import { useI18n } from '../i18n/I18nProvider';
import { CameraIcon, MonitorIcon, PhoneIcon } from './Icons';

interface Props {
  onChoose: (role: 'monitor' | 'camera') => void;
}

/** First-run screen. Two buttons, no jargon, no setup. */
export function RoleChooser({ onChoose }: Props) {
  const { t } = useI18n();

  return (
    <main className="chooser">
      <div className="chooser__brand">
        <CameraIcon size={40} />
        <h1 className="chooser__title">{t('app.title')}</h1>
        <p className="chooser__tagline">{t('app.tagline')}</p>
      </div>

      <h2 className="chooser__question">{t('role.title')}</h2>
      <p className="chooser__subtitle">{t('role.subtitle')}</p>

      <div className="chooser__options">
        <button type="button" className="chooser__option" onClick={() => onChoose('monitor')}>
          <MonitorIcon size={32} />
          <strong>{t('role.monitor')}</strong>
          <span>{t('role.monitorHint')}</span>
        </button>
        <button type="button" className="chooser__option" onClick={() => onChoose('camera')}>
          <PhoneIcon size={32} />
          <strong>{t('role.camera')}</strong>
          <span>{t('role.cameraHint')}</span>
        </button>
      </div>

      <p className="chooser__note">{t('info.lanOnly')}</p>
    </main>
  );
}
