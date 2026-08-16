/**
 * Camera side: accept an invite, publish the local stream, obey commands.
 *
 * One device can answer several monitors, so the invite → reply cycle can run
 * more than once and each accepted monitor gets its own link.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { LocalCamera, type CameraDeps, type CameraState } from '../lib/camera';
import { qualityToBitrate } from '../lib/capture';
import { PairingError, decodePairing, encodePairing, newSessionId } from '../lib/pairing';
import { PeerLink, type PeerLinkOptions } from '../lib/peer';
import { pairingErrorKey } from './useMonitor';
import type { ControlMessage } from '../lib/control';
import type { ViewerEntry } from '../lib/types';

export interface CameraSessionApi {
  camera: LocalCamera;
  state: CameraState;
  devices: MediaDeviceInfo[];
  viewers: ViewerEntry[];
  reply: string | null;
  /** Identifies this reply so a scanner can tell its pieces apart. */
  replyId: string;
  /** True once every monitor has gone, so the UI can offer to re-pair. */
  disconnected: boolean;
  pairingError: string | null;
  busy: boolean;
  /** Turn a scanned invite into a reply blob for the monitor to read back. */
  acceptInvite: (scanned: string) => Promise<string | null>;
  dismissReply: () => void;
  start: () => Promise<boolean>;
  stop: () => void;
  refreshDevices: () => Promise<void>;
}

export interface UseCameraSessionOptions {
  deviceName: string;
  initial?: Partial<CameraState>;
  cameraDeps?: CameraDeps;
  createCamera?: (deps: CameraDeps) => LocalCamera;
  createLink?: (options: PeerLinkOptions) => PeerLink;
  onSnapshotRequest?: () => void;
}

