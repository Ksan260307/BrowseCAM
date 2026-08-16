import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AddCameraDialog } from './components/AddCameraDialog';
import { CameraGrid } from './components/CameraGrid';
import { CameraPanel } from './components/CameraPanel';
import { CameraTabs, ALL_TAB } from './components/CameraTabs';
import { CameraView } from './components/CameraView';
import { EventLog } from './components/EventLog';
import { RoleChooser } from './components/RoleChooser';
import { SettingsPanel } from './components/SettingsPanel';
import { TopBar } from './components/TopBar';
import { useCameraSession } from './hooks/useCameraSession';
import { useMonitor } from './hooks/useMonitor';
import { useMotionWatch } from './hooks/useMotionWatch';
import type { usePreferences } from './hooks/usePreferences';
import { useI18n } from './i18n/I18nProvider';
import { isInsecureContext } from './lib/camera';
import { readInviteFromHash } from './lib/pairing';
import { webrtcSupported } from './lib/peer';
import type { Role } from './lib/types';

export const APP_VERSION = '2.0.0';

export interface AppProps {
  preferences: ReturnType<typeof usePreferences>;
  /** Injected in tests; defaults to the real `location.hash`. */
  initialHash?: string;
  initialRole?: Role;
}

export function App({ preferences, initialHash, initialRole }: AppProps) {
  const { t } = useI18n();
  const { prefs, update, reset } = preferences;

  // An invite in the URL means this device was opened by scanning a monitor's
  // QR code, so it is a camera and nothing else needs asking.
  const invite = useMemo(
    () => readInviteFromHash(initialHash ?? (typeof window === 'undefined' ? '' : window.location.hash)),
    [initialHash],
  );

  const [role, setRole] = useState<Role>(() => initialRole ?? (invite ? 'camera' : prefs.seenIntro ? 'monitor' : 'unset'));
  const [activeTab, setActiveTab] = useState<string>(ALL_TAB);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pairingOpen, setPairingOpen] = useState(false);

  const supported = webrtcSupported();

  const monitor = useMonitor({ deviceName: prefs.deviceName, analysis: prefs.analysis });
  const session = useCameraSession({
    deviceName: prefs.deviceName,
    initial: { fps: prefs.fps, quality: prefs.quality, resolution: prefs.resolution, facing: prefs.facing },
  });

  const videos = useRef(new Map<string, HTMLVideoElement>());
  const registerVideo = useCallback((id: string, element: HTMLVideoElement | null) => {
    if (element) videos.current.set(id, element);
    else videos.current.delete(id);
  }, []);

  useMotionWatch({
    pipeline: monitor.pipeline,
    videos,
    onEvents: monitor.pushEvents,
    enabled: role === 'monitor',
  });

  const chooseRole = useCallback(
    (next: 'monitor' | 'camera') => {
      setRole(next);
      if (!prefs.seenIntro) update({ seenIntro: true });
    },
    [prefs.seenIntro, update],
  );

  // Drop back to the overview when the open camera goes away.
  const cameras = monitor.cameras;
  useEffect(() => {
    if (activeTab !== ALL_TAB && !cameras.some((camera) => camera.id === activeTab)) {
      setActiveTab(ALL_TAB);
    }
  }, [activeTab, cameras]);

  const openPairing = useCallback(() => {
    setPairingOpen(true);
    void monitor.beginPairing();
  }, [monitor]);

  const closePairing = useCallback(() => {
    setPairingOpen(false);
    monitor.cancelPairing();
  }, [monitor]);

  const restartPairing = useCallback(() => {
    monitor.cancelPairing();
    void monitor.beginPairing();
  }, [monitor]);

  const submitPairing = useCallback(
    async (scanned: string) => {
      const ok = await monitor.completePairing(scanned);
      if (ok) setPairingOpen(false);
      return ok;
    },
    [monitor],
  );

  if (!supported) {
    return (
      <main className="boot">
        <p className="alert alert--error" role="alert">
          {t('error.noWebrtc')}
        </p>
      </main>
    );
  }

  if (role === 'unset') {
    return <RoleChooser onChoose={chooseRole} />;
  }

  const activeCamera = cameras.find((camera) => camera.id === activeTab) ?? null;

  return (
    <div className="app">
      <TopBar
        role={role}
        cameraCount={cameras.length}
        onSwitchRole={chooseRole}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {isInsecureContext() && (
        <p className="alert alert--error app__alert" role="alert">
          {t('error.insecure')}
        </p>
      )}

      {role === 'monitor' ? (
        <>
          <CameraTabs cameras={cameras} active={activeTab} onSelect={setActiveTab} onAdd={openPairing} />

          <main className="app__body" id="camera-panel" role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
            <div className="app__stage">
              {activeCamera ? (
                <CameraView
                  camera={activeCamera}
                  mirror={prefs.mirror}
                  onMirrorChange={(mirror) => update({ mirror })}
                  onCommand={monitor.sendCommand}
                  onRemove={monitor.removeCamera}
                  registerVideo={registerVideo}
                />
              ) : (
                <CameraGrid
                  cameras={cameras}
                  onSelect={setActiveTab}
                  onCommand={monitor.sendCommand}
                  onAdd={openPairing}
                  registerVideo={registerVideo}
                />
              )}
            </div>

            <aside className="app__side">
              <EventLog events={monitor.events} cameras={cameras} enabled={prefs.analysis !== 'off'} />
            </aside>
          </main>

          <AddCameraDialog
            open={pairingOpen}
            pending={monitor.pending}
            error={monitor.pairingError}
            busy={monitor.busy}
            onSubmit={submitPairing}
            onClose={closePairing}
            onRestart={restartPairing}
          />
        </>
      ) : (
        <CameraPanel
          session={session}
          deviceName={prefs.deviceName}
          onNameChange={(deviceName) => update({ deviceName })}
          autoInvite={invite}
        />
      )}

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        prefs={prefs}
        onChange={update}
        onReset={reset}
        camera={role === 'camera' ? session.camera : null}
        version={APP_VERSION}
      />
    </div>
  );
}
