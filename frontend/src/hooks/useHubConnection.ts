/** Viewer-side connection: roster, live frames and detection events. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { FrameStore } from '../lib/frame-store';
import { HubClient, type HubClientOptions } from '../lib/hub-client';
import type {
  AnalysisEvent,
  CameraInfo,
  ConnectionStatus,
  RemoteAction,
  ServerConfig,
  ServerMessage,
} from '../lib/types';

export const MAX_EVENTS = 50;

export interface HubConnection {
  status: ConnectionStatus;
  cameras: CameraInfo[];
  viewerCount: number;
  events: AnalysisEvent[];
  frames: Record<string, string>;
  config: ServerConfig | null;
  fatal: { code: number; reason: string } | null;
  sendCommand: (target: string, action: RemoteAction, value?: string | number | boolean) => boolean;
  subscribe: (cameraIds: string[]) => boolean;
  reconnect: () => void;
}

export interface UseHubOptions extends Partial<HubClientOptions> {
  enabled?: boolean;
  clientFactory?: (options: HubClientOptions) => HubClient;
  storeFactory?: () => FrameStore;
}

export function useHubConnection(options: UseHubOptions = {}): HubConnection {
  const {
    enabled = true,
    clientFactory = (opts) => new HubClient(opts),
    storeFactory = () => new FrameStore(),
    ...clientOptions
  } = options;

  const [status, setStatus] = useState<ConnectionStatus>('idle');
  const [cameras, setCameras] = useState<CameraInfo[]>([]);
  const [viewerCount, setViewerCount] = useState(0);
  const [events, setEvents] = useState<AnalysisEvent[]>([]);
  const [frames, setFrames] = useState<Record<string, string>>({});
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [fatal, setFatal] = useState<{ code: number; reason: string } | null>(null);
  const [generation, setGeneration] = useState(0);

  const clientRef = useRef<HubClient | null>(null);
  const storeRef = useRef<FrameStore | null>(null);

  useEffect(() => {
    if (!enabled) return;

    const store = storeFactory();
    const client = clientFactory({ ...clientOptions, role: 'viewer' });
    storeRef.current = store;
    clientRef.current = client;

    const offStatus = client.on('status', setStatus);
    const offFatal = client.on('fatal', setFatal);
    const offMessage = client.on('message', (message: ServerMessage) => {
      switch (message.type) {
        case 'welcome':
          setConfig(message.config);
          setFatal(null);
          break;
        case 'roster': {
          setCameras(message.cameras);
          setViewerCount(message.viewerCount);
          const removed = store.prune(message.cameras.map((camera) => camera.id));
          if (removed.length > 0) setFrames(store.snapshot());
          break;
        }
        case 'analysis':
          setEvents((previous) => [...message.events, ...previous].slice(0, MAX_EVENTS));
          break;
        default:
          break;
      }
    });
    const offFrame = client.on('frame', ({ peerId, payload }) => {
      store.set(peerId, payload);
      setFrames(store.snapshot());
    });

    client.connect();

    return () => {
      offStatus();
      offFatal();
      offMessage();
      offFrame();
      client.close();
      store.clear();
      clientRef.current = null;
      storeRef.current = null;
      setFrames({});
    };
    // `generation` forces a full teardown/rebuild when reconnect() is called.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, generation]);

  const sendCommand = useCallback(
    (target: string, action: RemoteAction, value?: string | number | boolean) =>
      clientRef.current?.send({ type: 'command', target, action, value: value ?? null }) ?? false,
    [],
  );

  const subscribe = useCallback(
    (cameraIds: string[]) => clientRef.current?.send({ type: 'subscribe', cameraIds }) ?? false,
    [],
  );

  const reconnect = useCallback(() => {
    setFatal(null);
    setGeneration((value) => value + 1);
  }, []);

  return useMemo(
    () => ({
      status,
      cameras,
      viewerCount,
      events,
      frames,
      config,
      fatal,
      sendCommand,
      subscribe,
      reconnect,
    }),
    [status, cameras, viewerCount, events, frames, config, fatal, sendCommand, subscribe, reconnect],
  );
}
