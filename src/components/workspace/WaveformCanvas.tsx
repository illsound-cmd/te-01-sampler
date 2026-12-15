import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import type {
  ActiveTool,
  AudioBufferSnapshot,
  FadeCurve,
  Marker,
  SelectionRegion,
  ThemeMode,
} from '../../types/audio';
import { DEMO_SAMPLES, generateDemoSample } from '../../audio/demoSamples';
import { useEditorStore } from '../../store/useEditorStore';
import { FloatingBar } from './FloatingBar';

export interface WaveformCanvasProps {
  buffer?: AudioBufferSnapshot | null;
  markers?: Marker[];
  selection?: SelectionRegion | null;
  playheadSec?: number;
  isPlaying?: boolean;
  activeTool?: ActiveTool;
  zoom?: number;
  scrollOffsetSec?: number;
  theme?: ThemeMode;
  selectedSampleId?: string;
  fileName?: string;
  onSelectDemoSample?: (sampleId: string) => void;
  onSeek?: (timeSec: number) => void;
  onChangeSelection?: (selection: SelectionRegion | null) => void;
  onAddMarker?: (timeSec: number) => void;
  onUpdateMarkerTime?: (id: string, timeSec: number) => void;
  onRemoveMarker?: (id: string) => void;
  onZoomChange?: (zoom: number, scrollOffsetSec: number) => void;
  onScrollChange?: (scrollOffsetSec: number) => void;
  onDropAudioFile?: (file: File) => void;
  onImportClick?: () => void;
  onSplit?: () => void;
  onCut?: () => void;
  onDelete?: () => void;
  onFadeIn?: () => void;
  onFadeOut?: () => void;
  onSilence?: () => void;
  onExportSlice?: () => void;
  onOpenPitchShift?: () => void;
  onOpenSaturator?: () => void;
  onOpenMultiband?: () => void;
}

interface PeakPyramidLevel {
  blockSize: number;
  minL: Float32Array;
  maxL: Float32Array;
  minR: Float32Array;
  maxR: Float32Array;
}

interface PeakMipmap {
  lvl64: PeakPyramidLevel;
  lvl1024: PeakPyramidLevel;
}

const mipmapCache = new WeakMap<AudioBufferSnapshot, PeakMipmap>();

function buildLevel(
  left: Float32Array,
  right: Float32Array,
  length: number,
  blockSize: number
): PeakPyramidLevel {
  const buckets = Math.max(1, Math.ceil(length / blockSize));
  const minL = new Float32Array(buckets);
  const maxL = new Float32Array(buckets);
  const minR = new Float32Array(buckets);
  const maxR = new Float32Array(buckets);

  for (let b = 0; b < buckets; b++) {
    const start = b * blockSize;
    const end = Math.min(length, start + blockSize);
    let loL = 1;
    let hiL = -1;
    let loR = 1;
    let hiR = -1;
    for (let i = start; i < end; i++) {
      const vl = left[i];
      const vr = right[i];
      if (vl < loL) loL = vl;
      if (vl > hiL) hiL = vl;
      if (vr < loR) loR = vr;
      if (vr > hiR) hiR = vr;
    }
    minL[b] = loL;
    maxL[b] = hiL;
    minR[b] = loR;
    maxR[b] = hiR;
  }

  return { blockSize, minL, maxL, minR, maxR };
}

