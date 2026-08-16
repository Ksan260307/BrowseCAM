/** Shared types for the serverless (WebRTC) architecture. */

/** What this browser tab is doing. */
export type Role = 'unset' | 'monitor' | 'camera';

/** Lifecycle of a single peer-to-peer link. */
export type LinkState =
  | 'idle'
  | 'preparing' // building the local description / gathering ICE
  | 'awaiting' // waiting for the other side's answer
  | 'connecting'
  | 'live'
  | 'closed'
  | 'failed';

export interface CameraSettings {
  fps: number;
  quality: number;
  resolution: string;
  facing: 'user' | 'environment';
  deviceId: string | null;
}

/** A camera as the monitor knows it. */
export interface CameraEntry {
  id: string;
  name: string;
  state: LinkState;
  stream: MediaStream | null;
  width: number;
  height: number;
  frameRate: number;
  videoEnabled: boolean;
  torch: boolean;
  torchSupported: boolean;
  facing: 'user' | 'environment' | 'unknown';
  pairedAt: number;
  error: string | null;
}

/** A monitor as the camera knows it. */
export interface ViewerEntry {
  id: string;
  state: LinkState;
  pairedAt: number;
}

export interface AnalysisEvent {
  cameraId: string;
  kind: string;
  score: number;
  at: number;
  detail: Record<string, unknown>;
}

export interface ConnectionQuality {
  bitrateKbps: number;
  framesPerSecond: number;
  packetsLost: number;
  roundTripMs: number | null;
}
