/**
 * WebSocket client: one socket per role, automatic reconnect, typed events.
 *
 * The socket carries JSON control messages and binary JPEG frames. Everything
 * here is dependency-injected so the whole class is testable without a server.
 */

import { decodeFrame } from './protocol';
import type { ConnectionStatus, DecodedFrame, Role, ServerMessage } from './types';

export interface HubClientOptions {
  role: Role;
  name?: string;
  url?: string;
  /** Injectable for tests. */
  socketFactory?: (url: string) => WebSocket;
  /** Reconnect backoff, in milliseconds. */
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  pingIntervalMs?: number;
  autoReconnect?: boolean;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

export interface HubEventMap {
  status: ConnectionStatus;
  message: ServerMessage;
  frame: DecodedFrame;
  /** Close codes in the 4000 range are terminal (auth failure, capacity). */
  fatal: { code: number; reason: string };
}

type Handler<K extends keyof HubEventMap> = (payload: HubEventMap[K]) => void;

/** Application close codes agreed with the backend. */
export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_CAPACITY = 4409;
export const CLOSE_BAD_REQUEST = 4400;
export const TERMINAL_CLOSE_CODES = [CLOSE_UNAUTHORIZED, CLOSE_CAPACITY, CLOSE_BAD_REQUEST];

export function buildSocketUrl(location: { protocol: string; host: string }, role: Role, name = ''): string {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ role });
  if (name) params.set('name', name);
  return `${scheme}//${location.host}/ws?${params.toString()}`;
}

export function backoffDelay(attempt: number, base: number, max: number): number {
  const exponential = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  // Jitter avoids every reconnecting tab hammering the hub in lockstep.
  return Math.round(exponential * (0.7 + Math.random() * 0.3));
}

export class HubClient {
  readonly role: Role;

  private name: string;
  private readonly url: string;
  private readonly socketFactory: (url: string) => WebSocket;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly pingIntervalMs: number;
  private readonly autoReconnect: boolean;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;

  private socket: WebSocket | null = null;
  private handlers = new Map<keyof HubEventMap, Set<(payload: never) => void>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private attempt = 0;
  private closedByUser = false;

  status: ConnectionStatus = 'idle';
  peerId: string | null = null;

  constructor(options: HubClientOptions) {
    this.role = options.role;
    this.name = options.name ?? '';
    this.url = options.url ?? buildSocketUrl(window.location, options.role, this.name);
    this.socketFactory = options.socketFactory ?? ((url) => new WebSocket(url));
    this.reconnectBaseMs = options.reconnectBaseMs ?? 700;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 10_000;
    this.pingIntervalMs = options.pingIntervalMs ?? 15_000;
    this.autoReconnect = options.autoReconnect ?? true;
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;
  }

  // -- events ------------------------------------------------------------ //
  on<K extends keyof HubEventMap>(event: K, handler: Handler<K>): () => void {
    const set = this.handlers.get(event) ?? new Set();
    set.add(handler as (payload: never) => void);
    this.handlers.set(event, set);
    return () => {
      set.delete(handler as (payload: never) => void);
    };
  }

  private emit<K extends keyof HubEventMap>(event: K, payload: HubEventMap[K]): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const handler of set) {
      try {
        (handler as Handler<K>)(payload);
      } catch (error) {
        console.error('[browsecam] handler failed', error);
      }
    }
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.emit('status', status);
  }

  // -- lifecycle --------------------------------------------------------- //
  connect(): void {
    if (this.socket && (this.socket.readyState === 0 || this.socket.readyState === 1)) return;
    this.closedByUser = false;
    this.setStatus(this.attempt === 0 ? 'connecting' : 'reconnecting');

    const socket = this.socketFactory(this.url);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;

    socket.onopen = () => {
      this.attempt = 0;
      this.setStatus('open');
      this.startPing();
    };
    socket.onmessage = (event: MessageEvent) => this.handleMessage(event);
    socket.onerror = () => {
      if (this.status !== 'open') this.setStatus('error');
    };
    socket.onclose = (event: CloseEvent) => this.handleClose(event);
  }

  close(): void {
    this.closedByUser = true;
    this.stopPing();
    if (this.reconnectTimer !== null) {
      this.clearTimeoutFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      this.socket.onclose = null;
      this.socket.onmessage = null;
      this.socket.onerror = null;
      this.socket.onopen = null;
      if (this.socket.readyState <= 1) this.socket.close(1000, 'client closed');
      this.socket = null;
    }
    this.setStatus('closed');
  }

  private handleClose(event: CloseEvent): void {
    this.stopPing();
    this.socket = null;
    if (this.closedByUser) {
      this.setStatus('closed');
      return;
    }
    if (TERMINAL_CLOSE_CODES.includes(event.code)) {
      // Retrying an auth or capacity rejection just burns battery.
      this.setStatus('error');
      this.emit('fatal', { code: event.code, reason: event.reason || '' });
      return;
    }
    if (!this.autoReconnect) {
      this.setStatus('closed');
      return;
    }
    this.attempt += 1;
    this.setStatus('reconnecting');
    const delay = backoffDelay(this.attempt, this.reconnectBaseMs, this.reconnectMaxMs);
    this.reconnectTimer = this.setTimeoutFn(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private handleMessage(event: MessageEvent): void {
    if (typeof event.data === 'string') {
      let parsed: ServerMessage;
      try {
        parsed = JSON.parse(event.data) as ServerMessage;
      } catch {
        console.warn('[browsecam] ignoring unparsable message');
        return;
      }
      if (parsed.type === 'welcome') this.peerId = parsed.peerId;
      this.emit('message', parsed);
      return;
    }
    try {
      this.emit('frame', decodeFrame(event.data as ArrayBuffer));
    } catch (error) {
      console.warn('[browsecam] dropping malformed frame', error);
    }
  }

  // -- sending ----------------------------------------------------------- //
  get isOpen(): boolean {
    return this.socket !== null && this.socket.readyState === 1;
  }

  send(message: Record<string, unknown>): boolean {
    if (!this.isOpen) return false;
    this.socket!.send(JSON.stringify(message));
    return true;
  }

  sendFrame(payload: ArrayBuffer | Uint8Array): boolean {
    if (!this.isOpen) return false;
    // Never queue video behind a backlog: skipping a frame beats lagging.
    if (this.socket!.bufferedAmount > 1_000_000) return false;
    this.socket!.send(payload as ArrayBuffer);
    return true;
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.send({ type: 'ping', t: Date.now() });
    }, this.pingIntervalMs);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