function getPeakMipmap(buffer: AudioBufferSnapshot): PeakMipmap {
  const cached = mipmapCache.get(buffer);
  if (cached) return cached;
  const left = buffer.channels[0] ?? new Float32Array(0);
  const right = buffer.channels[1] ?? left;
  const mipmap: PeakMipmap = {
    lvl64: buildLevel(left, right, buffer.length, 64),
    lvl1024: buildLevel(left, right, buffer.length, 1024),
  };
  mipmapCache.set(buffer, mipmap);
  return mipmap;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function formatRulerTick(sec: number, showDecimals: boolean): string {
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  const s = Math.floor(sec);
  const cs = Math.round((sec - s) * 100) % 100;
  if (!showDecimals && cs === 0) {
    return `${String(s).padStart(2, '0')}:00`;
  }
  return `${String(s).padStart(2, '0')}:${String(cs).padStart(2, '0')}`;
}

function pickTickStep(visibleSec: number, widthPx: number): number {
  const candidates = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
  const minPxPerTick = 88;
  for (const step of candidates) {
    const px = (step / Math.max(0.001, visibleSec)) * widthPx;
    if (px >= minPxPerTick) return step;
  }
  return 60;
}

function evaluateFadeInGain(u: number, curve: FadeCurve = 'linear'): number {
  const t = clamp(u, 0, 1);
  if (curve === 'exp') return t * t;
  if (curve === 's-curve') return 0.5 - 0.5 * Math.cos(Math.PI * t);
  return t;
}

function evaluateFadeOutGain(u: number, curve: FadeCurve = 'linear'): number {
  const t = clamp(u, 0, 1);
  if (curve === 'exp') return (1 - t) * (1 - t);
  if (curve === 's-curve') return 0.5 + 0.5 * Math.cos(Math.PI * t);
  return 1 - t;
}

function nextFadeCurve(cur: FadeCurve = 'linear'): FadeCurve {
  if (cur === 'linear') return 'exp';
  if (cur === 'exp') return 's-curve';
  return 'linear';
}

const RULER_HEIGHT = 24;
const SLICE_BADGE_Y = RULER_HEIGHT + 36;
const SLICE_BADGE_H = 15;
const SLICE_BADGE_W = 54;

interface ThemePalette {
  inset: string;
  ruler: string;
  grid: string;
  waveFill: string;
  waveCenter: string;
  border: string;
  textMuted: string;
  textSecondary: string;
  orange: string;
  orangeTint: string;
  fadeShade: string;
}

const FALLBACK_PALETTES: Record<ThemeMode, ThemePalette> = {
  dark: {
    inset: '#0B0B0B',
    ruler: '#111111',
    grid: '#1E1E1E',
    waveFill: '#E3E3DE',
    waveCenter: '#242424',
    border: '#282828',
    textMuted: '#72726D',
    textSecondary: '#A6A6A0',
    orange: '#FF5500',
    orangeTint: 'rgba(255, 85, 0, 0.22)',
    fadeShade: 'rgba(0, 0, 0, 0.48)',
  },
  light: {
    inset: '#E8E8E4',
    ruler: '#EBEBE7',
    grid: '#D7D7D0',
    waveFill: '#1D1D1B',
    waveCenter: '#D0D0C9',
    border: '#CCCCC6',
    textMuted: '#707069',
    textSecondary: '#484843',
    orange: '#FF5500',
    orangeTint: 'rgba(255, 85, 0, 0.16)',
    fadeShade: 'rgba(244, 244, 242, 0.55)',
  },
};

function readThemePalette(theme: ThemeMode): ThemePalette {
  const fb = FALLBACK_PALETTES[theme];
  if (typeof window === 'undefined') return fb;
  const domTheme = document.documentElement.getAttribute('data-theme');
  if (domTheme && domTheme !== theme) return fb;
  const s = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => s.getPropertyValue(name).trim() || fallback;
  return {
    inset: v('--te-bg-inset', fb.inset),
    ruler: v('--te-ruler-bg', fb.ruler),
    grid: v('--te-grid-line', fb.grid),
    waveFill: v('--te-wave-fill', fb.waveFill),
    waveCenter: v('--te-wave-center', fb.waveCenter),
    border: v('--te-border', fb.border),
    textMuted: v('--te-text-muted', fb.textMuted),
    textSecondary: v('--te-text-secondary', fb.textSecondary),
    orange: v('--te-accent-orange', fb.orange),
    orangeTint: v('--te-accent-orange-tint', fb.orangeTint),
    fadeShade: fb.fadeShade,
  };
}

type DragInteraction =
  | { kind: 'none' }
  | { kind: 'scrub' }
  | { kind: 'select'; anchorSec: number; startX: number; moved: boolean }
  | { kind: 'selLeft'; origEndSec: number; minFadeOut: number }
  | { kind: 'selRight'; origStartSec: number; minFadeIn: number }
  | { kind: 'fadeIn' }
  | { kind: 'fadeOut' }
  | { kind: 'marker'; markerId: string; offsetSec: number };

export function WaveformCanvas(props: WaveformCanvasProps) {
  const store = useEditorStore();

  const buffer = props.buffer !== undefined ? props.buffer : store.buffer;
  const markers = props.markers ?? store.markers;
  const selection = props.selection !== undefined ? props.selection : store.selection;
  const playheadSec = props.playheadSec ?? store.playheadSec;
  const activeTool = props.activeTool ?? store.activeTool;
  const zoom = props.zoom ?? store.zoom;
  const scrollOffsetSec = props.scrollOffsetSec ?? store.scrollOffsetSec;
  const theme = props.theme ?? store.theme;
  const fileName = props.fileName ?? store.fileName;

  const onSeek = props.onSeek ?? store.setPlayheadSec;
  const onChangeSelection = props.onChangeSelection ?? store.setSelection;
  const onAddMarker = props.onAddMarker ?? ((t: number) => store.addMarker(t));
  const onUpdateMarkerTime = props.onUpdateMarkerTime ?? store.updateMarkerTime;
  const onRemoveMarker = props.onRemoveMarker ?? store.removeMarker;

  const handleZoomAndScroll = useCallback(
    (nextZoom: number, nextScroll: number) => {
      if (props.onZoomChange) {
        props.onZoomChange(nextZoom, nextScroll);
      } else {
        store.setZoom(nextZoom);
        store.setScrollOffsetSec(nextScroll);
      }
    },
    [props.onZoomChange, store]
  );

  const handleScrollOnly = useCallback(
    (nextScroll: number) => {
      if (props.onScrollChange) {
        props.onScrollChange(nextScroll);
      } else {
        store.setScrollOffsetSec(nextScroll);
      }
    },
    [props.onScrollChange, store]
  );

  const duration = buffer?.duration ?? 0;
  const safeZoom = Math.max(1, Math.min(32, zoom));
  const visibleDur = duration > 0 ? duration / safeZoom : 0;
  const maxScroll = Math.max(0, duration - visibleDur);
  const viewStart = clamp(scrollOffsetSec, 0, maxScroll);
  const viewEnd = viewStart + visibleDur;

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [stageSize, setStageSize] = useState({ width: 960, height: 320 });
  const [cursorStyle, setCursorStyle] = useState<string>('crosshair');
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [dragHudText, setDragHudText] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const dragDepthRef = useRef(0);
  const interactionRef = useRef<DragInteraction>({ kind: 'none' });

  const latestRef = useRef({
    buffer,
    duration,
    viewStart,
    viewEnd,
    visibleDur,
    safeZoom,
    markers,
    selection,
    activeTool,
    stageSize,
    onSeek,
    onChangeSelection,
    onAddMarker,
    onUpdateMarkerTime,
    handleZoomAndScroll,
    handleScrollOnly,
  });
  latestRef.current = {
    buffer,
    duration,
    viewStart,
    viewEnd,
    visibleDur,
    safeZoom,
    markers,
    selection,
    activeTool,
    stageSize,
    onSeek,
    onChangeSelection,
    onAddMarker,
    onUpdateMarkerTime,
    handleZoomAndScroll,
    handleScrollOnly,
  };

  // Keep stage pixel dimensions synced via ResizeObserver
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: Math.floor(rect.width), height: Math.floor(rect.height) });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const timeToX = useCallback(
    (t: number): number => {
      if (visibleDur <= 0 || stageSize.width <= 0) return 0;
      return ((t - viewStart) / visibleDur) * stageSize.width;
    },
    [visibleDur, viewStart, stageSize.width]
  );

  const xToTime = useCallback(
    (x: number): number => {
      const { viewStart: vs, visibleDur: vd, duration: dur, stageSize: sz } = latestRef.current;
      if (vd <= 0 || sz.width <= 0) return 0;
      return clamp(vs + (x / sz.width) * vd, 0, dur);
    },
    []
  );

  // Non-passive wheel listener for smooth zoom around pointer & horizontal pan
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      const {
        duration: dur,
        viewStart: vs,
        visibleDur: vd,
        safeZoom: z,
        stageSize: sz,
        handleZoomAndScroll: setZS,
        handleScrollOnly: setS,
      } = latestRef.current;
      if (dur <= 0 || sz.width <= 0) return;

      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const px = clamp(e.clientX - rect.left, 0, sz.width);

      // Horizontal pan via Shift+Wheel or trackpad horizontal swipe
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const panSec = (delta / sz.width) * vd * 0.65;
        const nextScroll = clamp(vs + panSec, 0, Math.max(0, dur - vd));
        setS(nextScroll);
        return;
      }

      // Zoom anchored at cursor time
      const pointerFrac = px / sz.width;
      const pointerTime = vs + pointerFrac * vd;
      const zoomFactor = Math.exp(-e.deltaY * 0.0018);
      const nextZoom = clamp(z * zoomFactor, 1, 32);
      const nextVis = dur / nextZoom;
      const nextScroll = clamp(pointerTime - pointerFrac * nextVis, 0, Math.max(0, dur - nextVis));
      setZS(nextZoom, nextScroll);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const palette = useMemo(() => readThemePalette(theme), [theme]);

  // 60fps HiDPI canvas rendering
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = stageSize;
    if (width <= 0 || height <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Background fill
    ctx.fillStyle = palette.inset;
    ctx.fillRect(0, 0, width, height);

    // 2. Ruler background
    ctx.fillStyle = palette.ruler;
    ctx.fillRect(0, 0, width, RULER_HEIGHT);

    const waveTop = RULER_HEIGHT + 1;
    const waveHeight = Math.max(40, height - waveTop);
    const laneHeight = waveHeight / 2;
    const centerL = waveTop + laneHeight * 0.5;
    const centerR = waveTop + laneHeight * 1.5;
    const waveBottom = height;

    // 3. Vertical grid lines + Ruler ticks
    if (duration > 0 && visibleDur > 0) {
      const majorStep = pickTickStep(visibleDur, width);
      const minorStep = majorStep / 4;
      const firstMinor = Math.floor(viewStart / minorStep) * minorStep;
      const showDecimals = majorStep < 1;

      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.textBaseline = 'middle';

      for (let t = firstMinor; t <= viewEnd + minorStep * 0.5; t += minorStep) {
        if (t < viewStart - 1e-6) continue;
        const x = Math.round(((t - viewStart) / visibleDur) * width) + 0.5;
        const nearestMajor = Math.round(t / majorStep) * majorStep;
        const isMajor = Math.abs(t - nearestMajor) < minorStep * 0.15;

        if (isMajor) {
          // Full-height grid line
          ctx.strokeStyle = palette.grid;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, waveTop);
          ctx.lineTo(x, height);
          ctx.stroke();

          // Ruler major tick
          ctx.strokeStyle = palette.textSecondary;
          ctx.beginPath();
          ctx.moveTo(x, RULER_HEIGHT - 8);
          ctx.lineTo(x, RULER_HEIGHT);
          ctx.stroke();

          if (x > 16 && x < width - 24) {
            ctx.fillStyle = palette.textMuted;
            ctx.fillText(formatRulerTick(Math.max(0, t), showDecimals), x + 4, RULER_HEIGHT / 2);
          }
        } else {
          // Ruler minor tick
          ctx.strokeStyle = palette.border;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, RULER_HEIGHT - 4);
          ctx.lineTo(x, RULER_HEIGHT);
          ctx.stroke();
        }
      }
    }

    // Ruler bottom border & L/R channel divider & centerlines
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER_HEIGHT + 0.5);
    ctx.lineTo(width, RULER_HEIGHT + 0.5);
    ctx.moveTo(0, Math.round(waveTop + laneHeight) + 0.5);
    ctx.lineTo(width, Math.round(waveTop + laneHeight) + 0.5);
    ctx.stroke();

    ctx.strokeStyle = palette.waveCenter;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(centerL) + 0.5);
    ctx.lineTo(width, Math.round(centerL) + 0.5);
    ctx.moveTo(0, Math.round(centerR) + 0.5);
    ctx.lineTo(width, Math.round(centerR) + 0.5);
    ctx.stroke();

    // 4. Active Selection Region tint
    if (selection && duration > 0 && visibleDur > 0) {
      const x0 = ((selection.startSec - viewStart) / visibleDur) * width;
      const x1 = ((selection.endSec - viewStart) / visibleDur) * width;
      const drawX0 = Math.max(0, x0);
      const drawX1 = Math.min(width, x1);
      if (drawX1 > drawX0) {
        ctx.fillStyle = palette.orangeTint;
        ctx.fillRect(drawX0, waveTop, drawX1 - drawX0, waveHeight);
      }
    }

    // 5. Stereo Waveform L & R
    if (buffer && buffer.length > 0 && visibleDur > 0) {
      const left = buffer.channels[0];
      const right = buffer.channels[1] ?? left;
      const sr = buffer.sampleRate;
      const startSampleF = viewStart * sr;
      const endSampleF = viewEnd * sr;
      const samplesPerPx = (endSampleF - startSampleF) / width;
      const ampScale = Math.max(12, laneHeight * 0.44);
      const mipmap = samplesPerPx >= 128 ? getPeakMipmap(buffer) : null;

      ctx.fillStyle = palette.waveFill;

      if (samplesPerPx < 1) {
        // Sample-accurate close-up waveform line
        const drawLaneLine = (ch: Float32Array, cy: number) => {
          ctx.strokeStyle = palette.waveFill;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          const iStart = Math.max(0, Math.floor(startSampleF) - 1);
          const iEnd = Math.min(buffer.length - 1, Math.ceil(endSampleF) + 1);
          for (let i = iStart; i <= iEnd; i++) {
            const x = ((i - startSampleF) / (endSampleF - startSampleF)) * width;
            const y = cy - ch[i] * ampScale;
            if (i === iStart) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        };
        drawLaneLine(left, centerL);
        drawLaneLine(right, centerR);
      } else {
        for (let x = 0; x < width; x++) {
          const s0 = Math.max(0, Math.floor(startSampleF + x * samplesPerPx));
          const s1 = Math.min(buffer.length, Math.max(s0 + 1, Math.ceil(startSampleF + (x + 1) * samplesPerPx)));
          if (s0 >= buffer.length) break;

          let loL = 1;
          let hiL = -1;
          let loR = 1;
          let hiR = -1;

          if (mipmap && samplesPerPx >= 2048) {
            const lvl = mipmap.lvl1024;
            const b0 = Math.floor(s0 / lvl.blockSize);
            const b1 = Math.min(lvl.minL.length - 1, Math.floor((s1 - 1) / lvl.blockSize));
            for (let b = b0; b <= b1; b++) {
              if (lvl.minL[b] < loL) loL = lvl.minL[b];
              if (lvl.maxL[b] > hiL) hiL = lvl.maxL[b];
              if (lvl.minR[b] < loR) loR = lvl.minR[b];
              if (lvl.maxR[b] > hiR) hiR = lvl.maxR[b];
            }
          } else if (mipmap) {
            const lvl = mipmap.lvl64;
            const b0 = Math.floor(s0 / lvl.blockSize);
            const b1 = Math.min(lvl.minL.length - 1, Math.floor((s1 - 1) / lvl.blockSize));
            for (let b = b0; b <= b1; b++) {
              if (lvl.minL[b] < loL) loL = lvl.minL[b];
              if (lvl.maxL[b] > hiL) hiL = lvl.maxL[b];
              if (lvl.minR[b] < loR) loR = lvl.minR[b];
              if (lvl.maxR[b] > hiR) hiR = lvl.maxR[b];
            }
          } else {
            for (let i = s0; i < s1; i++) {
              const vl = left[i];
              const vr = right[i];
              if (vl < loL) loL = vl;
              if (vl > hiL) hiL = vl;
              if (vr < loR) loR = vr;
              if (vr > hiR) hiR = vr;
            }
          }

          const yTopL = centerL - hiL * ampScale;
          const yBotL = centerL - loL * ampScale;
          ctx.fillRect(x, yTopL, 1, Math.max(1, yBotL - yTopL));

          const yTopR = centerR - hiR * ampScale;
          const yBotR = centerR - loR * ampScale;
          ctx.fillRect(x, yTopR, 1, Math.max(1, yBotR - yTopR));
        }
      }
    }

    // Channel micro labels
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.fillStyle = palette.textMuted;
    ctx.textBaseline = 'top';
    ctx.fillText('L', 6, waveTop + 4);
    ctx.fillText(buffer && buffer.channels.length < 2 ? 'M' : 'R', 6, waveTop + laneHeight + 4);

    // 6. Selection Boundary Lines, Fade Envelopes, and Handles
    if (selection && duration > 0 && visibleDur > 0) {
      const x0 = ((selection.startSec - viewStart) / visibleDur) * width;
      const x1 = ((selection.endSec - viewStart) / visibleDur) * width;
      const selWidthPx = Math.max(0, x1 - x0);
      const fadeInPx = clamp(((selection.fadeInSec ?? 0) / visibleDur) * width, 0, selWidthPx);
      const fadeOutPx = clamp(((selection.fadeOutSec ?? 0) / visibleDur) * width, 0, selWidthPx - fadeInPx);

      // Fade In Shaded Curve Preview
      if (fadeInPx > 1) {
        const steps = Math.max(12, Math.min(96, Math.round(fadeInPx / 2)));
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x0, waveTop);
        ctx.lineTo(x0 + fadeInPx, waveTop);
        for (let s = steps; s >= 0; s--) {
          const u = s / steps;
          const g = evaluateFadeInGain(u, selection.fadeInCurve ?? 'linear');
          const fx = x0 + u * fadeInPx;
          const fy = waveBottom - g * waveHeight;
          ctx.lineTo(fx, fy);
        }
        ctx.closePath();
        ctx.fillStyle = palette.fadeShade;
        ctx.fill();

        ctx.beginPath();
        for (let s = 0; s <= steps; s++) {
          const u = s / steps;
          const g = evaluateFadeInGain(u, selection.fadeInCurve ?? 'linear');
          const fx = x0 + u * fadeInPx;
          const fy = waveBottom - g * waveHeight;
          if (s === 0) ctx.moveTo(fx, fy);
          else ctx.lineTo(fx, fy);
        }
        ctx.strokeStyle = palette.orange;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      // Fade Out Shaded Curve Preview
      if (fadeOutPx > 1) {
        const steps = Math.max(12, Math.min(96, Math.round(fadeOutPx / 2)));
        const fxStart = x1 - fadeOutPx;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(fxStart, waveTop);
        ctx.lineTo(x1, waveTop);
        ctx.lineTo(x1, waveBottom);
        for (let s = steps; s >= 0; s--) {
          const u = s / steps;
          const g = evaluateFadeOutGain(u, selection.fadeOutCurve ?? 'linear');
          const fx = fxStart + u * fadeOutPx;
          const fy = waveBottom - g * waveHeight;
          ctx.lineTo(fx, fy);
        }
        ctx.closePath();
        ctx.fillStyle = palette.fadeShade;
        ctx.fill();

        ctx.beginPath();
        for (let s = 0; s <= steps; s++) {
          const u = s / steps;
          const g = evaluateFadeOutGain(u, selection.fadeOutCurve ?? 'linear');
          const fx = fxStart + u * fadeOutPx;
          const fy = waveBottom - g * waveHeight;
          if (s === 0) ctx.moveTo(fx, fy);
          else ctx.lineTo(fx, fy);
        }
        ctx.strokeStyle = palette.orange;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      // Solid boundary lines + midpoint grab pills
      const midY = waveTop + waveHeight / 2;
      ctx.strokeStyle = palette.orange;
      ctx.lineWidth = 1.5;

      if (x0 >= -2 && x0 <= width + 2) {
        const lx = Math.round(x0) + 0.5;
        ctx.beginPath();
        ctx.moveTo(lx, waveTop);
        ctx.lineTo(lx, waveBottom);
        ctx.stroke();

        ctx.fillStyle = palette.orange;
        ctx.fillRect(lx - 2.5, midY - 9, 5, 18);
      }

      if (x1 >= -2 && x1 <= width + 2) {
        const rx = Math.round(x1) + 0.5;
        ctx.beginPath();
        ctx.moveTo(rx, waveTop);
        ctx.lineTo(rx, waveBottom);
        ctx.stroke();

        ctx.fillStyle = palette.orange;
        ctx.fillRect(rx - 2.5, midY - 9, 5, 18);
      }

      // Top-corner Fade In & Fade Out draggable handles
      if (selWidthPx > 14) {
        const fiX = x0 + fadeInPx;
        if (fiX >= -6 && fiX <= width + 6) {
          ctx.fillStyle = palette.orange;
          ctx.beginPath();
          ctx.moveTo(fiX, waveTop + 2);
          ctx.lineTo(fiX + 9, waveTop + 2);
          ctx.lineTo(fiX, waveTop + 11);
          ctx.closePath();
          ctx.fill();
        }

        const foX = x1 - fadeOutPx;
        if (foX >= -6 && foX <= width + 6) {
          ctx.fillStyle = palette.orange;
          ctx.beginPath();
          ctx.moveTo(foX, waveTop + 2);
          ctx.lineTo(foX - 9, waveTop + 2);
          ctx.lineTo(foX, waveTop + 11);
          ctx.closePath();
          ctx.fill();
        }
      }
    }

    // 7. Slice Marker vertical dashed lines & orange SLICE XX badges
    if (duration > 0 && visibleDur > 0) {
      ctx.font = '700 9px "JetBrains Mono", monospace';
      ctx.textBaseline = 'middle';

      markers.forEach((m) => {
        const mx = ((m.timeSec - viewStart) / visibleDur) * width;
        if (mx < -SLICE_BADGE_W || mx > width + SLICE_BADGE_W) return;

        const lineX = Math.round(mx) + 0.5;
        ctx.save();
        ctx.strokeStyle = m.color || palette.orange;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(lineX, waveTop);
        ctx.lineTo(lineX, waveBottom);
        ctx.stroke();
        ctx.restore();

        // Orange badge pill
        const badgeX = Math.min(width - SLICE_BADGE_W - 2, Math.max(2, Math.round(mx)));
        ctx.fillStyle = m.color || palette.orange;
        ctx.beginPath();
        ctx.roundRect(badgeX, SLICE_BADGE_Y, SLICE_BADGE_W, SLICE_BADGE_H, 2);
        ctx.fill();

        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(m.label.slice(0, 8), badgeX + 5, SLICE_BADGE_Y + SLICE_BADGE_H / 2 + 0.5);
      });
    }

    // 8. Slice tool hover guide
    if (activeTool === 'slice' && hoverSec !== null && visibleDur > 0) {
      const hx = Math.round(((hoverSec - viewStart) / visibleDur) * width) + 0.5;
      ctx.save();
      ctx.strokeStyle = palette.orange;
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(hx, waveTop);
      ctx.lineTo(hx, waveBottom);
      ctx.stroke();
      ctx.restore();
    }

    // 9. Playhead full-height vertical orange line + pentagon ruler cap
    if (duration > 0 && visibleDur > 0) {
      const px = ((playheadSec - viewStart) / visibleDur) * width;
      if (px >= -10 && px <= width + 10) {
        const lineX = Math.round(px) + 0.5;
        ctx.strokeStyle = palette.orange;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(lineX, RULER_HEIGHT);
        ctx.lineTo(lineX, height);
        ctx.stroke();

        // Pentagon cap inside ruler
        ctx.fillStyle = palette.orange;
        ctx.beginPath();
        ctx.moveTo(lineX - 6, 4);
        ctx.lineTo(lineX + 6, 4);
        ctx.lineTo(lineX + 6, 15);
        ctx.lineTo(lineX, 22);
        ctx.lineTo(lineX - 6, 15);
        ctx.closePath();
        ctx.fill();
      }
    }
  }, [
    buffer,
    markers,
    selection,
    playheadSec,
    activeTool,
    viewStart,
    viewEnd,
    visibleDur,
    duration,
    stageSize,
    palette,
    hoverSec,
  ]);

  // Hit-testing helper in CSS pixels
  const hitTest = useCallback(
    (px: number, py: number): { target: string; marker?: Marker } => {
      const {
        duration: dur,
        viewStart: vs,
        visibleDur: vd,
        markers: mkList,
        selection: sel,
        stageSize: sz,
      } = latestRef.current;

      if (py <= RULER_HEIGHT) return { target: 'ruler' };
      if (dur <= 0 || vd <= 0) return { target: 'canvas' };

      // Check slice marker badges first
      if (py >= SLICE_BADGE_Y - 2 && py <= SLICE_BADGE_Y + SLICE_BADGE_H + 2) {
        for (let i = mkList.length - 1; i >= 0; i--) {
          const m = mkList[i];
          const mx = ((m.timeSec - vs) / vd) * sz.width;
          const bx = Math.min(sz.width - SLICE_BADGE_W - 2, Math.max(2, Math.round(mx)));
          if (px >= bx - 2 && px <= bx + SLICE_BADGE_W + 2) {
            return { target: 'marker', marker: m };
          }
        }
      }

      // Check selection fade handles & edges
      if (sel) {
        const x0 = ((sel.startSec - vs) / vd) * sz.width;
        const x1 = ((sel.endSec - vs) / vd) * sz.width;
        const selW = x1 - x0;
        const fadeInPx = clamp(((sel.fadeInSec ?? 0) / vd) * sz.width, 0, selW);
        const fadeOutPx = clamp(((sel.fadeOutSec ?? 0) / vd) * sz.width, 0, selW - fadeInPx);
        const fiX = x0 + fadeInPx;
        const foX = x1 - fadeOutPx;

        if (py >= RULER_HEIGHT && py <= RULER_HEIGHT + 18 && selW > 14) {
          if (Math.abs(px - fiX) <= 10 || (px >= fiX && px <= fiX + 12)) {
            return { target: 'fadeIn' };
          }
          if (Math.abs(px - foX) <= 10 || (px >= foX - 12 && px <= foX)) {
            return { target: 'fadeOut' };
          }
        }

        if (Math.abs(px - x0) <= 7) return { target: 'selLeft' };
        if (Math.abs(px - x1) <= 7) return { target: 'selRight' };
      }

      return { target: 'canvas' };
    },
    []
  );

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!stageRef.current || !buffer || buffer.duration <= 0) return;
      if (e.button !== 0) return;

      const rect = stageRef.current.getBoundingClientRect();
      const px = clamp(e.clientX - rect.left, 0, stageSize.width);
      const py = clamp(e.clientY - rect.top, 0, stageSize.height);
      const hit = hitTest(px, py);
      const t = xToTime(px);

      e.currentTarget.setPointerCapture(e.pointerId);

      if (hit.target === 'ruler') {
        interactionRef.current = { kind: 'scrub' };
        onSeek(t);
        setDragHudText(`POS ${t.toFixed(3)}s`);
        return;
      }

      if (hit.target === 'marker' && hit.marker) {
        interactionRef.current = {
          kind: 'marker',
          markerId: hit.marker.id,
          offsetSec: t - hit.marker.timeSec,
        };
        setDragHudText(`${hit.marker.label} @ ${hit.marker.timeSec.toFixed(3)}s`);
        return;
      }

      if (hit.target === 'fadeIn' && selection) {
        interactionRef.current = { kind: 'fadeIn' };
        setDragHudText(`FADE IN ${(selection.fadeInSec ?? 0).toFixed(3)}s`);
        return;
      }

      if (hit.target === 'fadeOut' && selection) {
        interactionRef.current = { kind: 'fadeOut' };
        setDragHudText(`FADE OUT ${(selection.fadeOutSec ?? 0).toFixed(3)}s`);
        return;
      }

      if (hit.target === 'selLeft' && selection) {
        interactionRef.current = {
          kind: 'selLeft',
          origEndSec: selection.endSec,
          minFadeOut: selection.fadeOutSec ?? 0,
        };
        return;
      }

      if (hit.target === 'selRight' && selection) {
        interactionRef.current = {
          kind: 'selRight',
          origStartSec: selection.startSec,
          minFadeIn: selection.fadeInSec ?? 0,
        };
        return;
      }

      if (activeTool === 'slice') {
        onAddMarker(t);
        return;
      }

      if (activeTool === 'fade' && selection && t >= selection.startSec && t <= selection.endSec) {
        const mid = (selection.startSec + selection.endSec) / 2;
        if (t <= mid) {
          const maxFade = Math.max(0, selection.endSec - selection.startSec - (selection.fadeOutSec ?? 0));
          const nextFade = clamp(t - selection.startSec, 0, maxFade);
          interactionRef.current = { kind: 'fadeIn' };
          onChangeSelection({ ...selection, fadeInSec: nextFade });
          setDragHudText(`FADE IN ${nextFade.toFixed(3)}s`);
        } else {
          const maxFade = Math.max(0, selection.endSec - selection.startSec - (selection.fadeInSec ?? 0));
          const nextFade = clamp(selection.endSec - t, 0, maxFade);
          interactionRef.current = { kind: 'fadeOut' };
          onChangeSelection({ ...selection, fadeOutSec: nextFade });
          setDragHudText(`FADE OUT ${nextFade.toFixed(3)}s`);
        }
        return;
      }

      interactionRef.current = {
        kind: 'select',
        anchorSec: t,
        startX: px,
        moved: false,
      };
    },
    [buffer, stageSize, hitTest, xToTime, onSeek, selection, activeTool, onAddMarker, onChangeSelection]
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!stageRef.current) return;
      const rect = stageRef.current.getBoundingClientRect();
      const px = clamp(e.clientX - rect.left, 0, stageSize.width);
      const py = clamp(e.clientY - rect.top, 0, stageSize.height);
      const t = xToTime(px);

      const inter = interactionRef.current;
      if (inter.kind === 'none') {
        setHoverSec(activeTool === 'slice' && py > RULER_HEIGHT ? t : null);
        const hit = hitTest(px, py);
        if (hit.target === 'ruler') setCursorStyle('ew-resize');
        else if (hit.target === 'marker') setCursorStyle('grab');
        else if (hit.target === 'selLeft' || hit.target === 'selRight') setCursorStyle('ew-resize');
        else if (hit.target === 'fadeIn' || hit.target === 'fadeOut') setCursorStyle('ew-resize');
        else if (activeTool === 'slice') setCursorStyle('crosshair');
        else if (activeTool === 'fade') setCursorStyle('ew-resize');
        else setCursorStyle('text');
        return;
      }

      if (inter.kind === 'scrub') {
        onSeek(t);
        setDragHudText(`POS ${t.toFixed(3)}s`);
        return;
      }

      if (inter.kind === 'marker') {
        const nextT = clamp(t - inter.offsetSec, 0, duration);
        onUpdateMarkerTime(inter.markerId, nextT);
        setDragHudText(`MARKER @ ${nextT.toFixed(3)}s`);
        return;
      }

      if (inter.kind === 'fadeIn' && selection) {
        const maxFade = Math.max(0, selection.endSec - selection.startSec - (selection.fadeOutSec ?? 0));
        const nextFade = clamp(t - selection.startSec, 0, maxFade);
        onChangeSelection({ ...selection, fadeInSec: nextFade });
        setDragHudText(
          `FADE IN ${nextFade.toFixed(3)}s (${(selection.fadeInCurve ?? 'linear').toUpperCase()})`
        );
        return;
      }

      if (inter.kind === 'fadeOut' && selection) {
        const maxFade = Math.max(0, selection.endSec - selection.startSec - (selection.fadeInSec ?? 0));
        const nextFade = clamp(selection.endSec - t, 0, maxFade);
        onChangeSelection({ ...selection, fadeOutSec: nextFade });
        setDragHudText(
          `FADE OUT ${nextFade.toFixed(3)}s (${(selection.fadeOutCurve ?? 'linear').toUpperCase()})`
        );
        return;
      }

      if (inter.kind === 'selLeft' && selection) {
        const nextStart = clamp(t, 0, inter.origEndSec - 0.01);
        const maxFadeIn = Math.max(0, inter.origEndSec - nextStart - inter.minFadeOut);
        onChangeSelection({
          ...selection,
          startSec: nextStart,
          fadeInSec: Math.min(selection.fadeInSec ?? 0, maxFadeIn),
        });
        setDragHudText(`SEL ${nextStart.toFixed(2)}s - ${inter.origEndSec.toFixed(2)}s`);
        return;
      }

      if (inter.kind === 'selRight' && selection) {
        const nextEnd = clamp(t, inter.origStartSec + 0.01, duration);
        const maxFadeOut = Math.max(0, nextEnd - inter.origStartSec - inter.minFadeIn);
        onChangeSelection({
          ...selection,
          endSec: nextEnd,
          fadeOutSec: Math.min(selection.fadeOutSec ?? 0, maxFadeOut),
        });
        setDragHudText(`SEL ${inter.origStartSec.toFixed(2)}s - ${nextEnd.toFixed(2)}s`);
        return;
      }

      if (inter.kind === 'select') {
        if (!inter.moved && Math.abs(px - inter.startX) >= 4) {
          inter.moved = true;
        }
        if (inter.moved) {
          const s0 = Math.min(inter.anchorSec, t);
          const s1 = Math.max(inter.anchorSec, t);
          onChangeSelection({
            startSec: s0,
            endSec: s1,
            fadeInSec: 0,
            fadeOutSec: 0,
            fadeInCurve: 'linear',
            fadeOutCurve: 'linear',
          });
          setDragHudText(`SEL ${s0.toFixed(2)}s - ${s1.toFixed(2)}s (${(s1 - s0).toFixed(2)}s)`);
        }
      }
    },
    [
      stageSize,
      xToTime,
      activeTool,
      hitTest,
      onSeek,
      duration,
      onUpdateMarkerTime,
      selection,
      onChangeSelection,
    ]
  );

  const handlePointerUp = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const inter = interactionRef.current;
      if (inter.kind === 'select' && !inter.moved && stageRef.current) {
        const rect = stageRef.current.getBoundingClientRect();
        const px = clamp(e.clientX - rect.left, 0, stageSize.width);
        const t = xToTime(px);
        onSeek(t);
        // Clear selection only if user clicked cleanly outside current selection
        if (selection && (t < selection.startSec || t > selection.endSec)) {
          onChangeSelection(null);
        }
      }
      interactionRef.current = { kind: 'none' };
      setDragHudText(null);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    },
    [stageSize.width, xToTime, onSeek, selection, onChangeSelection]
  );

  const handleDoubleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!stageRef.current || !buffer) return;
      const rect = stageRef.current.getBoundingClientRect();
      const px = clamp(e.clientX - rect.left, 0, stageSize.width);
      const py = clamp(e.clientY - rect.top, 0, stageSize.height);
      const hit = hitTest(px, py);

      if (hit.target === 'marker' && hit.marker) {
        onRemoveMarker(hit.marker.id);
        return;
      }

      if (hit.target === 'fadeIn' && selection) {
        onChangeSelection({ ...selection, fadeInSec: 0 });
        return;
      }

      if (hit.target === 'fadeOut' && selection) {
        onChangeSelection({ ...selection, fadeOutSec: 0 });
        return;
      }

      // Double-click inside slice span selects between adjacent markers
      if (py > RULER_HEIGHT) {
        const t = xToTime(px);
        const sorted = [...markers].sort((a, b) => a.timeSec - b.timeSec);
        let leftBound = 0;
        let rightBound = buffer.duration;
        for (const m of sorted) {
          if (m.timeSec <= t) leftBound = m.timeSec;
          else {
            rightBound = m.timeSec;
            break;
          }
        }
        if (rightBound - leftBound > 0.01) {
          onChangeSelection({
            startSec: leftBound,
            endSec: rightBound,
            fadeInSec: 0,
            fadeOutSec: 0,
            fadeInCurve: 'linear',
            fadeOutCurve: 'linear',
          });
        }
      }
    },
    [buffer, stageSize, hitTest, onRemoveMarker, selection, onChangeSelection, xToTime, markers]
  );

  const handleContextMenu = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!stageRef.current) return;
      const rect = stageRef.current.getBoundingClientRect();
      const px = clamp(e.clientX - rect.left, 0, stageSize.width);
      const py = clamp(e.clientY - rect.top, 0, stageSize.height);
      const hit = hitTest(px, py);

      if (hit.target === 'marker' && hit.marker) {
        e.preventDefault();
        onRemoveMarker(hit.marker.id);
      } else if (hit.target === 'fadeIn' && selection) {
        e.preventDefault();
        onChangeSelection({ ...selection, fadeInCurve: nextFadeCurve(selection.fadeInCurve) });
      } else if (hit.target === 'fadeOut' && selection) {
        e.preventDefault();
        onChangeSelection({ ...selection, fadeOutCurve: nextFadeCurve(selection.fadeOutCurve) });
      }
    },
    [stageSize, hitTest, onRemoveMarker, selection, onChangeSelection]
  );

  const hasFilesPayload = (dt: DataTransfer | null): boolean => {
    if (!dt) return false;
    const types = dt.types ? Array.from(dt.types) : [];
    return types.includes('Files') || (dt.files?.length ?? 0) > 0 || (dt.items?.length ?? 0) > 0;
  };

  const extractDroppedAudioFile = (dt: DataTransfer | null): File | null => {
    if (!dt) return null;
    const candidates: File[] = [];
    if (dt.files && dt.files.length > 0) {
      candidates.push(...Array.from(dt.files));
    } else if (dt.items && dt.items.length > 0) {
      for (const item of Array.from(dt.items)) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) candidates.push(f);
        }
      }
    }
    if (candidates.length === 0) return null;
    const audioMatch = candidates.find(
      (f) =>
        f.type.startsWith('audio/') ||
        /\.(wav|mp3|flac|ogg|aac|m4a|aif|aiff|opus|webm)$/i.test(f.name)
    );
    return audioMatch ?? candidates[0];
  };

  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    if (hasFilesPayload(e.dataTransfer)) {
      e.dataTransfer.dropEffect = 'copy';
      setIsDragOver(true);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (hasFilesPayload(e.dataTransfer)) {
      e.dataTransfer.dropEffect = 'copy';
      if (!isDragOver) setIsDragOver(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    const file = extractDroppedAudioFile(e.dataTransfer);
    if (file) {
      props.onDropAudioFile?.(file);
    }
  };

  const handleSampleSelect = (sampleId: string) => {
    if (sampleId === 'custom') return;
    if (props.onSelectDemoSample) {
      props.onSelectDemoSample(sampleId);
    } else {
      const demo = generateDemoSample(sampleId);
      store.loadSampleBuffer(demo.meta.fileName, demo.buffer, {
        bitDepth: demo.meta.bitDepth,
        bpm: demo.meta.bpm,
        markers: demo.markers,
        selection: demo.selection,
      });
    }
  };

  const activeSampleId =
    props.selectedSampleId ??
    (DEMO_SAMPLES.find((s) => s.fileName === fileName)?.id ?? 'custom');

  const floatingAnchorX = selection
    ? (timeToX(selection.startSec) + timeToX(selection.endSec)) / 2
    : 0;

  return (
    <section
      data-testid="waveform-workspace"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="te-panel relative flex flex-col flex-1 min-h-0 w-full overflow-hidden select-none"
    >
      {/* Workspace Header */}
      <div className="h-[30px] shrink-0 px-3 border-b border-[var(--te-border)] flex items-center justify-between gap-2 bg-[var(--te-bg-panel)]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono-te text-[10px] sm:text-[11px] font-semibold tracking-[0.05em] uppercase text-[var(--te-text-secondary)] truncate">
            MAIN WORKSPACE (WAVEFORM EDITOR)
          </span>
          {props.onImportClick ? (
            <button
              type="button"
              onClick={props.onImportClick}
              data-testid="waveform-drop-hint"
              title="Drag and drop any WAV/MP3/FLAC file directly into the waveform field, or click to browse"
              className="hidden md:inline-flex items-center gap-1.5 rounded-[3px] border border-dashed border-[var(--te-border-strong)] bg-[var(--te-bg-inset)] hover:border-[var(--te-accent-orange)] hover:text-[var(--te-text-primary)] px-2 py-0.5 font-mono-te text-[9px] tracking-wider uppercase text-[var(--te-text-muted)] transition-colors cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--te-accent-orange)]" />
              <span>DROP SAMPLE HERE · WAV / MP3 / FLAC</span>
            </button>
          ) : (
            <span className="hidden md:inline-flex items-center gap-1 rounded-[3px] border border-dashed border-[var(--te-border)] bg-[var(--te-bg-inset)] px-1.5 py-0.5 font-mono-te text-[9px] tracking-wider uppercase text-[var(--te-text-muted)]">
              DROP SAMPLE HERE
            </span>
          )}
          {dragHudText && (
            <span className="font-mono-te text-[10px] px-1.5 py-0.5 rounded-[3px] bg-[var(--te-accent-orange-tint)] text-[var(--te-accent-orange)] tabular-nums">
              {dragHudText}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <select
            data-testid="demo-sample-select"
            aria-label="Select demo sample"
            value={activeSampleId}
            onChange={(e) => handleSampleSelect(e.target.value)}
            className="bg-[var(--te-bg-elevated)] border border-[var(--te-border)] hover:border-[var(--te-border-strong)] rounded-[4px] px-2 py-0.5 font-mono-te text-[10px] text-[var(--te-text-primary)] outline-none cursor-pointer"
          >
            {DEMO_SAMPLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
            {activeSampleId === 'custom' && (
              <option value="custom">{fileName}</option>
            )}
          </select>

          <div className="flex items-center gap-1 font-mono-te text-[10px] text-[var(--te-text-muted)]">
            <span
              data-testid="zoom-indicator"
              className="px-1.5 py-0.5 rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] text-[var(--te-text-secondary)] tabular-nums"
            >
              {safeZoom.toFixed(1)}x
            </span>
            {safeZoom > 1.05 && (
              <button
                type="button"
                onClick={() => handleZoomAndScroll(1, 0)}
                title="Reset Zoom to Fit"
                className="te-btn px-1.5 py-0.5 text-[9px] uppercase"
              >
                FIT
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Stereo Waveform Canvas Stage */}
      <div
        ref={stageRef}
        data-testid="waveform-stage"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          setHoverSec(null);
          if (interactionRef.current.kind === 'none') {
            setDragHudText(null);
          }
        }}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        style={{ cursor: cursorStyle, touchAction: 'none' }}
        className="relative flex-1 min-h-[250px] w-full bg-[var(--te-bg-inset)] overflow-hidden"
      >
        <canvas
          ref={canvasRef}
          data-testid="waveform-canvas"
          className="block w-full h-full"
        />

        {/* Floating Action Pill Bar anchored above active selection */}
        {selection && buffer && (
          <FloatingBar
            anchorX={floatingAnchorX}
            anchorY={RULER_HEIGHT + 4}
            containerWidth={stageSize.width}
            containerHeight={stageSize.height}
            onSplit={
              props.onSplit ??
              (() => {
                store.addMarker(selection.startSec);
                store.addMarker(selection.endSec);
              })
            }
            onCut={props.onCut}
            onDelete={props.onDelete}
            onFadeIn={props.onFadeIn}
            onFadeOut={props.onFadeOut}
            onSilence={props.onSilence}
            onExportSlice={props.onExportSlice ?? (() => store.setActiveModal('export'))}
            onOpenPitchShift={props.onOpenPitchShift ?? (() => store.setActiveModal('pitchShift'))}
            onOpenSaturator={props.onOpenSaturator ?? (() => store.setActiveModal('saturator'))}
            onOpenMultiband={props.onOpenMultiband ?? (() => store.setActiveModal('multibandC4'))}
          />
        )}

        {/* Drag-and-Drop Audio Upload Overlay */}
        {isDragOver && (
          <div
            data-testid="waveform-drop-overlay"
            className="absolute inset-2 z-30 rounded-[5px] border-2 border-dashed border-[var(--te-accent-orange)] bg-[var(--te-bg-panel)]/92 flex flex-col items-center justify-center gap-1.5 pointer-events-none"
          >
            <span className="px-2.5 py-0.5 rounded-[3px] bg-[var(--te-accent-orange)] font-mono-te text-[10px] font-bold tracking-wider uppercase text-white">
              AUDIO IMPORT
            </span>
            <span className="font-mono-te text-[13px] font-bold tracking-wider uppercase text-[var(--te-text-primary)]">
              DROP AUDIO SAMPLE TO LOAD
            </span>
            <span className="font-mono-te text-[10px] text-[var(--te-text-secondary)]">
              WAV · MP3 · FLAC · OGG · M4A · AIFF
            </span>
          </div>
        )}
      </div>

      {/* Horizontal Zoom Pan Bar (visible when zoomed in) */}
      {safeZoom > 1.05 && duration > 0 && (
        <div
          className="h-[10px] w-full bg-[var(--te-ruler-bg)] border-t border-[var(--te-border)] relative cursor-pointer"
          onPointerDown={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = clamp((e.clientX - rect.left) / rect.width, 0, 1);
            const targetStart = clamp(frac * duration - visibleDur / 2, 0, maxScroll);
            handleScrollOnly(targetStart);
          }}
        >
          <div
            className="absolute top-[2px] bottom-[2px] rounded-[2px] bg-[var(--te-border-strong)] hover:bg-[var(--te-accent-orange)] transition-colors"
            style={{
              left: `${(viewStart / duration) * 100}%`,
              width: `${Math.max(4, (visibleDur / duration) * 100)}%`,
            }}
          />
        </div>
      )}
    </section>
  );
}
