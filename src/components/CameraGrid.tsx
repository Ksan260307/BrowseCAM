import { useI18n } from '../i18n/I18nProvider';
import type { RemoteAction } from '../lib/control';
import type { CameraEntry } from '../lib/types';
import { CameraView } from './CameraView';
import { CameraIcon } from './Icons';

interface Props {
  cameras: CameraEntry[];
  onSelect: (id: string) => void;
  onCommand: (id: string, action: RemoteAction, value?: number | boolean) => void;
  onAdd: () => void;
  registerVideo?: (id: string, element: HTMLVideoElement | null) => void;
}

export function CameraGrid({ cameras, onSelect, onCommand, onAdd, registerVideo }: Props) {
  const { t } = useI18n();

  if (cameras.length === 0) {
    return (
      <div className="empty" data-testid="empty-state">
        <CameraIcon size={40} />
        <p className="empty__title">{t('cameras.empty')}</p>
        <p className="empty__hint">{t('cameras.emptyHint')}</p>
        <button type="button" className="button button--primary" onClick={onAdd}>
          {t('pairing.add')}
        </button>
      </div>
    );
  }

  return (
    <div className="grid" data-testid="camera-grid">
      {cameras.map((camera) => (
        <button
          key={camera.id}
          type="button"
          className="grid__cell"
          onClick={() => onSelect(camera.id)}
          aria-label={camera.name || camera.id}
        >
          <CameraView
            camera={camera}
            mirror={false}
            onMirrorChange={() => undefined}
            onCommand={onCommand}
            registerVideo={registerVideo}
            compact
          />
        </button>
      ))}
    </div>
  );
}
