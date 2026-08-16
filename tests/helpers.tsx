/** Shared test doubles: fake WebRTC, fake media, renderers. */

import { render, type RenderOptions, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { vi } from 'vitest';

import { I18nProvider } from '../src/i18n/I18nProvider';
import type { Lang } from '../src/i18n/dictionaries';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import type { CameraEntry } from '../src/lib/types';

/** A realistic SDP whose only route is an mDNS host candidate. */
export function makeSdp(options: { candidates?: string[]; ufrag?: string } = {}): string {
  const candidates = options.candidates ?? [
    'a=candidate:1 1 udp 2122260223 9b36eaac-1f2e-4b5a-9a11-000000000001.local 51820 typ host generation 0',
    'a=candidate:2 1 udp 2122194687 192.168.1.42 51821 typ host generation 0',
  ];
  return [
    'v=0',
    'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'a=msid-semantic: WMS',
    'm=video 51820 UDP/TLS/RTP/SAVPF 96',
    'c=IN IP4 0.0.0.0',
    'a=rtcp:9 IN IP4 0.0.0.0',
    `a=ice-ufrag:${options.ufrag ?? 'kQ4n'}`,
    'a=ice-pwd:9uV0LrBpv6mZQvNwYyCfMdKe',
    'a=ice-options:trickle',
    'a=fingerprint:sha-256 AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89',
    'a=setup:actpass',
    'a=mid:0',
    'a=extmap:1 urn:ietf:params:rtp-hdrext:toffset',
    'a=sendrecv',
    'a=rtcp-mux',
    'a=rtpmap:96 VP8/90000',
    'a=rtcp-fb:96 nack',
    ...candidates,
    'a=end-of-candidates',
  ].join('\r\n');
}

export const PUBLIC_SDP = makeSdp({
  candidates: ['a=candidate:3 1 udp 1686052607 203.0.113.7 40000 typ srflx raddr 192.168.1.5 rport 51822'],
});

// --------------------------------------------------------------------------- //
// WebRTC doubles
// --------------------------------------------------------------------------- //
export class FakeDataChannel {
  readyState: RTCDataChannelState = 'connecting';
  sent: string[] = [];
  closed = false;

  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly label: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 'closed';
    this.onclose?.();
  }

  // -- test triggers ----------------------------------------------------- //
  open(): void {
    this.readyState = 'open';
    this.onopen?.();
  }

  emit(payload: unknown): void {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) } as MessageEvent);
  }

  get parsed(): Record<string, unknown>[] {
    return this.sent.map((item) => JSON.parse(item) as Record<string, unknown>);
  }
}

export interface FakePeerOptions {
  sdp?: string;
  gatherImmediately?: boolean;
}

export class FakeRTCPeerConnection {
  static instances: FakeRTCPeerConnection[] = [];

  static reset(): void {
    FakeRTCPeerConnection.instances = [];
  }

  static get last(): FakeRTCPeerConnection {
    const instance = FakeRTCPeerConnection.instances.at(-1);
    if (!instance) throw new Error('no FakeRTCPeerConnection was created');
    return instance;
  }

  config: RTCConfiguration;
  connectionState: RTCPeerConnectionState = 'new';
  iceGatheringState: RTCIceGatheringState;
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  channels: FakeDataChannel[] = [];
  tracks: { track: MediaStreamTrack; stream: MediaStream }[] = [];
  transceivers: { kind: string; direction: string }[] = [];
  closed = false;
  senders: { track: MediaStreamTrack | null; replaceTrack: ReturnType<typeof vi.fn>; getParameters: () => RTCRtpSendParameters; setParameters: ReturnType<typeof vi.fn> }[] = [];

  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((event: RTCDataChannelEvent) => void) | null = null;
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;

  private listeners = new Map<string, Set<() => void>>();
  private readonly sdp: string;

  constructor(config: RTCConfiguration, options: FakePeerOptions = {}) {
    this.config = config;
    this.sdp = options.sdp ?? makeSdp();
    this.iceGatheringState = options.gatherImmediately === false ? 'gathering' : 'complete';
    FakeRTCPeerConnection.instances.push(this);
  }

  addEventListener(name: string, handler: () => void): void {
    const set = this.listeners.get(name) ?? new Set();
    set.add(handler);
    this.listeners.set(name, set);
  }

  removeEventListener(name: string, handler: () => void): void {
    this.listeners.get(name)?.delete(handler);
  }

  private fire(name: string): void {
    for (const handler of this.listeners.get(name) ?? []) handler();
  }

  createDataChannel(label: string): FakeDataChannel {
    const channel = new FakeDataChannel(label);
    this.channels.push(channel);
    return channel;
  }

