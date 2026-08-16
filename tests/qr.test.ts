import { describe, expect, it, vi } from 'vitest';

import {
  QrTooLargeError,
  barcodeDetectorAvailable,
  buildQrMatrix,
  decodeQrFromImageData,
  decodeWithBarcodeDetector,
  drawQrMatrix,
} from '../src/lib/qr';

/** Render a matrix into RGBA pixels the way a scanner would see it. */
function matrixToImageData(text: string, scale = 4) {
  const matrix = buildQrMatrix(text);
  const quiet = 4;
  const total = (matrix.size + quiet * 2) * scale;
  const data = new Uint8ClampedArray(total * total * 4).fill(255);
  for (let row = 0; row < matrix.size; row += 1) {
    for (let col = 0; col < matrix.size; col += 1) {
      if (!matrix.modules[row * matrix.size + col]) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const x = (col + quiet) * scale + dx;
          const y = (row + quiet) * scale + dy;
          const offset = (y * total + x) * 4;
          data[offset] = 0;
          data[offset + 1] = 0;
          data[offset + 2] = 0;
        }
      }
    }
  }
  return { data, width: total, height: total };
}

describe('buildQrMatrix', () => {
  it('produces a square matrix', () => {
    const matrix = buildQrMatrix('hello');
    expect(matrix.size).toBeGreaterThan(20);
    expect(matrix.modules).toHaveLength(matrix.size * matrix.size);
  });

  it('grows with the payload', () => {
    expect(buildQrMatrix('x'.repeat(600)).size).toBeGreaterThan(buildQrMatrix('x').size);
  });

  it('handles a realistic pairing blob', () => {
    expect(() => buildQrMatrix(`z${'A'.repeat(900)}`)).not.toThrow();
  });

  it('rejects an empty payload', () => {
    expect(() => buildQrMatrix('')).toThrow(QrTooLargeError);
  });

  it('rejects a payload beyond QR capacity', () => {
    expect(() => buildQrMatrix('x'.repeat(5000))).toThrow(QrTooLargeError);
  });
});

describe('drawQrMatrix', () => {
  it('sizes the canvas to whole modules plus a quiet zone', () => {
    const calls: number[][] = [];
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: '',
        fillRect: (...args: number[]) => calls.push(args),
      }),
    } as unknown as HTMLCanvasElement;

    const matrix = buildQrMatrix('hello');
    drawQrMatrix(canvas, matrix, 300);
    const total = matrix.size + 8;
    const scale = Math.max(2, Math.floor(300 / total));
    expect(canvas.width).toBe(total * scale);
    expect(canvas.height).toBe(canvas.width);
    // One background fill plus one per dark module.
    expect(calls.length).toBe(1 + matrix.modules.filter(Boolean).length);
  });

  it('does nothing when the canvas has no 2d context', () => {
    const canvas = { width: 0, height: 0, getContext: () => null } as unknown as HTMLCanvasElement;
    expect(() => drawQrMatrix(canvas, buildQrMatrix('hi'), 100)).not.toThrow();
  });

  it('never scales below two pixels per module', () => {
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ fillStyle: '', fillRect: () => undefined }),
    } as unknown as HTMLCanvasElement;
    const matrix = buildQrMatrix('hello');
    drawQrMatrix(canvas, matrix, 1);
    expect(canvas.width).toBe((matrix.size + 8) * 2);
  });
});

describe('decodeQrFromImageData', () => {
  it('round-trips a short payload', () => {
    const { data, width, height } = matrixToImageData('BrowseCAM');
    expect(decodeQrFromImageData(data, width, height)?.text).toBe('BrowseCAM');
  });

  it('round-trips a URL with a pairing fragment', () => {
    const url = `https://example.github.io/BrowseCAM/#i=z${'AB'.repeat(80)}`;
    const { data, width, height } = matrixToImageData(url);
    expect(decodeQrFromImageData(data, width, height)?.text).toBe(url);
  });

  it('returns null for a blank image', () => {
    const data = new Uint8ClampedArray(64 * 64 * 4).fill(255);
    expect(decodeQrFromImageData(data, 64, 64)).toBeNull();
  });

  it.each([
    ['zero width', 0, 10],
    ['zero height', 10, 0],
  ])('returns null for %s', (_label, width, height) => {
    expect(decodeQrFromImageData(new Uint8ClampedArray(400), width, height)).toBeNull();
  });

  it('returns null when the buffer is too small for the dimensions', () => {
    expect(decodeQrFromImageData(new Uint8ClampedArray(16), 64, 64)).toBeNull();
  });
});

describe('BarcodeDetector integration', () => {
  it('reports absence when the platform has no detector', () => {
    expect(barcodeDetectorAvailable()).toBe(false);
  });

  it('returns null when there is no detector to use', async () => {
    await expect(decodeWithBarcodeDetector({} as CanvasImageSource)).resolves.toBeNull();
  });

  it('uses the platform detector when present', async () => {
    const detect = vi.fn(async () => [{ rawValue: 'scanned!' }]);
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        detect = detect;
      },
    );
    try {
      expect(barcodeDetectorAvailable()).toBe(true);
      await expect(decodeWithBarcodeDetector({} as CanvasImageSource)).resolves.toEqual({ text: 'scanned!' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back to null when the platform detector throws', async () => {
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        detect() {
          throw new Error('unsupported format');
        }
      },
    );
    try {
      await expect(decodeWithBarcodeDetector({} as CanvasImageSource)).resolves.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ignores empty detections', async () => {
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        async detect() {
          return [{ rawValue: '' }];
        }
      },
    );
    try {
      await expect(decodeWithBarcodeDetector({} as CanvasImageSource)).resolves.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
