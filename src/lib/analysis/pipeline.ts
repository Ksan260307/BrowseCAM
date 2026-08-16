/**
 * Sampling pipeline: turns `<video>` elements into grayscale frames and feeds
 * them to a detector at a fixed, modest rate.
 */

import { MotionDetector } from './motion';
import type { FrameAnalyzer, GrayFrame } from './types';
import type { AnalysisEvent } from '../types';

export type AnalysisMode = 'off' | 'motion';
export const ANALYSIS_MODES: AnalysisMode[] = ['off', 'motion'];

/** Analysis grid. Small on purpose: detail beyond this adds cost, not accuracy. */
export const GRID = 32;

export interface PipelineOptions {
  /** Seconds between analysed frames, per camera. */
  interval?: number;
  /** Seconds of silence enforced after an event, per camera. */
  cooldown?: number;
  now?: () => number;
}

export function buildAnalyzer(mode: AnalysisMode): FrameAnalyzer | null {
  if (mode === 'motion') return new MotionDetector();
  return null;
}

/**
 * Convert a video frame to a small grayscale buffer.
 *
 * Returns null until the element actually has pixels, which is the normal
 * state for the first few hundred milliseconds after a track arrives.
 */
export function grabGrayFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  grid = GRID,
): GrayFrame | null {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return null;

  canvas.width = grid;
  canvas.height = grid;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;

  try {
    context.drawImage(video, 0, 0, grid, grid);
    const image = context.getImageData(0, 0, grid, grid);
    const gray = new Uint8ClampedArray(grid * grid);
    for (let index = 0; index < gray.length; index += 1) {
      const offset = index * 4;
      // Rec. 601 luma: cheaper than a colour-space conversion and plenty here.
      gray[index] =
        (image.data[offset] * 77 + image.data[offset + 1] * 150 + image.data[offset + 2] * 29) >> 8;
    }
    return { width: grid, height: grid, data: gray };
  } catch {
    // A tainted canvas or a torn-down element: skip this round.
    return null;
  }
}

export class AnalysisPipeline {
  readonly interval: number;
  readonly cooldown: number;

  private readonly nowFn: () => number;
  private lastRun = new Map<string, number>();
  private lastEvent = new Map<string, number>();

  constructor(
    public analyzer: FrameAnalyzer | null,
    options: PipelineOptions = {},
  ) {
    this.interval = options.interval ?? 0.4;
    this.cooldown = options.cooldown ?? 3;
    this.nowFn = options.now ?? (() => Date.now() / 1000);
  }

  get enabled(): boolean {
    return this.analyzer !== null;
  }

  /** Analyse a frame if this camera is due. Returns the events to surface. */
  submit(cameraId: string, frame: GrayFrame, now = this.nowFn()): AnalysisEvent[] {
    if (!this.analyzer) return [];

    const previousRun = this.lastRun.get(cameraId);
    if (previousRun !== undefined && now - previousRun < this.interval) return [];
    this.lastRun.set(cameraId, now);

    let events: AnalysisEvent[];
    try {
      events = this.analyzer.analyze(cameraId, frame, now);
    } catch (error) {
      // A broken detector must never take the video down with it.
      console.error('[browsecam] analyzer failed', error);
      return [];
    }
    if (events.length === 0) return [];

    const previousEvent = this.lastEvent.get(cameraId);
    if (previousEvent !== undefined && now - previousEvent < this.cooldown) return [];
    this.lastEvent.set(cameraId, now);
    return events;
  }

  forget(cameraId: string): void {
    this.lastRun.delete(cameraId);
    this.lastEvent.delete(cameraId);
    this.analyzer?.forget(cameraId);
  }

  reset(): void {
    this.lastRun.clear();
    this.lastEvent.clear();
    this.analyzer?.reset();
  }

  describe(): { enabled: boolean; analyzer: string | null; interval: number; cooldown: number } {
    return {
      enabled: this.enabled,
      analyzer: this.analyzer?.name ?? null,
      interval: this.interval,
      cooldown: this.cooldown,
    };
  }
}
