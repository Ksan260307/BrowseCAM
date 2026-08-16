/**
 * One peer-to-peer link between a monitor and a camera.
 *
 * `iceServers: []` is deliberate and load-bearing: with no STUN and no TURN
 * the browser can only produce host / mDNS candidates, so a link can only ever
 * be established between devices on the same local segment.
 *
 * ICE is gathered fully before the description is handed out ("non-trickle"),
 * because with QR-code signalling there is no channel to trickle over.
 */

import { parseControlMessage, serialiseControlMessage, type ControlMessage } from './control';
import type { ConnectionQuality, LinkState } from './types';

export const LOCAL_ONLY_CONFIG: RTCConfiguration = {
  iceServers: [],
  iceCandidatePoolSize: 0,
};

export const DATA_CHANNEL_LABEL = 'browsecam-control';

/** ICE gathering on a LAN finishes in milliseconds; this is only a backstop. */
export const GATHER_TIMEOUT_MS = 4000;

export interface PeerLinkOptions {
  id: string;
  /** 'monitor' creates the offer; 'camera' answers it. */
  role: 'monitor' | 'camera';
  name?: string;
  createConnection?: (config: RTCConfiguration) => RTCPeerConnection;
  gatherTimeoutMs?: number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

export interface PeerLinkEvents {
  state: LinkState;
  stream: MediaStream | null;
  message: ControlMessage;
  error: string;
}

type Handler<K extends keyof PeerLinkEvents> = (payload: PeerLinkEvents[K]) => void;

export class PeerLink {
  readonly id: string;
  readonly role: 'monitor' | 'camera';

  name: string;
  state: LinkState = 'idle';
  remoteStream: MediaStream | null = null;

  private readonly connection: RTCPeerConnection;
  private readonly gatherTimeoutMs: number;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;
  private channel: RTCDataChannel | null = null;
  private handlers = new Map<keyof PeerLinkEvents, Set<(payload: never) => void>>();
  private disposed = false;
  /** Signalling runs exactly once per link; a second call is a caller bug. */
  private negotiated = false;
  private abortGathering: (() => void) | null = null;

  constructor(options: PeerLinkOptions) {
    this.id = options.id;
    this.role = options.role;
    this.name = options.name ?? '';
    this.gatherTimeoutMs = options.gatherTimeoutMs ?? GATHER_TIMEOUT_MS;
    // Bound on purpose: browsers throw "Illegal invocation" if setTimeout is
    // called with anything other than the global object as its receiver, and
    // storing it as a property would otherwise pass `this` as the PeerLink.
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout.bind(globalThis);
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout.bind(globalThis);

    const factory = options.createConnection ?? ((config) => new RTCPeerConnection(config));
    this.connection = factory(LOCAL_ONLY_CONFIG);

    this.connection.ontrack = (event: RTCTrackEvent) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      this.remoteStream = stream;
      this.emit('stream', stream);
    };
    this.connection.onconnectionstatechange = () => this.syncState();
    this.connection.oniceconnectionstatechange = () => this.syncState();
    this.connection.ondatachannel = (event: RTCDataChannelEvent) => this.adoptChannel(event.channel);
  }

  // -- events ------------------------------------------------------------ //
  on<K extends keyof PeerLinkEvents>(event: K, handler: Handler<K>): () => void {
    const set = this.handlers.get(event) ?? new Set();
    set.add(handler as (payload: never) => void);
    this.handlers.set(event, set);
    return () => {
      set.delete(handler as (payload: never) => void);
    };
  }

  private emit<K extends keyof PeerLinkEvents>(event: K, payload: PeerLinkEvents[K]): void {
    for (const handler of this.handlers.get(event) ?? []) {
      try {
        (handler as Handler<K>)(payload);
      } catch (error) {
        console.error('[browsecam] link handler failed', error);
      }
    }
  }

  private setState(state: LinkState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', state);
  }

  private syncState(): void {
    if (this.disposed) return;
    switch (this.connection.connectionState) {
      case 'connected':
        this.setState('live');
        break;
      case 'connecting':
      case 'new':
        if (this.state !== 'preparing' && this.state !== 'awaiting') this.setState('connecting');
        break;
      case 'disconnected':
      case 'closed':
        this.setState('closed');
        break;
      case 'failed':
        this.setState('failed');
        break;
      default:
        break;
    }
  }

  // -- media ------------------------------------------------------------- //
  /** Publish a local stream. Must be called before creating the description. */
  addStream(stream: MediaStream): void {
    for (const track of stream.getTracks()) {
      this.connection.addTrack(track, stream);
    }
  }

  /** Swap the outgoing video track without renegotiating (camera switch). */
  async replaceVideoTrack(track: MediaStreamTrack | null): Promise<boolean> {
    const sender = this.connection.getSenders?.().find((entry) => entry.track?.kind === 'video');
    if (!sender || typeof sender.replaceTrack !== 'function') return false;
    try {
      await sender.replaceTrack(track);
      return true;
    } catch {
      return false;
    }
  }

  /** Monitor side: declare that this link only receives video. */
  addReceiveOnlyVideo(): void {
    this.connection.addTransceiver?.('video', { direction: 'recvonly' });
  }

  /**
   * Cap the outgoing bitrate. This is the WebRTC equivalent of a quality
   * slider — the encoder trades detail for staying under the ceiling.
   */
  async setMaxBitrate(bitsPerSecond: number): Promise<boolean> {
    const sender = this.connection.getSenders?.().find((entry) => entry.track?.kind === 'video');
    if (!sender || typeof sender.getParameters !== 'function') return false;
    try {
      const parameters = sender.getParameters();
      parameters.encodings = parameters.encodings?.length ? parameters.encodings : [{}];
      parameters.encodings[0].maxBitrate = bitsPerSecond;
      await sender.setParameters(parameters);
      return true;
    } catch {
      return false;
    }
  }

