/**
 * Motion detection by frame differencing.
 *
 * The frame arrives already downscaled to a small grid, so a full compare is
 * a few hundred subtractions — cheap enough to run on every camera tile of a
 * phone without touching the video path.
 */

import { BaseAnalyzer, makeEvent, type GrayFrame } from './types';
import type { AnalysisEvent } from '../types';

export interface MotionOptions {
  /** Fraction of average pixel change that counts as motion. */
  threshold?: number;
  /** Per-pixel delta above which a cell is called "changed". */
  pixelDelta?: number;
  /** Ignore events until this many cells changed (kills sensor noise). */
  minCells?: number;
}

export class MotionDetector extends BaseAnalyzer {
  readonly name = 'motion';

  private readonly threshold: number;
  private readonly pixelDelta: number;
  private readonly minCells: number;

  constructor(options: MotionOptions = {}) {
    super();
    this.threshold = options.threshold ?? 0.045;
    this.pixelDelta = options.pixelDelta ?? 26;
    this.minCells = options.minCells ?? 4;
  }

  analyze(cameraId: string, frame: GrayFrame, at: number): AnalysisEvent[] {
    const previous = this.state.get(cameraId) as Uint8ClampedArray | undefined;
    const current = new Uint8ClampedArray(frame.data);
    this.state.set(cameraId, current);

    if (!previous || previous.length !== current.length || current.length === 0) {
      return [];
    }

    let total = 0;
    let changed = 0;
    for (let index = 0; index < current.length; index += 1) {
      const delta = Math.abs(current[index] - previous[index]);
      total += delta;
      if (delta > this.pixelDelta) changed += 1;
    }

    const score = total / (current.length * 255);
    if (score < this.threshold || changed < this.minCells) return [];

    return [
      makeEvent(cameraId, 'motion', score, at, {
        method: this.name,
        changedCells: changed,
        totalCells: current.length,
        region: describeRegion(previous, current, frame, this.pixelDelta),
      }),
    ];
  }
}

/** Rough bounding box of the changed area, as fractions of the frame. */
function describeRegion(
  previous: Uint8ClampedArray,
  current: Uint8ClampedArray,
  frame: GrayFrame,
  pixelDelta: number,
): { x: number; y: number; w: number; h: number } | null {
  let minX = frame.width;
  let minY = frame.height;
  let maxX = -1;
  let maxY = -1;
  for (let index = 0; index < current.length; index += 1) {
    if (Math.abs(current[index] - previous[index]) <= pixelDelta) continue;
    const x = index % frame.width;
    const y = Math.floor(index / frame.width);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (maxX < 0) return null;
  return {
    x: round3(minX / frame.width),
    y: round3(minY / frame.height),
    w: round3((maxX - minX + 1) / frame.width),
    h: round3((maxY - minY + 1) / frame.height),
  };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
