import { useEffect, useRef, useState } from 'react';

import { useI18n } from '../i18n/I18nProvider';
import { useFullscreen } from '../hooks/useFullscreen';
import { snapshotFilename } from '../lib/format';
import type { RemoteAction } from '../lib/control';
import type { CameraEntry } from '../lib/types';
import {
  CloseIcon,
  FullscreenIcon,
  MirrorIcon,
  PauseIcon,
  PlayIcon,
  SnapshotIcon,
  SwitchIcon,
  TorchIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './Icons';

const ZOOM_STEPS = [1, 1.5, 2, 3];

interface Props {
  camera: CameraEntry;
  mirror: boolean;
  onMirrorChange: (mirror: boolean) => void;
  onCommand: (id: string, action: RemoteAction, value?: number | boolean) => void;
  onRemove?: (id: string) => void;
  registerVideo?: (id: string, element: HTMLVideoElement | null) => void;
  compact?: boolean;
}

export function CameraView({
  camera,
  mirror,
  onMirrorChange,
  onCommand,
  onRemove,
  registerVideo,
  compact = false,
}: Props) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const { isFullscreen, toggle, supported } = useFullscreen(containerRef);
  const [zoomIndex, setZoomIndex] = useState(0);
  const zoom = ZOOM_STEPS[zoomIndex];

  // Attaching the MediaStream is a property assignment, not an attribute.
  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    if (element.srcObject !== camera.stream) {
      element.srcObject = camera.stream;
    }
    registerVideo?.(camera.id, element);
    return () => registerVideo?.(camera.id, null);
  }, [camera.stream, camera.id, registerVideo]);

  const displayName = camera.name || `${t('cameras.unnamed')} ${camera.id.slice(0, 4).toUpperCase()}`;
  const live = camera.state === 'live';

  const saveStill = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(video, 0, 0);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = snapshotFilename(displayName);
      link.click();
      URL.revokeObjectURL(url);
    }, 'image/jpeg', 0.92);
  };

  return (
    <div className={`view ${compact ? 'view--compact' : ''}`} ref={containerRef}>
      <div className="view__stage">
        <video
          ref={videoRef}
          className="view__video"
          autoPlay
          playsInline
          muted
          aria-label={displayName}
          style={{ transform: `scale(${zoom}) scaleX(${mirror ? -1 : 1})` }}
        />
        {!live && (
          <div className="view__placeholder" data-testid="view-placeholder">
            <span className="spinner" aria-hidden="true" />
            {t(`state.${camera.state}` as never)}
          </div>
        )}
        {live && (
          <span className={`view__badge ${camera.videoEnabled ? 'view__badge--live' : ''}`}>
            {camera.videoEnabled ? t('camera.live') : t('camera.paused')}
          </span>
        )}
      </div>

      <div className="view__meta">
        <strong className="view__name">{displayName}</strong>
        {camera.width > 0 && (
          <span className="view__stat">
            {camera.width}×{camera.height}
          </span>
        )}
        {camera.frameRate > 0 && (
          <span className="view__stat">{t('settings.fpsUnit', { value: camera.frameRate })}</span>
        )}
      </div>

      {!compact && (
        <div className="view__controls" role="group" aria-label={t('controls.group')}>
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
            disabled={!live}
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

          <span className="view__divider" aria-hidden="true" />

          <button
            type="button"
            className="icon-button"
            onClick={() => onCommand(camera.id, camera.videoEnabled ? 'pause' : 'resume')}
            disabled={!live}
            aria-label={camera.videoEnabled ? t('controls.remotePause') : t('controls.remoteResume')}
            title={camera.videoEnabled ? t('controls.remotePause') : t('controls.remoteResume')}
          >
            {camera.videoEnabled ? <PauseIcon /> : <PlayIcon />}
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => onCommand(camera.id, 'flip')}
            disabled={!live}
            aria-label={t('controls.switch')}
            title={t('controls.switch')}
          >
            <SwitchIcon />
          </button>
          {camera.torchSupported && (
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
          )}
          {onRemove && (
            <button
              type="button"
              className="icon-button icon-button--danger"
              onClick={() => onRemove(camera.id)}
              aria-label={t('cameras.remove')}
              title={t('cameras.remove')}
            >
              <CloseIcon />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
