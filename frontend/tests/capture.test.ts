import { describe, expect, it } from 'vitest';

import {
  DEFAULT_RESOLUTION,
  MAX_FPS,
  MAX_QUALITY,
  MIN_FPS,
  MIN_QUALITY,
  RESOLUTIONS,
  buildConstraints,
  clamp,
  clampFps,
  clampQuality,
  deviceLabel,
  fitSize,
  flipFacing,
  frameInterval,
  jpegQualityFraction,
  resolutionById,
} from '../src/lib/capture';

describe('resolution presets', () => {
  it('are ordered from smallest to largest', () => {
    const widths = RESOLUTIONS.map((preset) => preset.width);
    expect([...widths].sort((a, b) => a - b)).toEqual(widths);
  });

  it('resolve by id, defaulting to 480p', () => {
    expect(resolutionById('hd').width).toBe(1280);
    expect(resolutionById('nope').id).toBe(DEFAULT_RESOLUTION);
  });
});

describe('clamping', () => {
  it('clamps within bounds', () => {
    expect(clamp(5, 1, 10)).toBe(5);
    expect(clamp(-4, 1, 10)).toBe(1);
    expect(clamp(99, 1, 10)).toBe(10);
    expect(clamp(4.6, 1, 10)).toBe(5);
  });

  it('treats non-finite input as the minimum', () => {
    expect(clamp(Number.NaN, 3, 10)).toBe(3);
    expect(clamp(Number.POSITIVE_INFINITY, 3, 10)).toBe(3);
  });

  it('clamps fps to the client range', () => {
    expect(clampFps(0)).toBe(MIN_FPS);
    expect(clampFps(999)).toBe(MAX_FPS);
    expect(clampFps(10)).toBe(10);
  });

  it('respects a lower server limit', () => {
    expect(clampFps(30, 5)).toBe(5);
    expect(clampFps(3, 5)).toBe(3);
  });

  it('never lets a nonsense server limit go below the minimum', () => {
    expect(clampFps(10, 0)).toBe(MIN_FPS);
  });

  it('clamps quality', () => {
    expect(clampQuality(1)).toBe(MIN_QUALITY);
    expect(clampQuality(200)).toBe(MAX_QUALITY);
    expect(clampQuality(70)).toBe(70);
  });

  it('converts quality to the canvas fraction', () => {
    expect(jpegQualityFraction(80)).toBeCloseTo(0.8);
    expect(jpegQualityFraction(500)).toBeCloseTo(MAX_QUALITY / 100);
  });
});

describe('frameInterval', () => {
  it('converts fps to milliseconds', () => {
    expect(frameInterval(10)).toBe(100);
    expect(frameInterval(1)).toBe(1000);
    expect(frameInterval(30)).toBe(33);
  });

  it('clamps before converting', () => {
    expect(frameInterval(0)).toBe(1000);
  });
});

describe('buildConstraints', () => {
  it('never requests audio', () => {
    expect(buildConstraints().audio).toBe(false);
  });

  it('uses the resolution preset as an ideal', () => {
    const video = buildConstraints({ resolution: 'hd' }).video as MediaTrackConstraints;
    expect(video.width).toEqual({ ideal: 1280 });
    expect(video.height).toEqual({ ideal: 720 });
  });

  it('prefers an exact device id over facing mode', () => {
    const video = buildConstraints({ deviceId: 'cam-a', facing: 'user' }).video as MediaTrackConstraints;
    expect(video.deviceId).toEqual({ exact: 'cam-a' });
    expect(video.facingMode).toBeUndefined();
  });

  it('falls back to facing mode when no device is pinned', () => {
    const video = buildConstraints({ facing: 'user' }).video as MediaTrackConstraints;
    expect(video.facingMode).toEqual({ ideal: 'user' });
  });

  it('omits both when neither is given', () => {
    const video = buildConstraints().video as MediaTrackConstraints;
    expect(video.deviceId).toBeUndefined();
    expect(video.facingMode).toBeUndefined();
  });
});

describe('flipFacing', () => {
  it('toggles between front and back', () => {
    expect(flipFacing('user')).toBe('environment');
    expect(flipFacing('environment')).toBe('user');
  });
});

describe('fitSize', () => {
  it('scales down while preserving the aspect ratio', () => {
    expect(fitSize(1920, 1080, 640, 640)).toEqual({ width: 640, height: 360 });
  });

  it('never scales up', () => {
    expect(fitSize(320, 240, 1920, 1080)).toEqual({ width: 320, height: 240 });
  });

  it('handles degenerate input', () => {
    expect(fitSize(0, 100, 640, 480)).toEqual({ width: 0, height: 0 });
  });
});

describe('deviceLabel', () => {
  it('uses the reported label', () => {
    expect(deviceLabel({ label: 'FaceTime HD', deviceId: 'a' }, 0, 'Camera')).toBe('FaceTime HD');
  });

  it('numbers unlabelled devices', () => {
    expect(deviceLabel({ label: '', deviceId: 'a' }, 1, 'Camera')).toBe('Camera 2');
    expect(deviceLabel({ deviceId: 'a' }, 0, 'カメラ')).toBe('カメラ 1');
  });
});
