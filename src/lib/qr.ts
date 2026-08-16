/**
 * QR encoding and decoding.
 *
 * Both libraries are bundled rather than loaded from a CDN so the page keeps
 * a `script-src 'self'` policy and works with no network at all.
 */

import qrcode from 'qrcode-generator';
import jsQR from 'jsqr';

export type ErrorCorrection = 'L' | 'M' | 'Q' | 'H';

export class QrTooLargeError extends Error {
  constructor(length: number) {
    super(`payload of ${length} characters does not fit in a QR code`);
    this.name = 'QrTooLargeError';
  }
}

export interface QrMatrix {
  size: number;
  /** Row-major flags; true means a dark module. */
  modules: boolean[];
}

/**
 * Build the module matrix for `text`.
 *
 * Error correction level 'L' is chosen deliberately: pairing payloads are
 * large, the code is read from a bright screen at close range, and a lower
 * level keeps the modules big enough for a phone to lock on quickly.
 */
export function buildQrMatrix(text: string, correction: ErrorCorrection = 'L'): QrMatrix {
  if (!text) throw new QrTooLargeError(0);
  let code;
  try {
    code = qrcode(0, correction);
    code.addData(text, 'Byte');
    code.make();
  } catch {
    throw new QrTooLargeError(text.length);
  }
  const size = code.getModuleCount();
  const modules: boolean[] = new Array(size * size);
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      modules[row * size + col] = code.isDark(row, col);
    }
  }
  return { size, modules };
}

/** Render a matrix into a canvas, sized to fit `pixelSize` including quiet zone. */
export function drawQrMatrix(
  canvas: HTMLCanvasElement,
  matrix: QrMatrix,
  pixelSize: number,
  colors: { dark: string; light: string } = { dark: '#000000', light: '#ffffff' },
): void {
  const quiet = 4;
  const total = matrix.size + quiet * 2;
  // At least 2 device pixels per module: a real pairing payload needs a
  // version-29 code, and 1px modules do not survive a phone camera.
  const scale = Math.max(2, Math.floor(pixelSize / total));
  const dimension = total * scale;
  canvas.width = dimension;
  canvas.height = dimension;

  const context = canvas.getContext('2d');
  if (!context) return;
  context.fillStyle = colors.light;
  context.fillRect(0, 0, dimension, dimension);
  context.fillStyle = colors.dark;
  for (let row = 0; row < matrix.size; row += 1) {
    for (let col = 0; col < matrix.size; col += 1) {
      if (!matrix.modules[row * matrix.size + col]) continue;
      context.fillRect((col + quiet) * scale, (row + quiet) * scale, scale, scale);
    }
  }
}

export interface DecodeResult {
  text: string;
}

/** Decode a QR code out of raw RGBA pixels. Returns null when none is found. */
export function decodeQrFromImageData(data: Uint8ClampedArray, width: number, height: number): DecodeResult | null {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return null;
  const found = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
  return found?.data ? { text: found.data } : null;
}

/**
 * Prefer the platform decoder when it exists.
 *
 * `BarcodeDetector` is hardware-accelerated on Android Chrome; jsQR is the
 * portable fallback everywhere else (notably iOS Safari).
 */
export function barcodeDetectorAvailable(): boolean {
  return typeof (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector === 'function';
}

export async function decodeWithBarcodeDetector(source: CanvasImageSource): Promise<DecodeResult | null> {
  const Detector = (globalThis as { BarcodeDetector?: new (options?: { formats?: string[] }) => {
    detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]>;
  } }).BarcodeDetector;
  if (!Detector) return null;
  try {
    const detector = new Detector({ formats: ['qr_code'] });
    const results = await detector.detect(source);
    const first = results.find((entry) => entry.rawValue);
    return first ? { text: first.rawValue } : null;
  } catch {
    return null;
  }
}
