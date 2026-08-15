/** Shared types mirroring the Python wire protocol. */

export type Role = 'camera' | 'viewer';

export type ConnectionStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'error';

export interface ServerConfig {
  maxFps: number;
  maxFrameBytes: number;
  maxCameras: number;
  maxViewers: number;
  allowRemoteControl: boolean;
  analysisMode: 'off' | 'size' | 'pixel';
  authRequired: boolean;
  version: string;
  authenticated?: boolean;
}

export interface CameraInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  quality: number;
  facing: 'user' | 'environment' | 'unknown';
  videoEnabled: boolean;
  torch: boolean;
  joinedAt: number;
  framesSent: number;
}

export interface RosterMessage {
  type: 'roster';
  cameras: CameraInfo[];
  viewerCount: number;
  peerCount: number;
}

export interface WelcomeMessage {
  type: 'welcome';
  peerId: string;
  role: Role;
  config: ServerConfig;
}

export interface AnalysisEvent {
  cameraId: string;
  kind: string;
  score: number;
  at: number;
  detail: Record<string, unknown>;
}

export interface AnalysisMessage {
  type: 'analysis';
  cameraId: string;
  events: AnalysisEvent[];
}

export type RemoteAction =
  | 'snapshot'
  | 'torch'
  | 'pause'
  | 'resume'
  | 'flip'
  | 'quality'
  | 'fps'
  | 'rename';

export interface CommandMessage {
  type: 'command';
  from?: string;
  target?: string;
  action: RemoteAction;
  value?: string | number | boolean | null;
}

export interface AudienceMessage {
  type: 'audience';
  viewers: number;
  total: number;
}

export interface ErrorMessage {
  type: 'error';
  code: string;
  message: string;
}

export interface PongMessage {
  type: 'pong';
  t: number | null;
}

export type ServerMessage =
  | WelcomeMessage
  | RosterMessage
  | AnalysisMessage
  | CommandMessage
  | AudienceMessage
  | ErrorMessage
  | PongMessage;

export interface DecodedFrame {
  peerId: string;
  payload: Uint8Array;
}
