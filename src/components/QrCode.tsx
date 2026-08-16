import { useEffect, useRef, useState } from 'react';

import { QrTooLargeError, buildQrMatrix, drawQrMatrix } from '../lib/qr';

interface Props {
  value: string;
  size?: number;
  label?: string;
}

/**
 * Renders a QR code onto a canvas.
 *
 * Always drawn pure black on pure white regardless of theme — camera scanners
 * need the contrast, and a themed QR is a QR that does not scan.
 */
export function QrCode({ value, size = 340, label }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;
    try {
      drawQrMatrix(canvas, buildQrMatrix(value), size);
      setFailed(false);
    } catch (error) {
      setFailed(error instanceof QrTooLargeError);
    }
  }, [value, size]);

  if (failed) {
    return (
      <p className="alert alert--error" role="alert" data-testid="qr-failed">
        {label ?? 'QR'}
      </p>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      className="qr"
      role="img"
      aria-label={label ?? 'QR'}
      data-testid="qr-canvas"
      style={{ width: '100%', maxWidth: size }}
    />
  );
}
