/**
 * Monitor side: holds one `PeerLink` per paired camera.
 *
 * Pairing is a two-step dance because there is no signalling server:
 * `beginPairing()` produces the invite blob for the QR code, and
 * `completePairing()` consumes the reply the camera showed back.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AnalysisPipeline, buildAnalyzer, type AnalysisMode } from '../lib/analysis';
import { PairingError, decodePairing, encodePairing, newSessionId } from '../lib/pairing';
import { minifySdp } from '../lib/sdp';
import { PeerLink, type PeerLinkOptions } from '../lib/peer';
import type { RemoteAction } from '../lib/control';
import type { AnalysisEvent, CameraEntry, LinkState } from '../lib/types';

export const MAX_EVENTS = 50;
export const MAX_CAMERAS = 8;

export interface PendingPairing {
  id: string;
  blob: string;
  createdAt: number;
}

export interface MonitorApi {
  cameras: CameraEntry[];
  events: AnalysisEvent[];
  pending: PendingPairing | null;
  pairingError: string | null;
  busy: boolean;
  beginPairing: () => Promise<PendingPairing | null>;
  completePairing: (scanned: string) => Promise<boolean>;
  cancelPairing: () => void;
  removeCamera: (id: string) => void;
  sendCommand: (id: string, action: RemoteAction, value?: number | boolean) => boolean;
  pushEvents: (events: AnalysisEvent[]) => void;
  pipeline: AnalysisPipeline;
}

export interface UseMonitorOptions {
  deviceName: string;
  analysis: AnalysisMode;
  createLink?: (options: PeerLinkOptions) => PeerLink;
  maxCameras?: number;
}

export function useMonitor(options: UseMonitorOptions): MonitorApi {
  const { deviceName, analysis, createLink = (opts) => new PeerLink(opts), maxCameras = MAX_CAMERAS } = options;

  const [cameras, setCameras] = useState<CameraEntry[]>([]);
  const [events, setEvents] = useState<AnalysisEvent[]>([]);
  const [pending, setPending] = useState<PendingPairing | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const links = useRef(new Map<string, PeerLink>());
  const pendingLink = useRef<PeerLink | null>(null);
  /**
   * The offer exactly as it was transmitted, used to expand the camera's
   * diffed reply. It must be the sent form, not the raw local description.
   */
  const pendingOffer = useRef<string>('');
  /** The raw local description, used to recognise our own subnet. */
  const pendingLocal = useRef<string>('');
  const busyRef = useRef(false);
  const nameRef = useRef(deviceName);
  nameRef.current = deviceName;

  const pipeline = useMemo(() => new AnalysisPipeline(buildAnalyzer(analysis)), [analysis]);

  const patchCamera = useCallback((id: string, patch: Partial<CameraEntry>) => {
    setCameras((current) => current.map((camera) => (camera.id === id ? { ...camera, ...patch } : camera)));
  }, []);

  const attach = useCallback(
    (link: PeerLink) => {
      link.on('state', (state: LinkState) => patchCamera(link.id, { state }));
      link.on('stream', (stream) => patchCamera(link.id, { stream }));
      link.on('message', (message) => {
        if (message.type === 'state') {
          patchCamera(link.id, {
            name: message.name || link.name,
            width: message.width,
            height: message.height,
            frameRate: message.frameRate,
            videoEnabled: message.videoEnabled,
            torch: message.torch,
            torchSupported: message.torchSupported,
            facing: message.facing,
          });
        } else if (message.type === 'hello' && message.name) {
          patchCamera(link.id, { name: message.name });
        }
      });
    },
    [patchCamera],
  );

  const beginPairing = useCallback(async (): Promise<PendingPairing | null> => {
    if (links.current.size >= maxCameras) {
      setPairingError('pairing.error.full');
      return null;
    }
    // Double-tapping "add a camera" must not leave an orphaned connection.
    if (busyRef.current) return null;
    busyRef.current = true;
    setBusy(true);
    setPairingError(null);
    pendingLink.current?.close();

    const id = newSessionId();
    try {
      const link = createLink({ id, role: 'monitor', name: nameRef.current });
      link.addReceiveOnlyVideo();
      const sdp = await link.createInvite();
      const blob = await encodePairing({ v: 1, k: 'invite', s: id, n: nameRef.current, d: sdp });
      pendingLink.current = link;
      pendingOffer.current = minifySdp(sdp);
      pendingLocal.current = sdp;
      const next: PendingPairing = { id, blob, createdAt: Date.now() };
      setPending(next);
      return next;
    } catch {
      setPairingError('pairing.error.create');
      return null;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [createLink, maxCameras]);

  const completePairing = useCallback(
    async (scanned: string): Promise<boolean> => {
      const link = pendingLink.current;
      if (!link) {
        setPairingError('pairing.error.expired');
        return false;
      }
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      try {
        const envelope = await decodePairing(scanned, 'reply', {
          base: pendingOffer.current,
          ours: pendingLocal.current,
        });
        if (envelope.s && envelope.s !== link.id) {
          setPairingError('pairing.error.mismatch');
          return false;
        }
        await link.acceptReply(envelope.d ?? '');
        link.name = envelope.n || link.name;

        links.current.set(link.id, link);
        attach(link);
        setCameras((current) => [
          ...current,
          {
            id: link.id,
            name: envelope.n || '',
            state: link.state,
            stream: link.remoteStream,
            width: 0,
            height: 0,
            frameRate: 0,
            videoEnabled: true,
            torch: false,
            torchSupported: false,
            facing: 'unknown',
            pairedAt: Date.now(),
            error: null,
          },
        ]);
        pendingLink.current = null;
        setPending(null);
        setPairingError(null);
        return true;
      } catch (error) {
        setPairingError(error instanceof PairingError ? pairingErrorKey(error) : 'pairing.error.generic');
        return false;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [attach],
  );

  const cancelPairing = useCallback(() => {
    pendingLink.current?.close();
    pendingLink.current = null;
    pendingOffer.current = '';
    pendingLocal.current = '';
    setPending(null);
    setPairingError(null);
  }, []);

  const removeCamera = useCallback(
    (id: string) => {
      links.current.get(id)?.close();
      links.current.delete(id);
      pipeline.forget(id);
      setCameras((current) => current.filter((camera) => camera.id !== id));
    },
    [pipeline],
  );

  const sendCommand = useCallback((id: string, action: RemoteAction, value?: number | boolean) => {
    const link = links.current.get(id);
    if (!link) return false;
    return link.send({ type: 'command', action, value: value ?? null });
  }, []);

  const pushEvents = useCallback((incoming: AnalysisEvent[]) => {
    if (incoming.length === 0) return;
    setEvents((current) => [...incoming, ...current].slice(0, MAX_EVENTS));
  }, []);

  // Close every link when the monitor goes away.
  useEffect(() => {
    const open = links.current;
    return () => {
      for (const link of open.values()) link.close();
      open.clear();
      pendingLink.current?.close();
      pendingLink.current = null;
    };
  }, []);

  return useMemo(
    () => ({
      cameras,
      events,
      pending,
      pairingError,
      busy,
      beginPairing,
      completePairing,
      cancelPairing,
      removeCamera,
      sendCommand,
      pushEvents,
      pipeline,
    }),
    [
      cameras,
      events,
      pending,
      pairingError,
      busy,
      beginPairing,
      completePairing,
      cancelPairing,
      removeCamera,
      sendCommand,
      pushEvents,
      pipeline,
    ],
  );
}

export function pairingErrorKey(error: PairingError): string {
  switch (error.code) {
    case 'not-local':
      return 'pairing.error.notLocal';
    case 'version':
      return 'pairing.error.version';
    case 'kind':
      return 'pairing.error.kind';
    default:
      return 'pairing.error.malformed';
  }
}
