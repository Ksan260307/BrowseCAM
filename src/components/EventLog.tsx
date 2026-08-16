import { useI18n } from '../i18n/I18nProvider';
import { formatClock, percent } from '../lib/format';
import type { AnalysisEvent, CameraEntry } from '../lib/types';
import { MotionIcon } from './Icons';

interface Props {
  events: AnalysisEvent[];
  cameras: CameraEntry[];
  enabled: boolean;
}

export function EventLog({ events, cameras, enabled }: Props) {
  const { t } = useI18n();
  const nameFor = (id: string) => cameras.find((camera) => camera.id === id)?.name || id.slice(0, 6);

  return (
    <section className="card events" aria-labelledby="events-heading">
      <header className="card__header">
        <h2 id="events-heading" className="card__title">
          <MotionIcon size={18} />
          {t('analysis.title')}
        </h2>
      </header>
      {!enabled ? (
        <p className="events__empty">{t('analysis.disabled')}</p>
      ) : events.length === 0 ? (
        <p className="events__empty">{t('analysis.empty')}</p>
      ) : (
        <ul className="events__list">
          {events.map((event, index) => (
            <li key={`${event.cameraId}-${event.at}-${index}`} className="events__item">
              <span className="events__time">{formatClock(event.at)}</span>
              <span className="events__camera">{nameFor(event.cameraId)}</span>
              <span className="events__kind">{t('analysis.motion')}</span>
              <span className="events__score">{t('analysis.score', { value: percent(event.score) })}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