  async createOffer(): Promise<{ type: string; sdp: string }> {
    return { type: 'offer', sdp: this.sdp };
  }

  async createAnswer(): Promise<{ type: string; sdp: string }> {
    return { type: 'answer', sdp: this.sdp };
  }

  async setLocalDescription(description: { type: string; sdp: string }): Promise<void> {
    this.localDescription = description;
  }

  async setRemoteDescription(description: { type: string; sdp: string }): Promise<void> {
    this.remoteDescription = description;
  }

  addTrack(track: MediaStreamTrack, stream: MediaStream): void {
    this.tracks.push({ track, stream });
    this.senders.push({
      track,
      replaceTrack: vi.fn(async () => undefined),
      getParameters: () => ({ encodings: [{}] }) as RTCRtpSendParameters,
      setParameters: vi.fn(async () => undefined),
    });
  }

  addTransceiver(kind: string, init: { direction: string }): void {
    this.transceivers.push({ kind, direction: init.direction });
  }

  getSenders() {
    return this.senders;
  }

  async getStats(): Promise<Map<string, Record<string, unknown>>> {
    return new Map<string, Record<string, unknown>>([
      ['a', { type: 'inbound-rtp', kind: 'video', framesPerSecond: 24, packetsLost: 2, bytesReceived: 125000 }],
      ['b', { type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.012 }],
    ]);
  }

  close(): void {
    this.closed = true;
    this.connectionState = 'closed';
  }

  // -- test triggers ----------------------------------------------------- //
  finishGathering(): void {
    this.iceGatheringState = 'complete';
    this.fire('icegatheringstatechange');
  }

  emitNullCandidate(): void {
    this.onicecandidate?.({ candidate: null } as RTCPeerConnectionIceEvent);
  }

  setConnectionState(state: RTCPeerConnectionState): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }

  emitTrack(stream: MediaStream): void {
    this.ontrack?.({ streams: [stream], track: stream.getVideoTracks()[0] } as unknown as RTCTrackEvent);
  }

  emitDataChannel(channel: FakeDataChannel): void {
    this.ondatachannel?.({ channel } as unknown as RTCDataChannelEvent);
  }
}

export function fakeConnectionFactory(options: FakePeerOptions = {}) {
  return (config: RTCConfiguration) =>
    new FakeRTCPeerConnection(config, options) as unknown as RTCPeerConnection;
}

// --------------------------------------------------------------------------- //
// Media doubles
// --------------------------------------------------------------------------- //
export interface FakeTrackOptions {
  capabilities?: Record<string, unknown> | null;
  applyConstraintsFails?: boolean;
  settings?: MediaTrackSettings;
}

export function fakeStream(options: FakeTrackOptions = {}): MediaStream {
  const track = {
    kind: 'video',
    enabled: true,
    stop: vi.fn(),
    getSettings: () => options.settings ?? { width: 640, height: 480, frameRate: 15 },
    getCapabilities: options.capabilities === null ? undefined : () => options.capabilities ?? {},
    applyConstraints: vi.fn(async () => {
      if (options.applyConstraintsFails) throw new Error('not supported');
    }),
  };
  return {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
}

export function makeCamera(overrides: Partial<CameraEntry> = {}): CameraEntry {
  return {
    id: 'cam1',
    name: 'Front door',
    state: 'live',
    stream: null,
    width: 640,
    height: 480,
    frameRate: 15,
    videoEnabled: true,
    torch: false,
    torchSupported: false,
    facing: 'environment',
    pairedAt: Date.now(),
    error: null,
    ...overrides,
  };
}

/** Build a grayscale frame of a solid value, optionally with a bright patch. */
export function grayFrame(value: number, patch?: { size: number; level: number }, grid = 32) {
  const data = new Uint8ClampedArray(grid * grid).fill(value);
  if (patch) {
    for (let y = 0; y < patch.size; y += 1) {
      for (let x = 0; x < patch.size; x += 1) {
        data[y * grid + x] = patch.level;
      }
    }
  }
  return { width: grid, height: grid, data };
}

// --------------------------------------------------------------------------- //
// Rendering
// --------------------------------------------------------------------------- //
interface WrapperProps {
  children: ReactNode;
  lang?: Lang;
}

export function Providers({ children, lang = 'ja' }: WrapperProps) {
  return (
    <I18nProvider initialLang={lang}>
      <ThemeProvider>{children}</ThemeProvider>
    </I18nProvider>
  );
}

export function renderWithProviders(
  ui: ReactElement,
  options: RenderOptions & { lang?: Lang } = {},
): RenderResult {
  const { lang, ...rest } = options;
  return render(ui, {
    wrapper: ({ children }) => <Providers lang={lang}>{children}</Providers>,
    ...rest,
  });
}
