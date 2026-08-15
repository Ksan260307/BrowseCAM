import { useState, type FormEvent } from 'react';

import { ApiRequestError, login } from '../lib/api';
import { useI18n } from '../i18n/I18nProvider';
import { CameraIcon } from './Icons';

interface Props {
  onSuccess: () => void;
  loginFn?: (passphrase: string) => Promise<{ authenticated: boolean }>;
}

export function LoginGate({ onSuccess, loginFn = login }: Props) {
  const { t } = useI18n();
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!passphrase || busy) return;
    setBusy(true);
    setError(null);
    try {
      await loginFn(passphrase);
      setPassphrase('');
      onSuccess();
    } catch (caught) {
      const code = caught instanceof ApiRequestError ? caught.code : 'generic';
      setError(code === 'rate_limited' ? t('login.rateLimited') : t('login.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="gate">
      <form className="gate__card" onSubmit={submit}>
        <CameraIcon size={36} />
        <h1 className="gate__title">{t('login.title')}</h1>
        <p className="gate__description">{t('login.description')}</p>

        <label className="field">
          <span className="field__label">{t('login.passphrase')}</span>
          <input
            className="field__input"
            type="password"
            autoComplete="current-password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            required
            autoFocus
          />
        </label>

        {error && (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        )}

        <button type="submit" className="button button--primary button--wide" disabled={busy || !passphrase}>
          {t('login.submit')}
        </button>
      </form>
    </main>
  );
}
