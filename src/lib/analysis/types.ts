/**
 * Extension points for in-browser frame analysis.
 *
 * With no server in the picture, detection runs on the monitor. A detector
 * receives a downscaled grayscale frame, which is the shape every classic CV
 * algorithm wants and the shape a TensorFlow.js or ONNX model can be fed with
 * one reshape — so adding a real detector later does not disturb the plumbing.
 */

import type { AnalysisEvent } from '../types';

export interface GrayFrame {
  width: number;
  height: number;
  /** One byte per pixel, row major. */
  data: Uint8ClampedArray;
}

export interface FrameAnalyzer {
  readonly name: string;
  analyze(cameraId: string, frame: GrayFrame, at: number): AnalysisEvent[];
  forget(cameraId: string): void;
  reset(): void;
}

export abstract class BaseAnalyzer implements FrameAnalyzer {
  abstract readonly name: string;

  protected state = new Map<string, unknown>();

  abstract analyze(cameraId: string, frame: GrayFrame, at: number): AnalysisEvent[];

  forget(cameraId: string): void {
    this.state.delete(cameraId);
  }

  reset(): void {
    this.state.clear();
  }
}

export function makeEvent(
  cameraId: string,
  kind: string,
  score: number,
  at: number,
  detail: Record<string, unknown> = {},
): AnalysisEvent {
  return {
    cameraId,
    kind,
    score: Math.round(Math.min(1, Math.max(0, score)) * 10000) / 10000,
    at,
    detail,
  };
}
