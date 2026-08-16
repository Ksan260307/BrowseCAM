/** Pure helpers for camera capture settings (no DOM access). */

export interface ResolutionPreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

export const RESOLUTIONS: ResolutionPreset[] = [
  { id: 'qvga', label: '320p', width: 426, height: 320 },
  { id: 'vga', label: '480p', width: 640, height: 480 },
  { id: 'hd', label: '720p', width: 1280, height: 720 },
  { id: 'fhd', label: '1080p', width: 1920, height: 1080 },
];

export const DEFAULT_RESOLUTION = 'vga';
export const DEFAULT_FPS = 15;
export const DEFAULT_QUALITY = 60;

export const MIN_FPS = 1;
export const MAX_FPS = 30;
export const MIN_QUALITY = 10;
export const MAX_QUALITY = 100;

export type Facing = 'user' | 'environment';

export function resolutionById(id: string): ResolutionPreset {
  return RESOLUTIONS.find((preset) => preset.id === id) ?? RESOLUTIONS[1];
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampFps(value: number): number {
  return clamp(value, MIN_FPS, MAX_FPS);
}

export function clampQuality(value: number): number {
  return clamp(value, MIN_QUALITY, MAX_QUALITY);
}

export interface ConstraintOptions {
  deviceId?: string | null;
  facing?: Facing;
  resolution?: string;
  frameRate?: number;
}

/** Build `getUserMedia` constraints. Audio is never requested. */
export function buildConstraints(options: ConstraintOptions = {}): MediaStreamConstraints {
  const preset = resolutionById(options.resolution ?? DEFAULT_RESOLUTION);
  const video: MediaTrackConstraints = {
    width: { ideal: preset.width },
    height: { ideal: preset.height },
  };
  if (options.frameRate) {
    video.frameRate = { ideal: clampFps(options.frameRate) };
  }
  if (options.deviceId) {
    // An exact device id wins; facingMode would fight it.
    video.deviceId = { exact: options.deviceId };
  } else if (options.facing) {
    video.facingMode = { ideal: options.facing };
  }
  return { video, audio: false };
}

export function flipFacing(current: Facing): Facing {
  return current === 'user' ? 'environment' : 'user';
}

/**
 * Map the quality slider onto a sender bitrate cap.
 *
 * WebRTC has no "JPEG quality" knob; the equivalent lever is the encoder's
 * bitrate ceiling, scaled by how many pixels the preset actually carries.
 */
export function qualityToBitrate(quality: number, resolution: string = DEFAULT_RESOLUTION): number {
  const preset = resolutionById(resolution);
  const pixels = preset.width * preset.height;
  const perPixel = 0.12; // bits per pixel per frame at full quality
  const ceiling = pixels * perPixel * 30;
  return Math.round((ceiling * clampQuality(quality)) / 100);
}

/** Scale a source frame into a target box, preserving aspect ratio. */
export function fitSize(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  if (sourceWidth <= 0 || sourceHeight <= 0) return { width: 0, height: 0 };
  const scale = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight, 1);
  return {
    width: Math.round(sourceWidth * scale),
    height: Math.round(sourceHeight * scale),
  };
}

/** Human-readable label for a device, falling back to a numbered name. */
export function deviceLabel(device: { label?: string; deviceId: string }, index: number, fallback: string): string {
  const label = device.label?.trim();
  if (label) return label;
  return `${fallback} ${index + 1}`;
}
