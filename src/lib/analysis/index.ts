/** In-browser frame analysis (motion now, ML detectors later). */

export { MotionDetector, type MotionOptions } from './motion';
export {
  ANALYSIS_MODES,
  AnalysisPipeline,
  GRID,
  buildAnalyzer,
  grabGrayFrame,
  type AnalysisMode,
  type PipelineOptions,
} from './pipeline';
export { BaseAnalyzer, makeEvent, type FrameAnalyzer, type GrayFrame } from './types';
