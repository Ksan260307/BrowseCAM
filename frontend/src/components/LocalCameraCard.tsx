import { useI18n } from '../i18n/I18nProvider';
import type { CameraShare } from '../hooks/useCameraShare';
import { deviceLabel } from '../lib/capture';
import { CameraIcon, PauseIcon, PlayIcon, StopIcon, SwitchIcon, TorchIcon } from './Icons';

interface Props {
  share: CameraShare;
  cameraName: string;
  onNameChange: (name: string) => void;
  autoJoin: boolean;
  onAutoJoinChange: (value: boolean) => void;
}

/** The "this device" panel: join, stop, and the everyday camera controls. */
export function LocalCameraCard({ share, cameraName, onNameChange, autoJoin, onAutoJoinChange }: Props) {
  const { t } = useI18n();
  const { state, devices, audience } = share;

  return (
    <section className="card local" aria-labelledby="local-heading">
      <header className="card__header">
        <h2 id="local-heading" className="card__title">
          <CameraIcon size={18} />
          {t('tabs.mine')}
        </h2>
        <span className={`badge ${state.active && !state.paused ? 'badge--live' : ''}`}>
          {state.active ? (state.paused ? t('camera.paused') : t('camera.live')) : t('camera.offline')}
        </span>
      </header>

      {state.error && (
        <p className="alert alert--error" role="alert">
          {t(state.error as never)}
        </p>
      )}

      <label className="field">
        <span className="field__label">{t('camera.name')}</span>
        <input
          className="field__input"
          type="text"
          value={cameraName}
          maxLength={48}
          placeholder={t('camera.namePlaceholder')}
          onChange={(event) => onNameChange(event.target.value)}
        />
      </label>

      <div className="local__actions">
        {state.active ? (
          <>
            <button type="button" className="button button--danger" onClick={share.stop}>
              <StopIcon size={16} />
              {t('camera.leave')}
            </button>
            <button type="button" className="button" onClick={share.togglePause}>
              {state.paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
              {state.paused ? t('controls.resume') : t('controls.pause')}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => void share.setFacing(state.facing === 'user' ? 'environment' : 'user')}
            >
              <SwitchIcon size={16} />
              {t('controls.switch')}
            </button>
            {state.torchSupported && (
              <button
                type="button"
                className={`button ${state.torch ? 'button--on' : ''}`}
                aria-pressed={state.torch}
                onClick={() => void share.setTorch(!state.torch)}
              >
                <TorchIcon size={16} />
                {state.torch ? t('controls.torchOff') : t('controls.torchOn')}
              </button>
            )}
          </>
        ) : (
          <button type="button" className="button button--primary" onClick={() => void share.start()}>
            <CameraIcon size={16} />
            {t('camera.join')}
          </button>
        )}
      </div>

      {devices.length > 1 && (
        <label className="field">
          <span className="field__label">{t('settings.device')}</span>
          <select
            className="field__input"
            value={state.deviceId ?? ''}
            onChange={(event) => void share.setDevice(event.target.value || null)}
          >
            <option value="">{t('settings.deviceAuto')}</option>
            {devices.map((device, index) => (
              <option key={device.deviceId} value={device.deviceId}>
                {deviceLabel(device, index, t('tabs.mine'))}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="checkbox">
        <input type="checkbox" checked={autoJoin} onChange={(event) => onAutoJoinChange(event.target.checked)} />
        <span>{t('camera.autoJoin')}</span>
      </label>

      <dl className="stats">
        <div>
          <dt>{t('camera.watching', { count: audience })}</dt>
          <dd>{t('camera.framesSent', { count: state.framesSent })}</dd>
        </div>
      </dl>
    </section>
  );
}
