import { create } from 'zustand';
import {
  ActiveModal,
  ActiveTool,
  AudioBufferSnapshot,
  AudioState,
  C4BandId,
  C4BandParams,
  C4MeterTelemetry,
  HistorySnapshot,
  Marker,
  MultibandC4Params,
  PitchShiftParams,
  SaturatorParams,
  SelectionRegion,
  StemEngineMode,
  StemTrack,
  StemType,
  ThemeMode,
} from '../types/audio';
import { generateDemoSample } from '../audio/demoSamples';

const MAX_UNDO_STEPS = 30;

export const DEFAULT_PITCH_SHIFT: PitchShiftParams = {
  channelMode: 'stereo',
  fileMode: 'continuous',
  presetName: '<factory default>',
  sourceBpm: 100.0,
  targetBpm: 100.0,
  gainDb: 0.0,
  coarseSemitones: 0,
  fineCents: 0,
  ratio: 1.0,
  crossfadeMs: 22,
  minPitchHz: 60,
  accuracy: 0,
  timeCorrection: true,
  bypass: false,
  targetScope: 'wholeFile',
  referencePitch: {
    enabled: false,
    note: 'A4',
    detuneCents: 0,
    levelDb: -18,
  },
};

export const DEFAULT_SATURATOR: SaturatorParams = {
  bypass: false,
  saturation: 38,
  shape: 'Warm Tape',
  meterSource: 'DRV',
  lowEnabled: true,
  lowWarmth: 24,
  lowFreqHz: 110,
  lowLevelDb: 1.2,
  highEnabled: true,
  highSoftness: 30,
  highFreqHz: 6800,
  highLevelDb: 0.5,
  inputDb: 0.0,
  inputLink: true,
  mixPercent: 100,
  outputDb: 0.0,
  outputLink: true,
  outputStage: 'LIM',
};

export const DEFAULT_MULTIBAND_C4: MultibandC4Params = {
  bypass: false,
  crossovers: [80, 3268, 11396],
  q: 0.5,
  bands: {
    low: {
      id: 'low',
      label: 'LOW',
      solo: false,
      bypass: false,
      thresholdDb: -16.0,
      gainDb: 2.4,
      rangeDb: -6.0,
      attackMs: 4.5,
      releaseMs: 65,
    },
    lmid: {
      id: 'lmid',
      label: 'L-MID',
      solo: false,
      bypass: false,
      thresholdDb: -14.0,
      gainDb: 1.0,
      rangeDb: -4.5,
      attackMs: 10.0,
      releaseMs: 20,
    },
    hmid: {
      id: 'hmid',
      label: 'H-MID',
      solo: false,
      bypass: false,
      thresholdDb: -15.5,
      gainDb: 1.5,
      rangeDb: -5.0,
      attackMs: 8.0,
      releaseMs: 12,
    },
    high: {
      id: 'high',
      label: 'HIGH',
      solo: false,
      bypass: false,
      thresholdDb: -18.0,
      gainDb: 3.2,
      rangeDb: -3.0,
      attackMs: 2.5,
      releaseMs: 108,
    },
  },
  releaseMode: 'ARC',
  behavior: 'ELECTRO',
  knee: 'SOFT',
  outputDb: 0.0,
  masterOffsets: {
    thresholdDb: 0,
    gainDb: 0,
    rangeDb: 0,
    attackMs: 0,
    releaseMs: 0,
  },
};

export const DEFAULT_C4_TELEMETRY: C4MeterTelemetry = {
  bandGrDb: { low: 0, lmid: 0, hmid: 0, high: 0 },
  bandLevelDb: { low: -18, lmid: -16, hmid: -17, high: -20 },
  outputPeakL: 0,
  outputPeakR: 0,
  fftBins: null,
};

function createEmptyStems(): Record<StemType, StemTrack> {
  return {
    drums: {
      id: 'drums',
      label: 'DRUMS',
      buffer: null,
      volume: 1.0,
      solo: false,
      mute: false,
      levelL: 0,
      levelR: 0,
      peaks: [],
    },
    bass: {
      id: 'bass',
      label: 'BASS',
      buffer: null,
      volume: 1.0,
      solo: false,
      mute: false,
      levelL: 0,
      levelR: 0,
      peaks: [],
    },
    vocals: {
      id: 'vocals',
      label: 'VOCALS',
      buffer: null,
      volume: 1.0,
      solo: false,
      mute: false,
      levelL: 0,
      levelR: 0,
      peaks: [],
    },
    other: {
      id: 'other',
      label: 'SAMPLES',
      buffer: null,
      volume: 1.0,
      solo: false,
      mute: false,
      levelL: 0,
      levelR: 0,
      peaks: [],
    },
  };
}

