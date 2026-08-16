/**
 * Drive the analysis pipeline from the monitor's video elements.
 *
 * Sampling is deliberately decoupled from rendering: a hidden 32x32 canvas is
 * read on a timer, so detection cost stays flat no matter how many pixels the
 * tiles are actually showing.
 */

import { useEffect, useRef } from 'react';

import { grabGrayFrame, type AnalysisPipeline } from '../lib/analysis';
import type { AnalysisEvent } from '../lib/types';

export const SAMPLE_INTERVAL_MS = 400;

export interface MotionWatchOptions {
  pipeline: AnalysisPipeline;
  /** Live map of camera id to its rendered `<video>` element. */
  videos: React.MutableRefObject<Map<string, HTMLVideoElement>>;
  onEvents: (events: AnalysisEvent[]) => void;
  enabled?: boolean;
  intervalMs?: number;
}

export function useMotionWatch(options: MotionWatchOptions): void {
  const { pipeline, videos, onEvents, enabled = true, intervalMs = SAMPLE_INTERVAL_MS } = options;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const emitRef = useRef(onEvents);
  emitRef.current = onEvents;

  useEffect(() => {
    if (!enabled || !pipeline.enabled) return;
    const canvas = (canvasRef.current ??= document.createElement('canvas'));

    const timer = setInterval(() => {
      for (const [cameraId, video] of videos.current) {
        if (!video || video.readyState < 2) continue;
        const frame = grabGrayFrame(video, canvas);
        if (!frame) continue;
        const events = pipeline.submit(cameraId, frame);
        if (events.length > 0) emitRef.current(events);
      }
    }, intervalMs);

    return () => clearInterval(timer);
  }, [enabled, intervalMs, pipeline, videos]);
}
