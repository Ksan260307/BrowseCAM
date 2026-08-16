/**
 * Control messages carried on the WebRTC data channel.
 *
 * Everything after the initial handshake travels here: names, capability
 * reports and remote commands. Validation is strict because the peer on the
 * other end was introduced by a QR code, not by a trusted server.
 */

export type RemoteAction = 'pause' | 'resume' | 'torch' | 'flip' | 'fps' | 'quality' | 'snapshot';

export const REMOTE_ACTIONS: RemoteAction[] = ['pause', 'resume', 'torch', 'flip', 'fps', 'quality', 'snapshot'];

export interface HelloMessage {
  type: 'hello';
  name: string;
  role: 'monitor' | 'camera';
}

export interface CameraStateMessage {
  type: 'state';
  name: string;
  width: number;
  height: number;
  frameRate: number;
  videoEnabled: boolean;
  torch: boolean;
  torchSupported: boolean;
  facing: 'user' | 'environment' | 'unknown';
}

export interface CommandMessage {
  type: 'command';
  action: RemoteAction;
  value?: number | boolean | null;
}

export interface PingMessage {
  type: 'ping';
  t: number;
}

export interface PongMessage {
  type: 'pong';
  t: number;
}

export type ControlMessage =
  | HelloMessage
  | CameraStateMessage
  | CommandMessage
  | PingMessage
  | PongMessage;

export class ControlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ControlError';
  }
}

const MAX_MESSAGE_BYTES = 4096;

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.round(numeric)));
}

function cleanText(value: unknown, max = 32): string {
  if (typeof value !== 'string') return '';
  return Array.from(value)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .trim()
    .slice(0, max);
}

/** Parse and normalise an inbound data-channel message. */
export function parseControlMessage(raw: unknown): ControlMessage {
  if (typeof raw !== 'string') {
    throw new ControlError('control messages must be text');
  }
  if (raw.length > MAX_MESSAGE_BYTES) {
    throw new ControlError('control message is too large');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ControlError('control message is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ControlError('control message must be an object');
  }

  const message = parsed as Record<string, unknown>;
  switch (message.type) {
    case 'hello':
      return {
        type: 'hello',
        name: cleanText(message.name),
        role: message.role === 'monitor' ? 'monitor' : 'camera',
      };
    case 'state':
      return {
        type: 'state',
        name: cleanText(message.name),
        width: clampNumber(message.width, 0, 8192, 0),
        height: clampNumber(message.height, 0, 8192, 0),
        frameRate: clampNumber(message.frameRate, 0, 120, 0),
        videoEnabled: Boolean(message.videoEnabled),
        torch: Boolean(message.torch),
        torchSupported: Boolean(message.torchSupported),
        facing:
          message.facing === 'user' || message.facing === 'environment' ? message.facing : 'unknown',
      };
    case 'command': {
      const action = message.action;
      if (typeof action !== 'string' || !REMOTE_ACTIONS.includes(action as RemoteAction)) {
        throw new ControlError(`unknown command action ${String(action)}`);
      }
      const value = message.value;
      let normalised: number | boolean | null = null;
      if (typeof value === 'boolean') normalised = value;
      else if (typeof value === 'number' && Number.isFinite(value)) normalised = value;
      return { type: 'command', action: action as RemoteAction, value: normalised };
    }
    case 'ping':
      return { type: 'ping', t: clampNumber(message.t, 0, Number.MAX_SAFE_INTEGER, 0) };
    case 'pong':
      return { type: 'pong', t: clampNumber(message.t, 0, Number.MAX_SAFE_INTEGER, 0) };
    default:
      throw new ControlError(`unknown control message type ${String(message.type)}`);
  }
}

export function serialiseControlMessage(message: ControlMessage): string {
  return JSON.stringify(message);
}
