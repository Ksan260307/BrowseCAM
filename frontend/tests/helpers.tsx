/** Shared test doubles: a fake WebSocket, a fake capture surface, renderers. */

import { render, type RenderOptions, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { vi } from 'vitest';

import { I18nProvider } from '../src/i18n/I18nProvider';
import type { Lang } from '../src/i18n/dictionaries';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import type { CaptureSurface } from '../src/lib/publisher';
import type { CameraInfo } from '../src/lib/types';

export const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);

/** Minimal WebSocket stand-in with manual open/message/close triggers. */
export class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  static reset(): void {
    FakeWebSocket.instances = [];
  }

  static get last(): FakeWebSocket {
    const socket = FakeWebSocket.instances.at(-1);
    if (!socket) throw new Error('no FakeWebSocket has been created');
    return socket;
  }

  readonly url: string;
  readyState = 0;
  binaryType = 'blob';
  bufferedAmount = 0;
  sent: (string | ArrayBuffer | Uint8Array)[] = [];
  closeCalls: { code?: number; reason?: string }[] = [];

  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.readyState = 3;
  }

  // -- test triggers ----------------------------------------------------- //
  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  emitJson(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitText(text: string): void {
    this.onmessage?.({ data: text } as MessageEvent);
  }

  emitBinary(buffer: ArrayBuffer | Uint8Array): void {
    const data = buffer instanceof Uint8Array ? toArrayBuffer(buffer) : buffer;
    this.onmessage?.({ data } as MessageEvent);
  }

  emitClose(code = 1006, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason, wasClean: code === 1000 } as CloseEvent);
  }

  emitError(): void {
    this.onerror?.(new Event('error'));
  }

  get sentJson(): Record<string, unknown>[] {
    return this.sent
      .filter((item): item is string => typeof item === 'string')
      .map((item) => JSON.parse(item) as Record<string, unknown>);
  }

  get sentBinary(): (ArrayBuffer | Uint8Array)[] {
    return this.sent.filter((item): item is ArrayBuffer | Uint8Array => typeof item !== 'string');
  }
}

export function toArrayBuffer(view: Uint8Array): ArrayBuffer {
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
}

/** Capture surface that returns a canned blob without touching the DOM. */
export class FakeCaptureSurface implements CaptureSurface {
  attached: MediaStream | null = null;
  grabs: number[] = [];
  blob: Blob | null = new Blob([JPEG_BYTES], { type: 'image/jpeg' });
  detached = 0;
  size = { width: 640, height: 480 };

  async attach(stream: MediaStream): Promise<{ width: number; height: number }> {
    this.attached = stream;
    return this.size;
  }

  async grab(quality: number): Promise<Blob | null> {
    this.grabs.push(quality);
    return this.blob;
  }

  detach(): void {
    this.detached += 1;
    this.attached = null;
  }
}

export interface FakeTrackOptions {
  capabilities?: MediaTrackCapabilities | null;
  applyConstraintsFails?: boolean;
}

export function fakeStream(options: FakeTrackOptions = {}): MediaStream {
  const track = {
    kind: 'video',
    stop: vi.fn(),
    getSettings: () => ({ width: 640, height: 480 }),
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

export function makeCamera(overrides: Partial<CameraInfo> = {}): CameraInfo {
  return {
    id: 'cam-1',
    name: 'Front door',
    width: 640,
    height: 480,
    fps: 8,
    quality: 65,
    facing: 'environment',
    videoEnabled: true,
    torch: false,
    joinedAt: Date.now() / 1000,
    framesSent: 12,
    ...overrides,
  };
}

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
