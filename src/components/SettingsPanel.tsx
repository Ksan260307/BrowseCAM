import { useI18n } from '../i18n/I18nProvider';
import { useTheme } from '../theme/ThemeProvider';
import { LANGS } from '../i18n/dictionaries';
import { THEMES, THEME_MODES } from '../theme/palettes';
import { MAX_FPS, MAX_QUALITY, MIN_FPS, MIN_QUALITY, RESOLUTIONS } from '../lib/capture';
import { ANALYSIS_MODES, type AnalysisMode } from '../lib/analysis';
import type { LocalCamera } from '../lib/camera';
import type { Preferences } from '../lib/storage';
import { CloseIcon } from './Icons';

interface Props {
  open: boolean;
  onClose: () => void;
  prefs: Preferences;
  onChange: (patch: Partial<Preferences>) => void;
  onReset: () => void;
  /** Present only in camera mode: live settings apply straight to the track. */
  camera?: LocalCamera | null;
  version: string;
}

export function SettingsPanel({ open, onClose, prefs, onChange, onReset, camera, version }: Props) {
  const { t, lang, setLang } = useI18n();
  const { theme, mode, setTheme, setMode } = useTheme();
  if (!open) return null;

  const modeLabel = { light: t('nav.mode.light'), dark: t('nav.mode.dark'), system: t('nav.mode.system') };
  const analysisLabel: Record<AnalysisMode, string> = {
    off: t('settings.analysis.off'),
    motion: t('settings.analysis.motion'),
  };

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

          <label className="field">
            <span className="field__label">{t('settings.deviceName')}</span>
            <input
              className="field__input"
              type="text"
              maxLength={32}
              value={prefs.deviceName}
              onChange={(event) => onChange({ deviceName: event.target.value })}
            />
          </label>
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
                void camera?.setResolution(event.target.value);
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
              max={MAX_FPS}
              step={1}
              value={prefs.fps}
              onChange={(event) => {
                const fps = Number(event.target.value);
                onChange({ fps });
                void camera?.setFps(fps);
              }}
            />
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
                camera?.setQuality(quality);
              }}
            />
          </label>
        </section>

        <section className="drawer__section">
          <h3>{t('settings.detectionSection')}</h3>
          <div className="field">
            <span className="field__label">{t('settings.analysis')}</span>
            <div className="segmented" role="group" aria-label={t('settings.analysis')}>
              {ANALYSIS_MODES.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  className={`segmented__item ${prefs.analysis === entry ? 'is-active' : ''}`}
                  aria-pressed={prefs.analysis === entry}
                  onClick={() => onChange({ analysis: entry })}
                >
                  {analysisLabel[entry]}
                </button>
              ))}
            </div>
            <small className="field__hint">{t('settings.analysisHint')}</small>
          </div>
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