export interface EditorActions {
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  loadSampleBuffer: (
    fileName: string,
    buffer: AudioBufferSnapshot,
    options?: {
      bitDepth?: 16 | 24;
      bpm?: number;
      markers?: Marker[];
      selection?: SelectionRegion | null;
      resetHistory?: boolean;
      statusMessage?: string;
    }
  ) => void;
  commitBufferMutation: (
    label: string,
    buffer: AudioBufferSnapshot,
    markers?: Marker[],
    selection?: SelectionRegion | null
  ) => void;
  undo: () => void;
  redo: () => void;
  setMarkers: (markers: Marker[]) => void;
  addMarker: (timeSec: number, label?: string) => void;
  updateMarkerTime: (id: string, timeSec: number) => void;
  removeMarker: (id: string) => void;
  setSelection: (selection: SelectionRegion | null) => void;
  setClipboard: (clipboard: AudioBufferSnapshot | null) => void;
  setActiveTool: (tool: ActiveTool) => void;
  setActiveModal: (modal: ActiveModal) => void;
  setPlaying: (isPlaying: boolean) => void;
  setLooping: (isLooping: boolean) => void;
  setPlayheadSec: (sec: number) => void;
  setBpm: (bpm: number) => void;
  setZoom: (zoom: number) => void;
  setScrollOffsetSec: (sec: number) => void;
  setAutoSliceConfig: (sensitivity: number, minSliceMs: number) => void;
  updatePitchShift: (partial: Partial<PitchShiftParams>) => void;
  togglePitchShiftCompare: () => void;
  updateSaturator: (partial: Partial<SaturatorParams>) => void;
  updateMultibandC4: (partial: Partial<MultibandC4Params>) => void;
  updateC4Band: (bandId: C4BandId, partial: Partial<C4BandParams>) => void;
  setC4Telemetry: (telemetry: Partial<C4MeterTelemetry>) => void;
  setStemsStatus: (status: AudioState['stemsStatus'], progress?: number, error?: string | null) => void;
  setStemsEngine: (engine: StemEngineMode) => void;
  setStemsTracks: (tracks: Partial<Record<StemType, Partial<StemTrack>>>) => void;
  updateStemTrack: (id: StemType, partial: Partial<StemTrack>) => void;
  setStemsPlaying: (playing: boolean) => void;
  setStatusMessage: (msg: string) => void;
}

export type EditorStore = AudioState & EditorActions;

const initialDemo = generateDemoSample('lomka-100');

