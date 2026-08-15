import { useEffect, useRef, useState } from 'react';

import { useI18n } from '../i18n/I18nProvider';
import { useFullscreen } from '../hooks/useFullscreen';
import { formatResolution, snapshotFilename } from '../lib/format';
import type { CameraInfo, RemoteAction } from '../lib/types';
import {
  FullscreenIcon,
  MirrorIcon,
  PauseIcon,
  PlayIcon,
  SnapshotIcon,
  TorchIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './Icons';

const ZOOM_STEPS = [1, 1.5, 2, 3];

interface Props {
  camera: CameraInfo;
  frameUrl?: string;
  mirror: boolean;
  onMirrorChange: (mirror: boolean) => void;
  onCommand: (target: string, action: RemoteAction, value?: string | number | boolean) => void;
  remoteControl: boolean;
  compact?: boolean;
}

export function CameraView({
  camera,
  frameUrl,
  mirror,
  onMirrorChange,
  onCommand,
  remoteControl,
  compact = false,
}: Props) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const { isFullscreen, toggle, supported } = useFullscreen(containerRef);
  const [zoomIndex, setZoomIndex] = useState(0);
  const zoom = ZOOM_STEPS[zoomIndex];

  // A camera that goes offline should not keep showing a stale still.
  useEffect(() => {
    if (!camera.videoEnabled) setZoomIndex(0);
  }, [camera.videoEnabled]);

  const saveStill = () => {
    if (!frameUrl) return;
    const link = document.createElement('a');
    link.href = frameUrl;
    link.download = snapshotFilename(camera.name);
    link.click();
  };

  const transform = `scale(${zoom}) scaleX(${mirror ? -1 : 1})`;

  return (
    <div className={`view ${compact ? 'view--compact' : ''}`} ref={containerRef}>
      <div className="view__stage">
        {frameUrl ? (
          <img className="view__image" src={frameUrl} alt={camera.name} style={{ transform }} />
        ) : (
          <div className="view__placeholder">
            <span className="spinner" aria-hidden="true" />
            {t('camera.joining')}
          </div>
        )}
        {!camera.videoEnabled && <span className="view__badge view__badge--paused">{t('camera.paused')}</span>}
        {camera.videoEnabled && <span className="view__badge view__badge--live">{t('camera.live')}</span>}
      </div>

      <div className="view__meta">
        <strong className="view__name">{camera.name}</strong>
        <span className="view__stat">{formatResolution(camera.width, camera.height)}</span>
        <span className="view__stat">{t('settings.fpsUnit', { value: camera.fps })}</span>
      </div>

      {!compact && (
        <div className="view__controls" role="group" aria-label={t('tabs.label')}>
          <button
            type="button"
            className="icon-button"
            onClick={() => setZoomIndex((index) => Math.max(0, index - 1))}
            disabled={zoomIndex === 0}
            aria-label={t('controls.zoomOut')}
            title={t('controls.zoomOut')}
          >
            <ZoomOutIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => setZoomIndex((index) => Math.min(ZOOM_STEPS.length - 1, index + 1))}
            disabled={zoomIndex === ZOOM_STEPS.length - 1}
            aria-label={t('controls.zoomIn')}
            title={t('controls.zoomIn')}
          >
            <ZoomInIcon />
          </button>
          <button
            type="button"
            className={`icon-button ${mirror ? 'is-on' : ''}`}
            onClick={() => onMirrorChange(!mirror)}
            aria-pressed={mirror}
            aria-label={t('controls.mirror')}
            title={t('controls.mirror')}
          >
            <MirrorIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={saveStill}
            disabled={!frameUrl}
            aria-label={t('controls.snapshot')}
            title={t('controls.snapshot')}
          >
            <SnapshotIcon />
          </button>
          {supported && (
            <button
              type="button"
              className="icon-button"
              onClick={() => void toggle()}
              aria-label={isFullscreen ? t('controls.exitFullscreen') : t('controls.fullscreen')}
              title={isFullscreen ? t('controls.exitFullscreen') : t('controls.fullscreen')}
            >
              <FullscreenIcon />
            </button>
          )}

          {remoteControl && (
            <>
              <span className="view__divider" aria-hidden="true" />
              <button
                type="button"
                className="icon-button"
                onClick={() => onCommand(camera.id, camera.videoEnabled ? 'pause' : 'resume')}
                aria-label={camera.videoEnabled ? t('controls.remotePause') : t('controls.remoteResume')}
                title={camera.videoEnabled ? t('controls.remotePause') : t('controls.remoteResume')}
              >
                {camera.videoEnabled ? <PauseIcon /> : <PlayIcon />}
              </button>
              <button
                type="button"
                className={`icon-button ${camera.torch ? 'is-on' : ''}`}
                onClick={() => onCommand(camera.id, 'torch', !camera.torch)}
                aria-pressed={camera.torch}
                aria-label={camera.torch ? t('controls.torchOff') : t('controls.torchOn')}
                title={camera.torch ? t('controls.torchOff') : t('controls.torchOn')}
              >
                <TorchIcon />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
