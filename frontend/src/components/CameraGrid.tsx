import { useI18n } from '../i18n/I18nProvider';
import type { CameraInfo, RemoteAction } from '../lib/types';
import { CameraView } from './CameraView';
import { CameraIcon } from './Icons';

interface Props {
  cameras: CameraInfo[];
  frames: Record<string, string>;
  onSelect: (id: string) => void;
  onCommand: (target: string, action: RemoteAction, value?: string | number | boolean) => void;
  remoteControl: boolean;
}

export function CameraGrid({ cameras, frames, onSelect, onCommand, remoteControl }: Props) {
  const { t } = useI18n();

  if (cameras.length === 0) {
    return (
      <div className="empty" data-testid="empty-state">
        <CameraIcon size={40} />
        <p className="empty__title">{t('camera.noCameras')}</p>
        <p className="empty__hint">{t('camera.noCamerasHint')}</p>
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
          aria-label={camera.name}
        >
          <CameraView
            camera={camera}
            frameUrl={frames[camera.id]}
            mirror={false}
            onMirrorChange={() => undefined}
            onCommand={onCommand}
            remoteControl={remoteControl}
            compact
          />
        </button>
      ))}
    </div>
  );
}
