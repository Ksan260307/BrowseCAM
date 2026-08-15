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
export const DEFAULT_FPS = 8;
export const DEFAULT_QUALITY = 65;

export const MIN_FPS = 1;
export const MAX_FPS = 30;
export const MIN_QUALITY = 20;
export const MAX_QUALITY = 95;

export type Facing = 'user' | 'environment';

export function resolutionById(id: string): ResolutionPreset {
  return RESOLUTIONS.find((preset) => preset.id === id) ?? RESOLUTIONS[1];
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampFps(value: number, serverMax = MAX_FPS): number {
  return clamp(value, MIN_FPS, Math.min(MAX_FPS, Math.max(MIN_FPS, serverMax)));
}

export function clampQuality(value: number): number {
  return clamp(value, MIN_QUALITY, MAX_QUALITY);
}

/** Milliseconds between captures for a target frame rate. */
export function frameInterval(fps: number): number {
  return Math.round(1000 / clampFps(fps));
}

export interface ConstraintOptions {
  deviceId?: string | null;
  facing?: Facing;
  resolution?: string;
}

/** Build `getUserMedia` constraints. Audio is never requested. */
export function buildConstraints(options: ConstraintOptions = {}): MediaStreamConstraints {
  const preset = resolutionById(options.resolution ?? DEFAULT_RESOLUTION);
  const video: MediaTrackConstraints = {
    width: { ideal: preset.width },
    height: { ideal: preset.height },
  };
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

export function jpegQualityFraction(quality: number): number {
  return clampQuality(quality) / 100;
}

/** Human-readable label for a device, falling back to a numbered name. */
export function deviceLabel(device: { label?: string; deviceId: string }, index: number, fallback: string): string {
  const label = device.label?.trim();
  if (label) return label;
  return `${fallback} ${index + 1}`;
}