  // -- signalling -------------------------------------------------------- //
  /** Monitor side: build the offer that becomes the invite QR. */
  async createInvite(): Promise<string> {
    this.assertNegotiable();
    this.setState('preparing');
    this.adoptChannel(this.connection.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true }));
    const offer = await this.connection.createOffer();
    await this.connection.setLocalDescription(offer);
    await this.waitForGathering();
    this.setState('awaiting');
    return this.localSdp();
  }

  /** Camera side: consume the invite and build the reply. */
  async createReply(remoteSdp: string): Promise<string> {
    this.assertNegotiable();
    this.setState('preparing');
    await this.connection.setRemoteDescription({ type: 'offer', sdp: remoteSdp });
    const answer = await this.connection.createAnswer();
    await this.connection.setLocalDescription(answer);
    await this.waitForGathering();
    this.setState('connecting');
    return this.localSdp();
  }

  /** Monitor side: finish the handshake with the camera's reply. */
  async acceptReply(remoteSdp: string): Promise<void> {
    await this.connection.setRemoteDescription({ type: 'answer', sdp: remoteSdp });
    this.setState('connecting');
  }

  private assertNegotiable(): void {
    if (this.disposed) throw new Error('link is closed');
    if (this.negotiated) throw new Error('this link has already negotiated');
    this.negotiated = true;
  }

  private localSdp(): string {
    const sdp = this.connection.localDescription?.sdp;
    if (!sdp) throw new Error('local description is not available');
    return sdp;
  }

  /**
   * Resolve once ICE gathering completes, or after the backstop timeout.
   *
   * The timeout matters on networks where one interface never reports: a
   * partial candidate list still works, an infinite wait does not.
   */
  private waitForGathering(): Promise<void> {
    // close() may have landed while createOffer was still in flight, in which
    // case there is nothing left to gather for and no timer worth arming.
    if (this.disposed) return Promise.resolve();
    if (this.connection.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        this.clearTimeoutFn(timer);
        this.connection.removeEventListener?.('icegatheringstatechange', onChange);
        this.connection.onicecandidate = null;
        this.abortGathering = null;
        resolve();
      };
      // close() while gathering resolves immediately instead of idling until
      // the backstop fires with a connection that no longer exists.
      this.abortGathering = finish;
      const onChange = () => {
        if (this.connection.iceGatheringState === 'complete') finish();
      };
      const timer = this.setTimeoutFn(finish, this.gatherTimeoutMs);
      this.connection.addEventListener?.('icegatheringstatechange', onChange);
      // Safari fires the null candidate but not always the state change.
      this.connection.onicecandidate = (event: RTCPeerConnectionIceEvent) => {
        if (event.candidate === null) finish();
      };
    });
  }

  // -- control channel ---------------------------------------------------- //
  private adoptChannel(channel: RTCDataChannel): void {
    this.channel = channel;
    channel.onopen = () => {
      this.send({ type: 'hello', name: this.name, role: this.role });
    };
    channel.onmessage = (event: MessageEvent) => {
      try {
        this.emit('message', parseControlMessage(event.data));
      } catch (error) {
        this.emit('error', error instanceof Error ? error.message : 'bad control message');
      }
    };
    channel.onclose = () => {
      if (!this.disposed) this.setState('closed');
    };
  }

  get controlReady(): boolean {
    return this.channel !== null && this.channel.readyState === 'open';
  }

  send(message: ControlMessage): boolean {
    if (!this.controlReady) return false;
    this.channel!.send(serialiseControlMessage(message));
    return true;
  }

  // -- diagnostics -------------------------------------------------------- //
  async quality(): Promise<ConnectionQuality | null> {
    if (typeof this.connection.getStats !== 'function') return null;
    try {
      const report = await this.connection.getStats();
      let bitrateKbps = 0;
      let framesPerSecond = 0;
      let packetsLost = 0;
      let roundTripMs: number | null = null;
      report.forEach((entry: Record<string, unknown>) => {
        if (entry.type === 'inbound-rtp' && entry.kind === 'video') {
          framesPerSecond = Number(entry.framesPerSecond ?? 0);
          packetsLost = Number(entry.packetsLost ?? 0);
          bitrateKbps = Math.round((Number(entry.bytesReceived ?? 0) * 8) / 1000);
        }
        if (entry.type === 'candidate-pair' && entry.nominated) {
          const rtt = Number(entry.currentRoundTripTime ?? Number.NaN);
          if (Number.isFinite(rtt)) roundTripMs = Math.round(rtt * 1000);
        }
      });
      return { bitrateKbps, framesPerSecond, packetsLost, roundTripMs };
    } catch {
      return null;
    }
  }

  close(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortGathering?.();
    try {
      this.channel?.close();
    } catch {
      // Already gone.
    }
    try {
      this.connection.close();
    } catch {
      // Already gone.
    }
    this.channel = null;
    this.remoteStream = null;
    this.state = 'closed';
    this.emit('state', 'closed');
    this.handlers.clear();
  }

  /** Exposed for diagnostics and tests. */
  get raw(): RTCPeerConnection {
    return this.connection;
  }
}

/** True when this browser can do WebRTC at all. */
export function webrtcSupported(): boolean {
  return typeof globalThis.RTCPeerConnection === 'function';
}
