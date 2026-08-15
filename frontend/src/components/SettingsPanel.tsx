import { useI18n } from '../i18n/I18nProvider';
import { useTheme } from '../theme/ThemeProvider';
import { LANGS } from '../i18n/dictionaries';
import { THEMES, THEME_MODES } from '../theme/palettes';
import { MAX_FPS, MAX_QUALITY, MIN_FPS, MIN_QUALITY, RESOLUTIONS } from '../lib/capture';
import type { CameraShare } from '../hooks/useCameraShare';
import type { Preferences } from '../lib/storage';
import { CloseIcon } from './Icons';

interface Props {
  open: boolean;
  onClose: () => void;
  prefs: Preferences;
  onChange: (patch: Partial<Preferences>) => void;
  onReset: () => void;
  share: CameraShare;
  serverMaxFps: number;
  version: string;
}

export function SettingsPanel({ open, onClose, prefs, onChange, onReset, share, serverMaxFps, version }: Props) {
  const { t, lang, setLang } = useI18n();
  const { theme, mode, setTheme, setMode } = useTheme();
  if (!open) return null;

  const modeLabel = { light: t('nav.mode.light'), dark: t('nav.mode.dark'), system: t('nav.mode.system') };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-labelledby="settings-heading">
      <div className="drawer__scrim" onClick={onClose} data-testid="settings-scrim" />
      <div className="drawer__panel">
        <header className="drawer__header">
          <h2 id="settings-heading">{t('settings.title')}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('nav.closeSettings')}>
            <CloseIcon />
          </button>
        </header>

        <section className="drawer__section">
          <h3>{t('settings.displaySection')}</h3>

          <div className="field">
            <span className="field__label">{t('nav.language')}</span>
            <div className="segmented" role="group" aria-label={t('nav.language')}>
              {LANGS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`segmented__item ${lang === entry.id ? 'is-active' : ''}`}
                  aria-pressed={lang === entry.id}
                  onClick={() => setLang(entry.id)}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <span className="field__label">{t('nav.theme')}</span>
            <div className="swatches" role="group" aria-label={t('nav.theme')}>
              {THEMES.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`swatch ${theme === entry.id ? 'is-active' : ''}`}
                  style={{ backgroundColor: entry.swatch }}
                  aria-pressed={theme === entry.id}
                  aria-label={entry.label[lang]}
                  title={entry.label[lang]}
                  onClick={() => setTheme(entry.id)}
                />
              ))}
            </div>
          </div>

          <div className="field">
            <div className="segmented" role="group" aria-label={t('nav.theme')}>
              {THEME_MODES.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  className={`segmented__item ${mode === entry ? 'is-active' : ''}`}
                  aria-pressed={mode === entry}
                  onClick={() => setMode(entry)}
                >
                  {modeLabel[entry]}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="drawer__section">
          <h3>{t('settings.videoSection')}</h3>

          <label className="field">
            <span className="field__label">{t('settings.resolution')}</span>
            <select
              className="field__input"
              value={prefs.resolution}
              onChange={(event) => {
                onChange({ resolution: event.target.value });
                void share.setResolution(event.target.value);
              }}
            >
              {RESOLUTIONS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label} ({preset.width}×{preset.height})
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span className="field__label">
              {t('settings.fps')} — {t('settings.fpsUnit', { value: prefs.fps })}
            </span>
            <input
              className="field__range"
              type="range"
              min={MIN_FPS}
              max={Math.min(MAX_FPS, serverMaxFps)}
              step={1}
              value={prefs.fps}
              onChange={(event) => {
                const fps = Number(event.target.value);
                onChange({ fps });
                share.setFps(fps);
              }}
            />
            <small className="field__hint">{t('settings.serverLimit', { value: serverMaxFps })}</small>
          </label>

          <label className="field">
            <span className="field__label">
              {t('settings.quality')} — {t('settings.qualityUnit', { value: prefs.quality })}
            </span>
            <input
              className="field__range"
              type="range"
              min={MIN_QUALITY}
              max={MAX_QUALITY}
              step={5}
              value={prefs.quality}
              onChange={(event) => {
                const quality = Number(event.target.value);
                onChange({ quality });
                share.setQuality(quality);
              }}
            />
          </label>
        </section>

        <footer className="drawer__footer">
          <button type="button" className="button" onClick={onReset}>
            {t('settings.reset')}
          </button>
          <small className="drawer__version">
            {t('footer.version', { value: version })} · {t('footer.lanOnly')}
          </small>
        </footer>
      </div>
    </div>
  );
}
