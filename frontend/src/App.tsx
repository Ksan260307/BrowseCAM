import { useCallback, useEffect, useMemo, useState } from 'react';

import { CameraGrid } from './components/CameraGrid';
import { CameraTabs, ALL_TAB } from './components/CameraTabs';
import { CameraView } from './components/CameraView';
import { EventLog } from './components/EventLog';
import { LocalCameraCard } from './components/LocalCameraCard';
import { LoginGate } from './components/LoginGate';
import { SettingsPanel } from './components/SettingsPanel';
import { TopBar } from './components/TopBar';
import { useCameraShare } from './hooks/useCameraShare';
import { useHubConnection } from './hooks/useHubConnection';
import { usePreferences } from './hooks/usePreferences';
import { useI18n } from './i18n/I18nProvider';
import { fetchConfig } from './lib/api';
import { CLOSE_CAPACITY, CLOSE_UNAUTHORIZED } from './lib/hub-client';
import { snapshotFilename } from './lib/format';
import type { ServerConfig } from './lib/types';

export interface AppProps {
  preferences: ReturnType<typeof usePreferences>;
  configLoader?: () => Promise<ServerConfig>;
}

export function App({ preferences, configLoader = fetchConfig }: AppProps) {
  const { t } = useI18n();
  const { prefs, update, reset } = preferences;

  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [activeTab, setActiveTab] = useState<string>(ALL_TAB);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const loadConfig = useCallback(async () => {
    try {
      const loaded = await configLoader();
      setConfig(loaded);
      setAuthenticated(!loaded.authRequired || Boolean(loaded.authenticated));
      setLoadError(false);
    } catch {
      setLoadError(true);
      setAuthenticated(false);
    }
  }, [configLoader]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const ready = authenticated === true;
  const hub = useHubConnection({ enabled: ready });

  const share = useCameraShare({
    name: prefs.cameraName,
    enabled: ready,
    initial: { fps: prefs.fps, quality: prefs.quality, resolution: prefs.resolution, facing: prefs.facing },
    onSnapshotRequest: (blob) => downloadBlob(blob, snapshotFilename(prefs.cameraName)),
  });

  // "Access the page, become a camera" -- the core promise of the app.
  const { start: startShare } = share;
  const shareActive = share.state.active;
  useEffect(() => {
    if (!ready || !prefs.autoJoin || shareActive) return;
    void startShare();
    // Runs once per readiness change; re-joining is manual after a stop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, prefs.autoJoin]);

  const cameras = hub.cameras;
  const selfId = share.peerId;

  // If the tab's camera disappears, fall back to the overview.
  useEffect(() => {
    if (activeTab !== ALL_TAB && !cameras.some((camera) => camera.id === activeTab)) {
      setActiveTab(ALL_TAB);
    }
  }, [activeTab, cameras]);

  const activeCamera = useMemo(
    () => cameras.find((camera) => camera.id === activeTab) ?? null,
    [cameras, activeTab],
  );

  const fatalMessage = useMemo(() => {
    if (!hub.fatal) return null;
    if (hub.fatal.code === CLOSE_UNAUTHORIZED) return t('error.unauthorized');
    if (hub.fatal.code === CLOSE_CAPACITY) return t('error.capacity');
    return t('error.generic');
  }, [hub.fatal, t]);

  if (authenticated === null) {
    return (
      <main className="boot" aria-busy="true">
        <span className="spinner" aria-hidden="true" />
        {t('status.connecting')}
      </main>
    );
  }

  if (loadError) {
    return (
      <main className="boot">
        <p className="alert alert--error" role="alert">
          {t('error.outsideLan')}
        </p>
        <button type="button" className="button button--primary" onClick={() => void loadConfig()}>
          {t('error.retry')}
        </button>
      </main>
    );
  }

  if (!authenticated) {
    return <LoginGate onSuccess={() => void loadConfig()} />;
  }

  const serverConfig = hub.config ?? config;
  const remoteControl = Boolean(serverConfig?.allowRemoteControl);
  const analysisEnabled = serverConfig?.analysisMode !== 'off';

  return (
    <div className="app">
      <TopBar
        status={hub.status}
        cameraCount={cameras.length}
        viewerCount={hub.viewerCount}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {fatalMessage && (
        <p className="alert alert--error app__alert" role="alert">
          {fatalMessage}
          <button type="button" className="button button--ghost" onClick={hub.reconnect}>
            {t('error.retry')}
          </button>
        </p>
      )}

      <CameraTabs cameras={cameras} active={activeTab} onSelect={setActiveTab} selfId={selfId} />

      <main className="app__body" id="camera-panel" role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
        <div className="app__stage">
          {activeCamera ? (
            <CameraView
              camera={activeCamera}
              frameUrl={hub.frames[activeCamera.id]}
              mirror={prefs.mirror}
              onMirrorChange={(mirror) => update({ mirror })}
              onCommand={hub.sendCommand}
              remoteControl={remoteControl}
            />
          ) : (
            <CameraGrid
              cameras={cameras}
              frames={hub.frames}
              onSelect={setActiveTab}
              onCommand={hub.sendCommand}
              remoteControl={remoteControl}
            />
          )}
        </div>

        <aside className="app__side">
          <LocalCameraCard
            share={share}
            cameraName={prefs.cameraName}
            onNameChange={(cameraName) => update({ cameraName })}
            autoJoin={prefs.autoJoin}
            onAutoJoinChange={(autoJoin) => update({ autoJoin })}
          />
          <EventLog events={hub.events} cameras={cameras} enabled={analysisEnabled} />
        </aside>
      </main>

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        prefs={prefs}
        onChange={update}
        onReset={reset}
        share={share}
        serverMaxFps={serverConfig?.maxFps ?? 15}
        version={serverConfig?.version ?? '—'}
      />
    </div>
  );
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
