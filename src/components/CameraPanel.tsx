import { useEffect, useMemo, useRef, useState } from 'react';

import { useI18n } from '../i18n/I18nProvider';
import { useQrScanner } from '../hooks/useQrScanner';
import { deviceLabel } from '../lib/capture';
import { splitChunks } from '../lib/chunk';
import type { CameraSessionApi } from '../hooks/useCameraSession';
import type { TranslationKey } from '../i18n/dictionaries';
import { CameraIcon, PauseIcon, PlayIcon, StopIcon, SwitchIcon, TorchIcon } from './Icons';
import { QrCode } from './QrCode';

interface Props {
  session: CameraSessionApi;
  deviceName: string;
  onNameChange: (name: string) => void;
  autoInvite: string | null;
}

/**
 * The camera device's whole screen: local preview, the reply QR, and the
 * everyday controls.
 */
export function CameraPanel({ session, deviceName, onNameChange, autoInvite }: Props) {
  const { t } = useI18n();
  const { state, camera } = session;
  const previewRef = useRef<HTMLVideoElement>(null);
  const [copied, setCopied] = useState(false);
  const [frame, setFrame] = useState(0);
  const consumedRef = useRef(false);

  // The reply is shown as a short cycle of coarse codes rather than one dense
  // one: a laptop webcam reads each of these easily, and only needs to catch
  // each frame once.
  const frames = useMemo(
    () => (session.reply ? splitChunks(session.reply, session.replyId) : []),
    [session.reply, session.replyId],
  );

  useEffect(() => {
    setFrame(0);
    if (frames.length < 2) return;
    const timer = window.setInterval(() => setFrame((current) => (current + 1) % frames.length), 700);
    return () => window.clearInterval(timer);
  }, [frames]);

  const scanner = useQrScanner({
    onResult: (text) => {
      scanner.stop();
      void session.acceptInvite(text);
    },
  });

  // An invite arriving in the URL means the user scanned the monitor's QR with
  // their phone's own camera app: honour it once, without any extra taps.
  const { acceptInvite } = session;
  useEffect(() => {
    if (!autoInvite || consumedRef.current) return;
    consumedRef.current = true;
    void acceptInvite(autoInvite);
  }, [autoInvite, acceptInvite]);

  useEffect(() => {
    const element = previewRef.current;
    if (!element) return;
    const stream = camera.mediaStream;
    if (element.srcObject !== stream) element.srcObject = stream;
  }, [camera, state.active, state.facing, state.resolution]);

  const copyReply = async () => {
    if (!session.reply) return;
    try {
      await navigator.clipboard.writeText(session.reply);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const badge = state.active ? (state.paused ? t('camera.paused') : t('camera.live')) : t('camera.offline');

  return (
    <main className="cameraPanel">
      <section className="card">
        <header className="card__header">
          <h2 className="card__title">
            <CameraIcon size={18} />
            {t('camera.title')}
          </h2>
          <span className={`badge ${state.active && !state.paused ? 'badge--live' : ''}`} data-testid="camera-badge">
            {badge}
          </span>
        </header>

        <div className="cameraPanel__preview">
          <video ref={previewRef} autoPlay playsInline muted aria-label={t('camera.title')} />
          {!state.active && <div className="view__placeholder">{t('camera.offline')}</div>}
        </div>

        {state.error && (
          <p className="alert alert--error" role="alert">
            {t(state.error as TranslationKey)}
          </p>
        )}

        <div className="local__actions">
          {state.active ? (
            <>
              <button type="button" className="button button--danger" onClick={session.stop}>
                <StopIcon size={16} />
                {t('camera.stop')}
              </button>
              <button type="button" className="button" onClick={() => camera.togglePause()}>
                {state.paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
                {state.paused ? t('controls.resume') : t('controls.pause')}
              </button>
              <button type="button" className="button" onClick={() => void camera.flip()}>
                <SwitchIcon size={16} />
                {t('controls.switch')}
              </button>
              {state.torchSupported && (
                <button
                  type="button"
                  className={`button ${state.torch ? 'button--on' : ''}`}
                  aria-pressed={state.torch}
                  onClick={() => void camera.setTorch(!state.torch)}
                >
                  <TorchIcon size={16} />
                  {state.torch ? t('controls.torchOff') : t('controls.torchOn')}
                </button>
              )}
            </>
          ) : (
            <button type="button" className="button button--primary" onClick={() => void session.start()}>
              <CameraIcon size={16} />
              {t('camera.start')}
            </button>
          )}
        </div>

        <label className="field">
          <span className="field__label">{t('camera.name')}</span>
          <input
            className="field__input"
            type="text"
            value={deviceName}
            maxLength={32}
            placeholder={t('camera.namePlaceholder')}
            onChange={(event) => onNameChange(event.target.value)}
          />
        </label>

        {session.devices.length > 1 && (
          <label className="field">
            <span className="field__label">{t('camera.device')}</span>
            <select
              className="field__input"
              value={state.deviceId ?? ''}
              onChange={(event) => void camera.setDevice(event.target.value || null)}
            >
              <option value="">{t('camera.deviceAuto')}</option>
              {session.devices.map((device, index) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {deviceLabel(device, index, t('cameras.unnamed'))}
                </option>
              ))}
            </select>
          </label>
        )}

        <p className="cameraPanel__viewers">
          {session.viewers.length > 0
            ? t('camera.viewers', { count: session.viewers.length })
            : t('camera.noViewers')}
        </p>
      </section>

      {session.reply ? (
        <section className="card" data-testid="reply-card">
          <header className="card__header">
            <h2 className="card__title">{t('pairing.reply.title')}</h2>
          </header>
          <p className="pairing__hint">{t('pairing.reply.hint')}</p>
          <div className="pairing__qr">
            <QrCode value={frames[frame] ?? session.reply} label={t('pairing.reply.title')} size={420} />
            {frames.length > 1 && (
              <p className="pairing__hint" data-testid="reply-progress">
                {t('pairing.reply.cycling', { index: frame + 1, total: frames.length })}
              </p>
            )}
          </div>
          <div className="local__actions">
            <button type="button" className="button" onClick={() => void copyReply()}>
              {copied ? t('pairing.copied') : t('pairing.reply.copy')}
            </button>
            <button type="button" className="button" onClick={session.dismissReply}>
              {t('pairing.reply.done')}
            </button>
          </div>
        </section>
      ) : (
        <section className="card" data-testid="scan-card">
          <header className="card__header">
            <h2 className="card__title">
              {session.disconnected ? t('camera.lost') : t('camera.waitingInvite')}
            </h2>
          </header>
          {session.pairingError && (
            <p className="alert alert--error" role="alert">
              {t(session.pairingError as TranslationKey)}
            </p>
          )}
          <div className="pairing__scanner">
            <video
              ref={scanner.videoRef}
              className={`pairing__video ${scanner.active ? 'is-active' : ''}`}
              playsInline
              muted
            />
            {scanner.active && <span className="pairing__scanline" aria-hidden="true" />}
          </div>
          {scanner.error && (
            <p className="alert alert--error" role="alert">
              {t(scanner.error as TranslationKey)}
            </p>
          )}
          <button
            type="button"
            className="button button--primary"
            onClick={() => {
              if (scanner.active) {
                scanner.stop();
                return;
              }
              // Free the camera first: a phone cannot always hand the same
              // sensor to a second getUserMedia while it is still publishing.
              if (state.active) camera.stop();
              void scanner.start();
            }}
            disabled={session.busy}
          >
            {scanner.active
              ? t('pairing.stopScan')
              : session.disconnected
                ? t('camera.rescan')
                : t('camera.scanInvite')}
          </button>
        </section>
      )}
    </main>
  );
}