export function useCameraSession(options: UseCameraSessionOptions): CameraSessionApi {
  const {
    deviceName,
    initial,
    cameraDeps = {},
    createCamera = (deps) => new LocalCamera(deps),
    createLink = (opts) => new PeerLink(opts),
    onSnapshotRequest,
  } = options;

  const cameraRef = useRef<LocalCamera | null>(null);
  if (cameraRef.current === null) {
    const created = createCamera(cameraDeps);
    if (initial) created.state = { ...created.state, ...initial };
    cameraRef.current = created;
  }
  const camera = cameraRef.current;

  const [state, setState] = useState<CameraState>(camera.state);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [viewers, setViewers] = useState<ViewerEntry[]>([]);
  const [reply, setReply] = useState<string | null>(null);
  const [replyId, setReplyId] = useState('');
  const [disconnected, setDisconnected] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const links = useRef(new Map<string, PeerLink>());
  const nameRef = useRef(deviceName);
  nameRef.current = deviceName;
  const snapshotRef = useRef(onSnapshotRequest);
  snapshotRef.current = onSnapshotRequest;

  useEffect(() => camera.subscribe(setState), [camera]);

  // A camera switch swaps the track under every established link.
  useEffect(() => {
    camera.onTrackReplaced = (track) => {
      for (const link of links.current.values()) void link.replaceVideoTrack(track);
    };
    return () => {
      camera.onTrackReplaced = null;
    };
  }, [camera]);

  const handleCommand = useCallback(
    async (message: ControlMessage) => {
      if (message.type !== 'command') return;
      switch (message.action) {
        case 'pause':
          camera.pause();
          break;
        case 'resume':
          camera.resume();
          break;
        case 'flip':
          await camera.flip();
          break;
        case 'torch':
          await camera.setTorch(Boolean(message.value));
          break;
        case 'fps':
          await camera.setFps(Number(message.value));
          break;
        case 'quality':
          camera.setQuality(Number(message.value));
          break;
        case 'snapshot':
          snapshotRef.current?.();
          break;
        default:
          break;
      }
    },
    [camera],
  );

  const broadcastState = useCallback(() => {
    const current = camera.state;
    for (const link of links.current.values()) {
      link.send({
        type: 'state',
        name: nameRef.current,
        width: current.width,
        height: current.height,
        frameRate: current.frameRate,
        videoEnabled: current.active && !current.paused,
        torch: current.torch,
        torchSupported: current.torchSupported,
        facing: current.facing,
      });
    }
  }, [camera]);

  // Keep every monitor's roster in step with the local capture settings.
  useEffect(() => {
    broadcastState();
  }, [
    broadcastState,
    state.width,
    state.height,
    state.frameRate,
    state.active,
    state.paused,
    state.torch,
    state.facing,
    deviceName,
  ]);

  const refreshDevices = useCallback(async () => {
    setDevices(await camera.listCameras());
  }, [camera]);

  const start = useCallback(async () => {
    const ok = await camera.start();
    // Device labels only appear once permission has been granted.
    await refreshDevices();
    return ok;
  }, [camera, refreshDevices]);

  const stop = useCallback(() => {
    camera.stop();
    for (const link of links.current.values()) link.close();
    links.current.clear();
    setViewers([]);
    setDisconnected(false);
  }, [camera]);

  const acceptInvite = useCallback(
    async (scanned: string): Promise<string | null> => {
      setBusy(true);
      setPairingError(null);
      try {
        const envelope = await decodePairing(scanned, 'invite');

        // The stream must exist before the answer is created, or the reply
        // would describe a connection with nothing flowing through it.
        if (!camera.state.active) {
          const ok = await camera.start();
          if (!ok) {
            setPairingError(camera.state.error ?? 'camera.error.unknown');
            return null;
          }
        }
        const stream = camera.mediaStream;
        if (!stream) {
          setPairingError('camera.error.unknown');
          return null;
        }

        const link = createLink({ id: envelope.s || `m${links.current.size}`, role: 'camera', name: nameRef.current });
        link.addStream(stream);
        link.on('message', (message) => void handleCommand(message));
        link.on('state', (linkState) => {
          // A monitor that reloads takes its link down with it. Drop the dead
          // link and put this device back into a state where one scan of the
          // monitor's new code resumes the session.
          if (linkState === 'closed' || linkState === 'failed') {
            links.current.delete(link.id);
            link.close();
            setViewers((current) => {
              const remaining = current.filter((viewer) => viewer.id !== link.id);
              if (remaining.length === 0) {
                setReply(null);
                setReplyId('');
                setDisconnected(true);
              }
              return remaining;
            });
            return;
          }
          setViewers((current) =>
            current.map((viewer) => (viewer.id === link.id ? { ...viewer, state: linkState } : viewer)),
          );
        });

        // The connection uses the filtered offer; the delta must be built
        // against the unfiltered text the monitor actually sent, or the two
        // sides diff against different bases.
        const offer = envelope.d ?? '';
        const offerAsSent = envelope.wire ?? offer;
        const sdp = await link.createReply(offer);
        await link.setMaxBitrate(qualityToBitrate(camera.state.quality, camera.state.resolution));

        links.current.set(link.id, link);
        setViewers((current) => [
          ...current.filter((viewer) => viewer.id !== link.id),
          { id: link.id, state: link.state, pairedAt: Date.now() },
        ]);

        // Diffed against the offer: the monitor holds the same offer, so the
        // reply code shrinks to a fraction of its size and its QR becomes
        // coarse enough for a laptop webcam to read at arm's length.
        const blob = await encodePairing(
          { v: 1, k: 'reply', s: envelope.s, n: nameRef.current, d: sdp },
          { base: offerAsSent },
        );
        setReply(blob);
        setReplyId(newSessionId());
        setDisconnected(false);
        // Announce the current settings as soon as the channel opens.
        window.setTimeout(broadcastState, 500);
        return blob;
      } catch (error) {
        setPairingError(error instanceof PairingError ? pairingErrorKey(error) : 'pairing.error.generic');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [broadcastState, camera, createLink, handleCommand],
  );

  const dismissReply = useCallback(() => {
    setReply(null);
    setReplyId('');
  }, []);

  useEffect(() => {
    const open = links.current;
    return () => {
      for (const link of open.values()) link.close();
      open.clear();
      camera.stop();
    };
  }, [camera]);

  return useMemo(
    () => ({
      camera,
      state,
      devices,
      viewers,
      reply,
      replyId,
      disconnected,
      pairingError,
      busy,
      acceptInvite,
      dismissReply,
      start,
      stop,
      refreshDevices,
    }),
    [
      camera,
      state,
      devices,
      viewers,
      reply,
      replyId,
      disconnected,
      pairingError,
      busy,
      acceptInvite,
      dismissReply,
      start,
      stop,
      refreshDevices,
    ],
  );
}
