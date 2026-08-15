import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CLOSE_CAPACITY,
  CLOSE_UNAUTHORIZED,
  HubClient,
  backoffDelay,
  buildSocketUrl,
} from '../src/lib/hub-client';
import { encodeFrame } from '../src/lib/protocol';
import type { ConnectionStatus } from '../src/lib/types';
import { FakeWebSocket, JPEG_BYTES, toArrayBuffer } from './helpers';

function makeClient(overrides: Partial<ConstructorParameters<typeof HubClient>[0]> = {}) {
  return new HubClient({
    role: 'viewer',
    url: 'ws://test/ws?role=viewer',
    socketFactory: (url) => new FakeWebSocket(url) as unknown as WebSocket,
    reconnectBaseMs: 10,
    reconnectMaxMs: 40,
    pingIntervalMs: 1000,
    ...overrides,
  });
}

beforeEach(() => {
  FakeWebSocket.reset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('buildSocketUrl', () => {
  it('uses ws:// over http', () => {
    expect(buildSocketUrl({ protocol: 'http:', host: 'box:8443' }, 'viewer')).toBe(
      'ws://box:8443/ws?role=viewer',
    );
  });

  it('uses wss:// over https', () => {
    expect(buildSocketUrl({ protocol: 'https:', host: 'box:8443' }, 'camera')).toBe(
      'wss://box:8443/ws?role=camera',
    );
  });

  it('encodes the camera name', () => {
    const url = buildSocketUrl({ protocol: 'https:', host: 'h' }, 'camera', '玄関 1');
    expect(url).toContain('name=');
    expect(new URL(url.replace('wss:', 'https:')).searchParams.get('name')).toBe('玄関 1');
  });

  it('omits an empty name', () => {
    expect(buildSocketUrl({ protocol: 'https:', host: 'h' }, 'camera', '')).not.toContain('name=');
  });
});

describe('backoffDelay', () => {
  it('grows exponentially and stays under the cap', () => {
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const delay = backoffDelay(attempt, 100, 5000);
      expect(delay).toBeGreaterThan(0);
      expect(delay).toBeLessThanOrEqual(5000);
    }
    expect(backoffDelay(1, 100, 5000)).toBeLessThan(backoffDelay(5, 100, 5000));
  });
});

describe('HubClient lifecycle', () => {
  it('reports status transitions', () => {
    const client = makeClient();
    const statuses: ConnectionStatus[] = [];
    client.on('status', (status) => statuses.push(status));

    client.connect();
    expect(statuses).toEqual(['connecting']);
    FakeWebSocket.last.open();
    expect(statuses).toEqual(['connecting', 'open']);

    client.close();
    expect(statuses.at(-1)).toBe('closed');
  });

  it('sets binaryType so frames arrive as ArrayBuffers', () => {
    makeClient().connect();
    expect(FakeWebSocket.last.binaryType).toBe('arraybuffer');
  });

  it('does not open a second socket while connecting', () => {
    const client = makeClient();
    client.connect();
    client.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('records the peer id from the welcome message', () => {
    const client = makeClient();
    client.connect();
    FakeWebSocket.last.open();
    FakeWebSocket.last.emitJson({ type: 'welcome', peerId: 'abc', role: 'viewer', config: {} });
    expect(client.peerId).toBe('abc');
  });
});

describe('HubClient messages', () => {
  it('emits parsed control messages', () => {
    const client = makeClient();
    const received: unknown[] = [];
    client.on('message', (message) => received.push(message));
    client.connect();
    FakeWebSocket.last.open();
    FakeWebSocket.last.emitJson({ type: 'roster', cameras: [], viewerCount: 1, peerCount: 1 });
    expect(received).toEqual([{ type: 'roster', cameras: [], viewerCount: 1, peerCount: 1 }]);
  });

  it('ignores unparsable text without throwing', () => {
    const client = makeClient();
    const received: unknown[] = [];
    client.on('message', (message) => received.push(message));
    client.connect();
    FakeWebSocket.last.open();
    expect(() => FakeWebSocket.last.emitText('{oops')).not.toThrow();
    expect(received).toHaveLength(0);
  });

  it('emits decoded binary frames', () => {
    const client = makeClient();
    const frames: { peerId: string }[] = [];
    client.on('frame', (frame) => frames.push(frame));
    client.connect();
    FakeWebSocket.last.open();
    FakeWebSocket.last.emitBinary(toArrayBuffer(encodeFrame('cam-9', JPEG_BYTES)));
    expect(frames).toHaveLength(1);
    expect(frames[0].peerId).toBe('cam-9');
  });

  it('drops malformed frames without breaking the socket', () => {
    const client = makeClient();
    const frames: unknown[] = [];
    client.on('frame', (frame) => frames.push(frame));
    client.connect();
    FakeWebSocket.last.open();
    expect(() => FakeWebSocket.last.emitBinary(new Uint8Array([1, 2, 3]))).not.toThrow();
    expect(frames).toHaveLength(0);
  });

  it('keeps delivering to other handlers when one throws', () => {
    const client = makeClient();
    const seen: string[] = [];
    client.on('message', () => {
      throw new Error('boom');
    });
    client.on('message', (message) => seen.push(message.type));
    client.connect();
    FakeWebSocket.last.open();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    FakeWebSocket.last.emitJson({ type: 'pong', t: 1 });
    expect(seen).toEqual(['pong']);
  });

  it('stops delivering after unsubscribe', () => {
    const client = makeClient();
    const seen: string[] = [];
    const off = client.on('message', (message) => seen.push(message.type));
    client.connect();
    FakeWebSocket.last.open();
    off();
    FakeWebSocket.last.emitJson({ type: 'pong', t: 1 });
    expect(seen).toEqual([]);
  });
});

describe('HubClient sending', () => {
  it('refuses to send before the socket opens', () => {
    const client = makeClient();
    client.connect();
    expect(client.send({ type: 'ping' })).toBe(false);
    expect(client.sendFrame(new Uint8Array([1]))).toBe(false);
  });

  it('sends JSON once open', () => {
    const client = makeClient();
    client.connect();
    FakeWebSocket.last.open();
    expect(client.send({ type: 'subscribe', cameraIds: [] })).toBe(true);
    expect(FakeWebSocket.last.sentJson).toEqual([{ type: 'subscribe', cameraIds: [] }]);
  });

  it('sends binary frames', () => {
    const client = makeClient();
    client.connect();
    FakeWebSocket.last.open();
    expect(client.sendFrame(JPEG_BYTES)).toBe(true);
    expect(FakeWebSocket.last.sentBinary).toHaveLength(1);
  });

  it('skips frames when the socket is backed up', () => {
    const client = makeClient();
    client.connect();
    FakeWebSocket.last.open();
    FakeWebSocket.last.bufferedAmount = 5_000_000;
    expect(client.sendFrame(JPEG_BYTES)).toBe(false);
    expect(FakeWebSocket.last.sentBinary).toHaveLength(0);
  });

  it('pings on an interval while open', () => {
    const client = makeClient({ pingIntervalMs: 500 });
    client.connect();
    FakeWebSocket.last.open();
    vi.advanceTimersByTime(1100);
    const pings = FakeWebSocket.last.sentJson.filter((message) => message.type === 'ping');
    expect(pings.length).toBeGreaterThanOrEqual(2);
  });

  it('stops pinging after close', () => {
    const client = makeClient({ pingIntervalMs: 100 });
    client.connect();
    FakeWebSocket.last.open();
    const socket = FakeWebSocket.last;
    client.close();
    const before = socket.sent.length;
    vi.advanceTimersByTime(1000);
    expect(socket.sent.length).toBe(before);
  });
});

describe('HubClient reconnection', () => {
  it('reconnects after an unexpected close', () => {
    const client = makeClient();
    client.connect();
    FakeWebSocket.last.open();
    FakeWebSocket.last.emitClose(1006);
    expect(client.status).toBe('reconnecting');
    vi.advanceTimersByTime(200);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('does not reconnect after an explicit close', () => {
    const client = makeClient();
    client.connect();
    FakeWebSocket.last.open();
    client.close();
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it.each([
    ['unauthorized', CLOSE_UNAUTHORIZED],
    ['capacity', CLOSE_CAPACITY],
  ])('treats a %s close as fatal', (_label, code) => {
    const client = makeClient();
    const fatals: { code: number }[] = [];
    client.on('fatal', (event) => fatals.push(event));
    client.connect();
    FakeWebSocket.last.open();
    FakeWebSocket.last.emitClose(code, 'nope');
    vi.advanceTimersByTime(1000);
    expect(fatals).toEqual([{ code, reason: 'nope' }]);
    expect(client.status).toBe('error');
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('honours autoReconnect: false', () => {
    const client = makeClient({ autoReconnect: false });
    client.connect();
    FakeWebSocket.last.open();
    FakeWebSocket.last.emitClose(1006);
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(client.status).toBe('closed');
  });

  it('marks a pre-open error as an error state', () => {
    const client = makeClient();
    client.connect();
    FakeWebSocket.last.emitError();
    expect(client.status).toBe('error');
  });

  it('cancels a pending reconnect when closed', () => {
    const client = makeClient();
    client.connect();
    FakeWebSocket.last.open();
    FakeWebSocket.last.emitClose(1006);
    client.close();
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
