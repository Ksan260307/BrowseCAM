import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useQrScanner } from '../src/hooks/useQrScanner';
import { buildQrMatrix } from '../src/lib/qr';
import { fakeStream } from './helpers';

/** Paint a QR into the shared canvas stub so jsQR has something to read. */
function primeCanvasWith(text: string) {
  const matrix = buildQrMatrix(text);
  const quiet = 4;
  const scale = 4;
  const total = (matrix.size + quiet * 2) * scale;
  const data = new Uint8ClampedArray(total * total * 4).fill(255);
  for (let row = 0; row < matrix.size; row += 1) {
    for (let col = 0; col < matrix.size; col += 1) {
      if (!matrix.modules[row * matrix.size + col]) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const offset = (((row + quiet) * scale + dy) * total + (col + quiet) * scale + dx) * 4;
          data[offset] = 0;
          data[offset + 1] = 0;
          data[offset + 2] = 0;
        }
      }
    }
  }
  const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: () => undefined,
    getImageData: () => ({ data, width: total, height: total }),
  } as unknown as CanvasRenderingContext2D);
  return { spy, total };
}

/** Attach a video element with usable dimensions to the hook's ref. */
function attachVideo(ref: React.RefObject<HTMLVideoElement>, width = 640, height = 480) {
  const element = document.createElement('video');
  Object.defineProperty(element, 'videoWidth', { value: width, configurable: true });
  Object.defineProperty(element, 'videoHeight', { value: height, configurable: true });
  (ref as { current: HTMLVideoElement | null }).current = element;
  return element;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useQrScanner', () => {
  function setup(options: { getUserMedia?: ReturnType<typeof vi.fn> } = {}) {
    const onResult = vi.fn();
    const getUserMedia = options.getUserMedia ?? vi.fn(async () => fakeStream());
    const view = renderHook(() => useQrScanner({ onResult, getUserMedia, intervalMs: 5 }));
    return { view, onResult, getUserMedia };
  }

  it('starts inactive', () => {
    const { view } = setup();
    expect(view.result.current.active).toBe(false);
    expect(view.result.current.error).toBeNull();
  });

  it('asks for the rear camera and no audio', async () => {
    const { view, getUserMedia } = setup();
    await act(async () => {
      await view.result.current.start();
    });
    expect(view.result.current.active).toBe(true);
    expect(getUserMedia.mock.calls[0][0]).toMatchObject({
      audio: false,
      video: { facingMode: { ideal: 'environment' } },
    });
  });

  it('reports a denied camera as a translation key', async () => {
    const getUserMedia = vi.fn(async () =>
      Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })),
    );
    const { view } = setup({ getUserMedia });
    await act(async () => {
      await expect(view.result.current.start()).resolves.toBe(false);
    });
    expect(view.result.current.error).toBe('camera.error.denied');
    expect(view.result.current.active).toBe(false);
  });

  it('decodes a code from the preview and reports it once', async () => {
    const { view, onResult } = setup();
    await act(async () => {
      await view.result.current.start();
    });
    // The stub returns one fixed image, so the preview must claim the same
    // dimensions the hook will pass to the decoder.
    const { spy, total } = primeCanvasWith('https://example.test/#a=zREPLY');
    attachVideo(view.result.current.videoRef, total, total);
    await waitFor(() => expect(onResult).toHaveBeenCalledWith('https://example.test/#a=zREPLY'));
    spy.mockRestore();
  });

  it('reports nothing while the preview has no dimensions yet', async () => {
    const { view, onResult } = setup();
    await act(async () => {
      await view.result.current.start();
    });
    attachVideo(view.result.current.videoRef, 0, 0);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(onResult).not.toHaveBeenCalled();
  });

  it('prefers the platform detector when one exists', async () => {
    const detect = vi.fn(async () => [{ rawValue: 'from-platform' }]);
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        detect = detect;
      },
    );
    try {
      const { view, onResult } = setup();
      await act(async () => {
        await view.result.current.start();
      });
      attachVideo(view.result.current.videoRef);
      await waitFor(() => expect(onResult).toHaveBeenCalledWith('from-platform'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stops the tracks when told to stop', async () => {
    const stream = fakeStream();
    const { view } = setup({ getUserMedia: vi.fn(async () => stream) });
    await act(async () => {
      await view.result.current.start();
    });
    act(() => view.result.current.stop());
    expect(view.result.current.active).toBe(false);
    expect(stream.getTracks()[0].stop).toHaveBeenCalled();
  });

  it('releases the camera on unmount', async () => {
    const stream = fakeStream();
    const { view } = setup({ getUserMedia: vi.fn(async () => stream) });
    await act(async () => {
      await view.result.current.start();
    });
    view.unmount();
    expect(stream.getTracks()[0].stop).toHaveBeenCalled();
  });

  it('survives a frame it cannot read', async () => {
    const { view, onResult } = setup();
    await act(async () => {
      await view.result.current.start();
    });
    attachVideo(view.result.current.videoRef);
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      throw new Error('tainted canvas');
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(onResult).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
