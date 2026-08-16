/**
 * Read a QR code from a live camera preview.
 *
 * Used on the monitor to pick up the reply the camera device is showing.
 * Prefers the platform `BarcodeDetector` and falls back to jsQR.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { barcodeDetectorAvailable, decodeQrFromImageData, decodeWithBarcodeDetector } from '../lib/qr';
import { describeMediaError } from '../lib/camera';

export const SCAN_INTERVAL_MS = 150;
/**
 * Decode at up to this width.
 *
 * Downscaling too aggressively is what makes a laptop webcam miss a code held
 * at arm's length, so the frame is passed to the decoder close to full size.
 */
export const SCAN_WIDTH = 1280;

export interface QrScannerApi {
  active: boolean;
  error: string | null;
  videoRef: React.RefObject<HTMLVideoElement>;
  start: () => Promise<boolean>;
  stop: () => void;
}

export interface UseQrScannerOptions {
  onResult: (text: string) => void;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  intervalMs?: number;
  enabled?: boolean;
}

export function useQrScanner(options: UseQrScannerOptions): QrScannerApi {
  const { onResult, intervalMs = SCAN_INTERVAL_MS } = options;
  const getUserMedia =
    options.getUserMedia ?? ((constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints));

  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const busyRef = useRef(false);
  const resultRef = useRef(onResult);
  resultRef.current = onResult;

  const stop = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setActive(false);
  }, []);

  const scanOnce = useCallback(async () => {
    const video = videoRef.current;
    if (!video || busyRef.current || !video.videoWidth) return;
    busyRef.current = true;
    try {
      if (barcodeDetectorAvailable()) {
        const found = await decodeWithBarcodeDetector(video);
        if (found) {
          resultRef.current(found.text);
          return;
        }
      }
      const canvas = (canvasRef.current ??= document.createElement('canvas'));
      const scale = Math.min(1, SCAN_WIDTH / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const found = decodeQrFromImageData(image.data, canvas.width, canvas.height);
      if (found) resultRef.current(found.text);
    } catch {
      // A frame we could not read is not worth reporting; the next one is due.
    } finally {
      busyRef.current = false;
    }
  }, []);

  const start = useCallback(async () => {
    // A second start would strand the first stream with the LED still lit.
    if (streamRef.current) return true;
    setError(null);
    try {
      const stream = await getUserMedia({
        // Ask for as much detail as the device will give: the code being read
        // is on a phone screen a foot away, not a poster across the room.
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setActive(true);
      timerRef.current = setInterval(() => void scanOnce(), intervalMs);
      return true;
    } catch (caught) {
      setError(describeMediaError(caught));
      setActive(false);
      return false;
    }
    // getUserMedia is stable for the lifetime of the component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, scanOnce]);

  useEffect(() => stop, [stop]);

  return { active, error, videoRef, start, stop };
}
