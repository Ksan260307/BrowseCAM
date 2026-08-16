import { useCallback, type KeyboardEvent } from 'react';

import { useI18n } from '../i18n/I18nProvider';
import type { CameraEntry } from '../lib/types';
import { GridIcon, PlusIcon } from './Icons';

export const ALL_TAB = '__all__';

interface Props {
  cameras: CameraEntry[];
  active: string;
  onSelect: (id: string) => void;
  onAdd: () => void;
}

/** Tab strip with roving focus, per the WAI-ARIA tabs pattern. */
export function CameraTabs({ cameras, active, onSelect, onAdd }: Props) {
  const { t } = useI18n();
  const ids = [ALL_TAB, ...cameras.map((camera) => camera.id)];

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const index = ids.indexOf(active);
      if (index < 0) return;
      let next = index;
      if (event.key === 'ArrowRight') next = (index + 1) % ids.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + ids.length) % ids.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = ids.length - 1;
      else return;
      event.preventDefault();
      onSelect(ids[next]);
    },
    [active, ids, onSelect],
  );

  return (
    <div className="tabs__row">
      <div className="tabs" role="tablist" aria-label={t('tabs.label')} onKeyDown={onKeyDown}>
        <button
          type="button"
          role="tab"
          id={`tab-${ALL_TAB}`}
          aria-selected={active === ALL_TAB}
          aria-controls="camera-panel"
          tabIndex={active === ALL_TAB ? 0 : -1}
          className={`tab ${active === ALL_TAB ? 'tab--active' : ''}`}
          onClick={() => onSelect(ALL_TAB)}
        >
          <GridIcon size={16} />
          {t('tabs.all')}
          <span className="tab__count">{cameras.length}</span>
        </button>

        {cameras.map((camera) => (
          <button
            key={camera.id}
            type="button"
            role="tab"
            id={`tab-${camera.id}`}
            aria-selected={active === camera.id}
            aria-controls="camera-panel"
            tabIndex={active === camera.id ? 0 : -1}
            className={`tab ${active === camera.id ? 'tab--active' : ''}`}
            onClick={() => onSelect(camera.id)}
          >
            <span
              className={`tab__live ${camera.state === 'live' && camera.videoEnabled ? 'is-live' : ''}`}
              aria-hidden="true"
            />
            <span className="tab__name">
              {camera.name || `${t('cameras.unnamed')} ${camera.id.slice(0, 4).toUpperCase()}`}
            </span>
          </button>
        ))}
      </div>

      <button type="button" className="button button--primary tabs__add" onClick={onAdd}>
        <PlusIcon size={16} />
        {t('pairing.add')}
      </button>
    </div>
  );
}
