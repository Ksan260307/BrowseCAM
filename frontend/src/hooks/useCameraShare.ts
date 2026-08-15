/** Camera-side connection: publishes this device's video to the hub. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Facing } from '../lib/capture';
import { HubClient, type HubClientOptions } from '../lib/hub-client';
import { CameraPublisher, type PublisherDeps, type PublisherState } from '../lib/publisher';
import type { CommandMessage, ConnectionStatus, ServerMessage } from '../lib/types';

export interface CameraShare {
  status: ConnectionStatus;
  state: PublisherState;
  devices: MediaDeviceInfo[];
  audience: number;
  /** This device's id in the roster, so the UI can label its own tile. */
  peerId: string | null;
  start: () => Promise<boolean>;
  stop: () => void;
  togglePause: () => void;
  setFps: (fps: number) => void;
  setQuality: (quality: number) => void;
  setResolution: (resolution: string) => Promise<boolean>;
  setFacing: (facing: Facing) => Promise<boolean>;
  setDevice: (deviceId: string | null) => Promise<boolean>;
  setTorch: (on: boolean) => Promise<boolean>;
  snapshot: () => Promise<Blob | null>;
  publisher: CameraPublisher;
}

export interface UseCameraShareOptions {
  name: string;
  enabled: boolean;
  initial?: Partial<PublisherState>;
  publisherDeps?: PublisherDeps;
  clientOptions?: Partial<HubClientOptions>;
  clientFactory?: (options: HubClientOptions) => HubClient;
  publisherFactory?: (deps: PublisherDeps) => CameraPublisher;
  onSnapshotRequest?: (blob: Blob) => void;
}

export function useCameraShare(options: UseCameraShareOptions): CameraShare {
  const {
    name,
    enabled,
    initial,
    publisherDeps = {},
    clientOptions = {},
    clientFactory = (opts) => new HubClient(opts),
    publisherFactory = (deps) => new CameraPublisher(deps),
    onSnapshotRequest,
  } = options;

  const publisherRef = useRef<CameraPublisher | null>(null);
  if (publisherRef.current === null) {
    const created = publisherFactory(publisherDeps);
    if (initial) created.state = { ...created.state, ...initial };
    publisherRef.current = created;
  }
  const publisher = publisherRef.current;

  const [state, setState] = useState<PublisherState>(publisher.state);
  const [status, setStatus] = useState<ConnectionStatus>('idle');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [audience, setAudience] = useState(0);
  const [peerId, setPeerId] = useState<string | null>(null);
  const clientRef = useRef<HubClient | null>(null);

  useEffect(() => publisher.subscribe(setState), [publisher]);

  // -- socket ------------------------------------------------------------ //
  useEffect(() => {
    if (!enabled) {
      setStatus('idle');
      return;
    }
    const client = clientFactory({ ...clientOptions, role: 'camera', name });
    clientRef.current = client;

    const offStatus = client.on('status', setStatus);
    const offMessage = client.on('message', (message: ServerMessage) => {
      if (message.type === 'welcome') {
        setPeerId(message.peerId);
        return;
      }
      if (message.type === 'audience') {
        setAudience(message.viewers);
        return;
      }
      if (message.type === 'command') {
        void handleRemoteCommand(publisher, message, onSnapshotRequest);
      }
    });

    publisher.onFrame = (buffer) => {
      client.sendFrame(buffer);
    };
    client.connect();

    return () => {
      offStatus();
      offMessage();
      publisher.onFrame = null;
      client.close();
      clientRef.current = null;
      setPeerId(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, name, publisher]);

  // Keep the hub's roster in step with the local capture settings.
  useEffect(() => {
    const client = clientRef.current;
    if (!client || status !== 'open') return;
    client.send({
      type: 'status',
      name,
      width: state.width,
      height: state.height,
      fps: state.fps,
      quality: state.quality,
      facing: state.facing,
      videoEnabled: state.active && !state.paused,
      torch: state.torch,
    });
  }, [status, name, state.width, state.height, state.fps, state.quality, state.facing, state.active, state.paused, state.torch]);

  const refreshDevices = useCallback(async () => {
    setDevices(await publisher.listCameras());
  }, [publisher]);

  const start = useCallback(async () => {
    const ok = await publisher.start();
    // Labels are only exposed after permission is granted.
    await refreshDevices();
    return ok;
  }, [publisher, refreshDevices]);

  const stop = useCallback(() => publisher.stop(), [publisher]);

  useEffect(() => () => publisher.stop(), [publisher]);

  return useMemo<CameraShare>(
    () => ({
      status,
      state,
      devices,
      audience,
      peerId,
      start,
      stop,
      togglePause: () => publisher.togglePause(),
      setFps: (fps) => publisher.setFps(fps),
      setQuality: (quality) => publisher.setQuality(quality),
      setResolution: (resolution) => publisher.setResolution(resolution),
      setFacing: (facing) => publisher.setFacing(facing),
      setDevice: (deviceId) => publisher.setDevice(deviceId),
      setTorch: (on) => publisher.setTorch(on),
      snapshot: () => publisher.snapshot(),
      publisher,
    }),
    [status, state, devices, audience, peerId, start, stop, publisher],
  );
}

/** Apply a viewer-issued command to the local camera. */
export async function handleRemoteCommand(
  publisher: CameraPublisher,
  message: CommandMessage,
  onSnapshot?: (blob: Blob) => void,
): Promise<void> {
  switch (message.action) {
    case 'pause':
      publisher.pause();
      break;
    case 'resume':
      publisher.resume();
      break;
    case 'torch':
      await publisher.setTorch(Boolean(message.value));
      break;
    case 'flip':
      await publisher.setFacing(publisher.state.facing === 'user' ? 'environment' : 'user');
      break;
    case 'fps':
      publisher.setFps(Number(message.value));
      break;
    case 'quality':
      publisher.setQuality(Number(message.value));
      break;
    case 'snapshot': {
      const blob = await publisher.snapshot();
      if (blob && onSnapshot) onSnapshot(blob);
      break;
    }
    default:
      break;
  }
}
