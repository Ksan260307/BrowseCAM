import { useEffect, useState, type FormEvent } from 'react';

import { useI18n } from '../i18n/I18nProvider';
import { useQrScanner } from '../hooks/useQrScanner';
import { payloadWeight } from '../lib/codec';
import { buildInviteUrl } from '../lib/pairing';
import type { PendingPairing } from '../hooks/useMonitor';
import type { TranslationKey } from '../i18n/dictionaries';
import { CloseIcon } from './Icons';
import { QrCode } from './QrCode';

interface Props {
  open: boolean;
  pending: PendingPairing | null;
  error: string | null;
  busy: boolean;
  onSubmit: (scanned: string) => Promise<boolean> | boolean;
  onClose: () => void;
  baseUrl?: string;
}

/** The monitor's two-step pairing flow: show a QR, then read one back. */
export function AddCameraDialog({ open, pending, error, busy, onSubmit, onClose, baseUrl }: Props) {
  const { t } = useI18n();
  const [manual, setManual] = useState('');
  const [copied, setCopied] = useState(false);

  const scanner = useQrScanner({
    onResult: (text) => {
      scanner.stop();
      void onSubmit(text);
    },
  });

  // Release the scanning camera whenever the dialog goes away.
  const { stop } = scanner;
  useEffect(() => {
    if (!open) stop();
  }, [open, stop]);

  if (!open) return null;

  const inviteUrl = pending ? buildInviteUrl(baseUrl ?? window.location.href, pending.blob) : '';
  const dense = pending ? payloadWeight(pending.blob) === 'heavy' : false;

  const submitManual = async (event: FormEvent) => {
    event.preventDefault();
    if (!manual.trim()) return;
    const ok = await onSubmit(manual.trim());
    if (ok) setManual('');
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-labelledby="pairing-heading">
      <div className="drawer__scrim" onClick={onClose} data-testid="pairing-scrim" />
      <div className="drawer__panel drawer__panel--wide">
        <header className="drawer__header">
          <h2 id="pairing-heading">{t('pairing.title')}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('nav.close')}>
            <CloseIcon />
          </button>
        </header>

        {error && (
          <p className="alert alert--error" role="alert">
            {t(error as TranslationKey)}
          </p>
        )}

        <section className="pairing__step">
          <h3 className="pairing__stepTitle">{t('pairing.step1')}</h3>
          <p className="pairing__hint">{t('pairing.step1hint')}</p>
          {pending ? (
            <div className="pairing__qr">
              <QrCode value={inviteUrl} label={t('pairing.step1')} />
              {dense && <p className="pairing__hint pairing__hint--warn">{t('pairing.heavy')}</p>}
              <button type="button" className="button" onClick={() => void copyLink()}>
                {copied ? t('pairing.copied') : t('pairing.copyLink')}
              </button>
            </div>
          ) : (
            <p className="pairing__hint" data-testid="pairing-preparing">
              <span className="spinner" aria-hidden="true" /> {t('state.preparing')}
            </p>
          )}
        </section>

        <section className="pairing__step">
          <h3 className="pairing__stepTitle">{t('pairing.step2')}</h3>
          <p className="pairing__hint">{t('pairing.step2hint')}</p>

          <div className="pairing__scanner">
            <video
              ref={scanner.videoRef}
              className={`pairing__video ${scanner.active ? 'is-active' : ''}`}
              playsInline
              muted
              data-testid="pairing-video"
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
            onClick={() => (scanner.active ? scanner.stop() : void scanner.start())}
            disabled={busy || !pending}
          >
            {scanner.active ? t('pairing.stopScan') : t('pairing.startScan')}
          </button>
        </section>

        <details className="pairing__manual">
          <summary>{t('pairing.manual')}</summary>
          <form onSubmit={(event) => void submitManual(event)}>
            <label className="field">
              <span className="field__label">{t('pairing.manualPlaceholder')}</span>
              <textarea
                className="field__input field__input--area"
                value={manual}
                onChange={(event) => setManual(event.target.value)}
                rows={3}
                spellCheck={false}
              />
            </label>
            <button type="submit" className="button" disabled={busy || !manual.trim()}>
              {t('pairing.manualSubmit')}
            </button>
          </form>
        </details>

        <footer className="drawer__footer">
          <button type="button" className="button" onClick={onClose}>
            {t('pairing.cancel')}
          </button>
        </footer>
      </div>
    </div>
  );
}
