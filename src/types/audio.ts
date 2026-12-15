export type ThemeMode = 'dark' | 'light';

export type FadeCurve = 'linear' | 'exp' | 's-curve';

export type ExportFormat = 'wav16' | 'wav24' | 'mp3';

export type ActiveTool = 'select' | 'slice' | 'fade';

export type ActiveModal = 'none' | 'pitchShift' | 'saturator' | 'multibandC4' | 'export' | 'autoSlice';

export interface Marker {
  id: string;
  timeSec: number;
  label: string;
  color?: string;
}

export interface SelectionRegion {
  startSec: number;
  endSec: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  fadeInCurve?: FadeCurve;
  fadeOutCurve?: FadeCurve;
}

export interface AudioBufferSnapshot {
  sampleRate: number;
  channels: Float32Array[]; // [left, right] or [mono]
  length: number;
  duration: number;
}

export interface HistorySnapshot {
  id: string;
  label: string;
  timestamp: number;
  buffer: AudioBufferSnapshot;
  markers: Marker[];
  selection: SelectionRegion | null;
}

export interface PitchShiftReferenceParams {
  enabled: boolean;
  note: string; // 'C1' .. 'C7', default 'A4'
  detuneCents: number; // -50 .. +50
  levelDb: number; // -96 .. 0
}

export interface PitchShiftParams {
  channelMode: 'stereo' | 'mono';
  fileMode: 'continuous' | 'selection';
  presetName: string;
  sourceBpm: number;
  targetBpm: number;
  gainDb: number; // -24 .. +24
  coarseSemitones: number; // -12 .. +12
  fineCents: number; // -100 .. +100
  ratio: number; // 0.500 .. 2.000
  crossfadeMs: number; // 1 .. 100
  minPitchHz: number; // 20 .. 500
  accuracy: number; // -50 (SOUND) .. +50 (RHYTHM)
  timeCorrection: boolean;
  bypass: boolean;
  targetScope: 'wholeFile' | 'selection';
  referencePitch: PitchShiftReferenceParams;
}

export type SaturatorShape =
  | 'Warm Tape'
  | 'Soft Tube'
  | 'Hard Valve'
  | 'Triode'
  | 'Transformer'
  | 'Clip'
  | 'Asymmetric';

export type SaturatorMeterSource = 'PRE' | 'DRV' | 'POST';
export type SaturatorOutputStage = 'LIM' | 'SAT' | 'OFF';

export interface SaturatorParams {
  bypass: boolean;
  saturation: number; // 0 .. 100
  shape: SaturatorShape;
  meterSource: SaturatorMeterSource;
  lowEnabled: boolean;
  lowWarmth: number; // 0 .. 100
  lowFreqHz: number; // 20 .. 500
  lowLevelDb: number; // -12 .. +12
  highEnabled: boolean;
  highSoftness: number; // 0 .. 100
  highFreqHz: number; // 1000 .. 16000
  highLevelDb: number; // -12 .. +12
  inputDb: number; // -24 .. +24
  inputLink: boolean;
  mixPercent: number; // 0 .. 100
  outputDb: number; // -24 .. +24
  outputLink: boolean;
  outputStage: SaturatorOutputStage;
}

export type C4BandId = 'low' | 'lmid' | 'hmid' | 'high';

export interface C4BandParams {
  id: C4BandId;
  label: string;
  solo: boolean;
  bypass: boolean;
  thresholdDb: number; // -48 .. +12
  gainDb: number; // -18 .. +18
  rangeDb: number; // -24 .. +12
  attackMs: number; // 0.5 .. 200
  releaseMs: number; // 5 .. 1500
}

export interface MultibandC4Params {
  bypass: boolean;
  crossovers: [number, number, number]; // [80, 3268, 11396]
  q: number; // 0.25 .. 2.0, default 0.50
  bands: Record<C4BandId, C4BandParams>;
  releaseMode: 'ARC' | 'MANUAL';
  behavior: 'ELECTRO' | 'OPTO';
  knee: 'SOFT' | 'HARD';
  outputDb: number; // -18 .. +18
  masterOffsets: {
    thresholdDb: number;
    gainDb: number;
    rangeDb: number;
    attackMs: number;
    releaseMs: number;
  };
}

export interface C4MeterTelemetry {
  bandGrDb: Record<C4BandId, number>;
  bandLevelDb: Record<C4BandId, number>;
  outputPeakL: number; // 0 .. 1.2
  outputPeakR: number; // 0 .. 1.2
  fftBins: Float32Array | null;
}

export type StemType = 'drums' | 'bass' | 'vocals' | 'other';

export interface StemTrack {
  id: StemType;
  label: string; // DRUMS | BASS | VOCALS | SAMPLES
  buffer: AudioBufferSnapshot | null;
  volume: number; // 0 .. 1.5
  solo: boolean;
  mute: boolean;
  levelL: number; // 0 .. 1
  levelR: number; // 0 .. 1
  peaks: number[]; // downsampled waveform preview peaks (-1..1 or 0..1)
}

export type StemEngineMode = 'htdemucs' | 'spectral-server' | 'browser-dsp';

export interface AudioState {
  theme: ThemeMode;
  fileName: string;
  bitDepth: 16 | 24;
  buffer: AudioBufferSnapshot | null;
  clipboard: AudioBufferSnapshot | null;
  markers: Marker[];
  selection: SelectionRegion | null;
  activeTool: ActiveTool;
  activeModal: ActiveModal;
  isPlaying: boolean;
  isLooping: boolean;
  playheadSec: number;
  bpm: number;
  timeSignature: string;
  zoom: number; // 1 = full buffer fits viewport
  scrollOffsetSec: number;
  autoSliceSensitivity: number; // 0 .. 100
  autoSliceMinMs: number; // 30 .. 500
  undoStack: HistorySnapshot[];
  redoStack: HistorySnapshot[];
  pitchShift: PitchShiftParams;
  pitchShiftCompareB: PitchShiftParams | null;
  saturator: SaturatorParams;
  multibandC4: MultibandC4Params;
  c4Telemetry: C4MeterTelemetry;
  stems: Record<StemType, StemTrack>;
  stemsStatus: 'idle' | 'separating' | 'ready' | 'error';
  stemsProgress: number; // 0 .. 100
  stemsEngine: StemEngineMode;
  stemsPlaying: boolean;
  stemsError: string | null;
  statusMessage: string;
}
