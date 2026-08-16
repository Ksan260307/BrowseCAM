import { describe, expect, it, vi } from 'vitest';

import {
  ANALYSIS_MODES,
  AnalysisPipeline,
  BaseAnalyzer,
  GRID,
  MotionDetector,
  buildAnalyzer,
  grabGrayFrame,
  makeEvent,
  type GrayFrame,
} from '../src/lib/analysis';
import { grayFrame } from './helpers';

describe('makeEvent', () => {
  it('clamps and rounds the score', () => {
    expect(makeEvent('cam', 'motion', 2, 5).score).toBe(1);
    expect(makeEvent('cam', 'motion', -1, 5).score).toBe(0);
    expect(makeEvent('cam', 'motion', 0.123456, 5).score).toBe(0.1235);
  });

  it('carries the camera, kind and detail through', () => {
    expect(makeEvent('cam', 'motion', 0.5, 9, { a: 1 })).toEqual({
      cameraId: 'cam',
      kind: 'motion',
      score: 0.5,
      at: 9,
      detail: { a: 1 },
    });
  });
});

describe('MotionDetector', () => {
  it('says nothing about the first frame it sees', () => {
    expect(new MotionDetector().analyze('cam', grayFrame(100), 0)).toEqual([]);
  });

  it('ignores a still scene', () => {
    const detector = new MotionDetector();
    detector.analyze('cam', grayFrame(100), 0);
    expect(detector.analyze('cam', grayFrame(100), 1)).toEqual([]);
  });

  it('flags a changed scene', () => {
    const detector = new MotionDetector();
    detector.analyze('cam', grayFrame(20), 0);
    const events = detector.analyze('cam', grayFrame(220), 1);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('motion');
    expect(events[0].detail.method).toBe('motion');
    expect(events[0].detail.totalCells).toBe(GRID * GRID);
  });

  it('ignores sensor noise below the threshold', () => {
    const detector = new MotionDetector();
    detector.analyze('cam', grayFrame(100), 0);
    expect(detector.analyze('cam', grayFrame(102), 1)).toEqual([]);
  });

  it('ignores a change too small to be an object', () => {
    const detector = new MotionDetector({ threshold: 0, minCells: 50 });
    detector.analyze('cam', grayFrame(100), 0);
    expect(detector.analyze('cam', grayFrame(100, { size: 2, level: 255 }), 1)).toEqual([]);
  });

  it('reports where the change happened', () => {
    const detector = new MotionDetector({ threshold: 0.001, minCells: 1 });
    detector.analyze('cam', grayFrame(0), 0);
    const events = detector.analyze('cam', grayFrame(0, { size: 16, level: 255 }), 1);
    const region = events[0].detail.region as { x: number; y: number; w: number; h: number };
    expect(region).toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 });
  });

  it('tracks each camera separately', () => {
    const detector = new MotionDetector();
    detector.analyze('a', grayFrame(20), 0);
    detector.analyze('b', grayFrame(200), 0);
    expect(detector.analyze('a', grayFrame(20), 1)).toEqual([]);
    expect(detector.analyze('b', grayFrame(20), 1)).toHaveLength(1);
  });

  it('forgets a camera on request', () => {
    const detector = new MotionDetector();
    detector.analyze('cam', grayFrame(20), 0);
    detector.forget('cam');
    expect(detector.analyze('cam', grayFrame(220), 1)).toEqual([]);
  });

  it('resets every camera', () => {
    const detector = new MotionDetector();
    detector.analyze('a', grayFrame(20), 0);
    detector.reset();
    expect(detector.analyze('a', grayFrame(220), 1)).toEqual([]);
  });

  it('ignores a frame of a different size', () => {
    const detector = new MotionDetector();
    detector.analyze('cam', grayFrame(20), 0);
    const odd: GrayFrame = { width: 8, height: 8, data: new Uint8ClampedArray(64).fill(220) };
    expect(detector.analyze('cam', odd, 1)).toEqual([]);
  });
});

describe('buildAnalyzer', () => {
  it('returns nothing when analysis is off', () => {
    expect(buildAnalyzer('off')).toBeNull();
  });

  it('builds the motion detector', () => {
    expect(buildAnalyzer('motion')).toBeInstanceOf(MotionDetector);
  });

  it('exposes the available modes', () => {
    expect(ANALYSIS_MODES).toEqual(['off', 'motion']);
  });
});