export const useEditorStore = create<EditorStore>((set, get) => ({
  theme: 'dark',
  fileName: initialDemo.meta.fileName,
  bitDepth: initialDemo.meta.bitDepth,
  buffer: initialDemo.buffer,
  clipboard: null,
  markers: initialDemo.markers,
  selection: initialDemo.selection,
  activeTool: 'select',
  activeModal: 'none',
  isPlaying: false,
  isLooping: true,
  playheadSec: 6.245,
  bpm: initialDemo.meta.bpm,
  timeSignature: '4/4',
  zoom: 1,
  scrollOffsetSec: 0,
  autoSliceSensitivity: 62,
  autoSliceMinMs: 140,
  undoStack: [],
  redoStack: [],
  pitchShift: { ...DEFAULT_PITCH_SHIFT, sourceBpm: initialDemo.meta.bpm, targetBpm: initialDemo.meta.bpm },
  pitchShiftCompareB: null,
  saturator: { ...DEFAULT_SATURATOR },
  multibandC4: structuredClone(DEFAULT_MULTIBAND_C4),
  c4Telemetry: { ...DEFAULT_C4_TELEMETRY },
  stems: createEmptyStems(),
  stemsStatus: 'idle',
  stemsProgress: 0,
  stemsEngine: 'htdemucs',
  stemsPlaying: false,
  stemsError: null,
  statusMessage: 'READY // LOMKA_BREAK_100BPM.WAV LOADED',

  setTheme: (theme) => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
    }
    set({ theme });
  },

  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', next);
    }
    set({ theme: next });
  },

  loadSampleBuffer: (fileName, buffer, options) => {
    const state = get();
    const bpm = options?.bpm ?? state.bpm;
    const markers = options?.markers ?? [];
    const selection = options?.selection ?? null;
    const resetHistory = options?.resetHistory ?? true;

    const nextUndo = resetHistory
      ? []
      : state.buffer
        ? [
            ...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)),
            {
              id: `hist-${Date.now()}`,
              label: 'Load Sample',
              timestamp: Date.now(),
              buffer: state.buffer,
              markers: state.markers,
              selection: state.selection,
            },
          ]
        : state.undoStack;

    set({
      fileName: fileName.toUpperCase(),
      bitDepth: options?.bitDepth ?? 24,
      buffer,
      markers,
      selection,
      bpm,
      playheadSec: 0,
      isPlaying: false,
      zoom: 1,
      scrollOffsetSec: 0,
      undoStack: nextUndo,
      redoStack: resetHistory ? [] : state.redoStack,
      pitchShift: {
        ...state.pitchShift,
        sourceBpm: bpm,
        targetBpm: bpm,
        ratio: 1.0,
      },
      stems: createEmptyStems(),
      stemsStatus: 'idle',
      stemsProgress: 0,
      stemsPlaying: false,
      statusMessage: options?.statusMessage ?? `LOADED // ${fileName.toUpperCase()}`,
    });
  },

  commitBufferMutation: (label, buffer, markers, selection) => {
    const state = get();
    if (!state.buffer) {
      set({ buffer, markers: markers ?? state.markers, selection: selection ?? state.selection });
      return;
    }

    const snapshot: HistorySnapshot = {
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      timestamp: Date.now(),
      buffer: state.buffer,
      markers: state.markers,
      selection: state.selection,
    };

    const nextMarkers = (markers ?? state.markers).filter((m) => m.timeSec >= 0 && m.timeSec <= buffer.duration);
    const nextSel =
      selection !== undefined
        ? selection
        : state.selection
          ? {
              ...state.selection,
              startSec: Math.max(0, Math.min(state.selection.startSec, buffer.duration)),
              endSec: Math.max(0, Math.min(state.selection.endSec, buffer.duration)),
            }
          : null;

    set({
      buffer,
      markers: nextMarkers,
      selection: nextSel && nextSel.endSec - nextSel.startSec > 0.002 ? nextSel : null,
      playheadSec: Math.min(state.playheadSec, buffer.duration),
      undoStack: [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), snapshot],
      redoStack: [],
      statusMessage: `APPLIED // ${label.toUpperCase()}`,
    });
  },

  undo: () => {
    const state = get();
    if (state.undoStack.length === 0 || !state.buffer) return;
    const prev = state.undoStack[state.undoStack.length - 1];
    const redoEntry: HistorySnapshot = {
      id: `redo-${Date.now()}`,
      label: prev.label,
      timestamp: Date.now(),
      buffer: state.buffer,
      markers: state.markers,
      selection: state.selection,
    };
    set({
      buffer: prev.buffer,
      markers: prev.markers,
      selection: prev.selection,
      playheadSec: Math.min(state.playheadSec, prev.buffer.duration),
      undoStack: state.undoStack.slice(0, -1),
      redoStack: [...state.redoStack.slice(-(MAX_UNDO_STEPS - 1)), redoEntry],
      statusMessage: `UNDO // ${prev.label.toUpperCase()}`,
    });
  },

  redo: () => {
    const state = get();
    if (state.redoStack.length === 0 || !state.buffer) return;
    const next = state.redoStack[state.redoStack.length - 1];
    const undoEntry: HistorySnapshot = {
      id: `undo-${Date.now()}`,
      label: next.label,
      timestamp: Date.now(),
      buffer: state.buffer,
      markers: state.markers,
      selection: state.selection,
    };
    set({
      buffer: next.buffer,
      markers: next.markers,
      selection: next.selection,
      playheadSec: Math.min(state.playheadSec, next.buffer.duration),
      undoStack: [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), undoEntry],
      redoStack: state.redoStack.slice(0, -1),
      statusMessage: `REDO // ${next.label.toUpperCase()}`,
    });
  },

  setMarkers: (markers) => set({ markers }),

  addMarker: (timeSec, label) => {
    const state = get();
    const duration = state.buffer?.duration ?? 0;
    const clamped = Math.max(0, Math.min(duration, timeSec));
    const sorted = [...state.markers];
    const nextIdx = sorted.length + 1;
    sorted.push({
      id: `slice-${Date.now()}-${nextIdx}`,
      timeSec: clamped,
      label: label ?? `SLICE ${String(nextIdx).padStart(2, '0')}`,
    });
    sorted.sort((a, b) => a.timeSec - b.timeSec);
    const renumbered = sorted.map((m, idx) => ({
      ...m,
      label: m.label.startsWith('SLICE ') ? `SLICE ${String(idx + 1).padStart(2, '0')}` : m.label,
    }));
    set({ markers: renumbered, statusMessage: `MARKER ADDED AT ${clamped.toFixed(3)}S` });
  },

  updateMarkerTime: (id, timeSec) => {
    const state = get();
    const duration = state.buffer?.duration ?? 0;
    const clamped = Math.max(0, Math.min(duration, timeSec));
    const next = state.markers
      .map((m) => (m.id === id ? { ...m, timeSec: clamped } : m))
      .sort((a, b) => a.timeSec - b.timeSec);
    set({ markers: next });
  },

  removeMarker: (id) => {
    set((state) => ({
      markers: state.markers.filter((m) => m.id !== id),
    }));
  },

  setSelection: (selection) => set({ selection }),
  setClipboard: (clipboard) => set({ clipboard }),
  setActiveTool: (activeTool) => set({ activeTool }),
  setActiveModal: (activeModal) => set({ activeModal }),
  setPlaying: (isPlaying) => set({ isPlaying }),
  setLooping: (isLooping) => set({ isLooping }),
  setPlayheadSec: (playheadSec) => set({ playheadSec }),
  setBpm: (bpm) => {
    const safeBpm = Math.max(30, Math.min(300, Number(bpm.toFixed(2))));
    set((state) => ({
      bpm: safeBpm,
      pitchShift: {
        ...state.pitchShift,
        sourceBpm: safeBpm,
      },
    }));
  },
  setZoom: (zoom) => set({ zoom: Math.max(1, Math.min(32, zoom)) }),
  setScrollOffsetSec: (scrollOffsetSec) => set({ scrollOffsetSec: Math.max(0, scrollOffsetSec) }),
  setAutoSliceConfig: (autoSliceSensitivity, autoSliceMinMs) =>
    set({ autoSliceSensitivity, autoSliceMinMs }),

  updatePitchShift: (partial) =>
    set((state) => ({
      pitchShift: {
        ...state.pitchShift,
        ...partial,
        referencePitch: partial.referencePitch
          ? { ...state.pitchShift.referencePitch, ...partial.referencePitch }
          : state.pitchShift.referencePitch,
      },
    })),

  togglePitchShiftCompare: () => {
    const state = get();
    if (!state.pitchShiftCompareB) {
      set({
        pitchShiftCompareB: { ...state.pitchShift },
        pitchShift: {
          ...DEFAULT_PITCH_SHIFT,
          sourceBpm: state.bpm,
          targetBpm: state.bpm,
        },
        statusMessage: 'PITCH SHIFT // COMPARE B (FACTORY)',
      });
    } else {
      set({
        pitchShift: state.pitchShiftCompareB,
        pitchShiftCompareB: null,
        statusMessage: 'PITCH SHIFT // COMPARE A (EDITED)',
      });
    }
  },

  updateSaturator: (partial) =>
    set((state) => ({
      saturator: { ...state.saturator, ...partial },
    })),

  updateMultibandC4: (partial) =>
    set((state) => ({
      multibandC4: {
        ...state.multibandC4,
        ...partial,
        masterOffsets: partial.masterOffsets
          ? { ...state.multibandC4.masterOffsets, ...partial.masterOffsets }
          : state.multibandC4.masterOffsets,
      },
    })),

  updateC4Band: (bandId, partial) =>
    set((state) => ({
      multibandC4: {
        ...state.multibandC4,
        bands: {
          ...state.multibandC4.bands,
          [bandId]: {
            ...state.multibandC4.bands[bandId],
            ...partial,
          },
        },
      },
    })),

  setC4Telemetry: (telemetry) =>
    set((state) => ({
      c4Telemetry: {
        ...state.c4Telemetry,
        ...telemetry,
      },
    })),

  setStemsStatus: (stemsStatus, progress, stemsError = null) =>
    set((state) => ({
      stemsStatus,
      stemsProgress: progress !== undefined ? progress : state.stemsProgress,
      stemsError,
    })),

  setStemsEngine: (stemsEngine) => set({ stemsEngine }),

  setStemsTracks: (tracks) =>
    set((state) => {
      const next = { ...state.stems };
      (Object.keys(tracks) as StemType[]).forEach((k) => {
        if (tracks[k]) {
          next[k] = { ...next[k], ...tracks[k] };
        }
      });
      return { stems: next };
    }),

  updateStemTrack: (id, partial) =>
    set((state) => ({
      stems: {
        ...state.stems,
        [id]: { ...state.stems[id], ...partial },
      },
    })),

  setStemsPlaying: (stemsPlaying) => set({ stemsPlaying }),
  setStatusMessage: (statusMessage) => set({ statusMessage }),
}));