describe('AnalysisPipeline', () => {
  it('does nothing when disabled', () => {
    const pipeline = new AnalysisPipeline(null);
    expect(pipeline.enabled).toBe(false);
    expect(pipeline.submit('cam', grayFrame(100))).toEqual([]);
    expect(pipeline.describe().analyzer).toBeNull();
  });

  it('throttles by interval', () => {
    const pipeline = new AnalysisPipeline(new MotionDetector(), { interval: 1, cooldown: 0 });
    pipeline.submit('cam', grayFrame(20), 0);
    expect(pipeline.submit('cam', grayFrame(220), 0.5)).toEqual([]);
    expect(pipeline.submit('cam', grayFrame(220), 1.5)).toHaveLength(1);
  });

  it('enforces a cooldown after an event', () => {
    const pipeline = new AnalysisPipeline(new MotionDetector(), { interval: 0, cooldown: 10 });
    pipeline.submit('cam', grayFrame(20), 0);
    expect(pipeline.submit('cam', grayFrame(220), 1)).toHaveLength(1);
    expect(pipeline.submit('cam', grayFrame(20), 2)).toEqual([]);
  });

  it('throttles each camera independently', () => {
    const pipeline = new AnalysisPipeline(new MotionDetector(), { interval: 1, cooldown: 0 });
    pipeline.submit('a', grayFrame(20), 0);
    pipeline.submit('b', grayFrame(20), 0);
    expect(pipeline.submit('a', grayFrame(220), 1.5)).toHaveLength(1);
    expect(pipeline.submit('b', grayFrame(220), 1.5)).toHaveLength(1);
  });

  it('forgets a camera cleanly', () => {
    const pipeline = new AnalysisPipeline(new MotionDetector(), { interval: 1, cooldown: 0 });
    pipeline.submit('cam', grayFrame(20), 0);
    pipeline.forget('cam');
    expect(pipeline.submit('cam', grayFrame(220), 0.1)).toEqual([]);
  });

  it('resets everything', () => {
    const pipeline = new AnalysisPipeline(new MotionDetector(), { interval: 1, cooldown: 0 });
    pipeline.submit('cam', grayFrame(20), 0);
    pipeline.reset();
    expect(pipeline.submit('cam', grayFrame(220), 0.1)).toEqual([]);
  });

  it('survives a detector that throws', () => {
    class Exploding extends BaseAnalyzer {
      readonly name = 'boom';
      analyze(): never {
        throw new Error('detector crashed');
      }
    }
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const pipeline = new AnalysisPipeline(new Exploding(), { interval: 0 });
    expect(pipeline.submit('cam', grayFrame(100))).toEqual([]);
  });

  it('describes itself', () => {
    const pipeline = new AnalysisPipeline(new MotionDetector(), { interval: 0.25, cooldown: 2 });
    expect(pipeline.describe()).toEqual({ enabled: true, analyzer: 'motion', interval: 0.25, cooldown: 2 });
  });

  it('uses its own clock when none is given', () => {
    const pipeline = new AnalysisPipeline(new MotionDetector(), { now: () => 42 });
    expect(pipeline.submit('cam', grayFrame(100))).toEqual([]);
  });
});

describe('grabGrayFrame', () => {
  function fakeVideo(width: number, height: number): HTMLVideoElement {
    return { videoWidth: width, videoHeight: height } as HTMLVideoElement;
  }

  function fakeCanvas(pixels?: Uint8ClampedArray): HTMLCanvasElement {
    const data = pixels ?? new Uint8ClampedArray(GRID * GRID * 4).fill(128);
    return {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: vi.fn(),
        getImageData: () => ({ data }),
      }),
    } as unknown as HTMLCanvasElement;
  }

  it('returns null before the video has pixels', () => {
    expect(grabGrayFrame(fakeVideo(0, 0), fakeCanvas())).toBeNull();
  });

  it('produces a grid-sized grayscale buffer', () => {
    const frame = grabGrayFrame(fakeVideo(640, 480), fakeCanvas());
    expect(frame?.width).toBe(GRID);
    expect(frame?.data).toHaveLength(GRID * GRID);
  });

  it('converts colour to luma', () => {
    const pixels = new Uint8ClampedArray(GRID * GRID * 4);
    for (let index = 0; index < GRID * GRID; index += 1) {
      pixels[index * 4] = 255; // pure red
      pixels[index * 4 + 3] = 255;
    }
    const frame = grabGrayFrame(fakeVideo(64, 64), fakeCanvas(pixels));
    // Red weighs 77/256 of the luma, so a pure red frame lands near 76.
    expect(frame?.data[0]).toBe(76);
  });

  it('returns null when the canvas gives no context', () => {
    const canvas = { width: 0, height: 0, getContext: () => null } as unknown as HTMLCanvasElement;
    expect(grabGrayFrame(fakeVideo(640, 480), canvas)).toBeNull();
  });

  it('returns null when reading the canvas throws', () => {
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: () => {
          throw new Error('tainted');
        },
        getImageData: vi.fn(),
      }),
    } as unknown as HTMLCanvasElement;
    expect(grabGrayFrame(fakeVideo(640, 480), canvas)).toBeNull();
  });
});
