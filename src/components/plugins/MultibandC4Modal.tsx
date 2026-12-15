import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type {
  AudioBufferSnapshot,
  C4BandId,
  C4BandParams,
  C4MeterTelemetry,
  MultibandC4Params,
} from '../../types/audio';
import {
  C4PreviewPlayer,
  C4_BAND_ORDER,
  C4_PRESETS,
  computeStaticCurveDb,
  getEffectiveBandParams,
  normalizeCrossovers,
  processMultibandC4Offline,
} from '../../audio/dsp/multiband/MultibandC4DSP';
import { Knob } from '../ui/Knob';
import { Fader } from '../ui/Fader';
import { BarMeter } from '../ui/VUMeter';
import { IconClose, IconExpand, IconPlay, IconStop } from '../ui/TEIcons';

export interface MultibandC4RackProps {
  params: MultibandC4Params;
  telemetry: C4MeterTelemetry;
  onUpdateParams: (p: Partial<MultibandC4Params>) => void;
  onUpdateBand: (id: C4BandId, p: Partial<C4BandParams>) => void;
  onOpenExpanded: () => void;
  onRender: () => void;
}

export interface MultibandC4ModalProps {
  isOpen: boolean;
  buffer: AudioBufferSnapshot | null;
  selection: { startSec: number; endSec: number } | null;
  params: MultibandC4Params;
  telemetry: C4MeterTelemetry;
  onUpdateParams: (p: Partial<MultibandC4Params>) => void;
  onUpdateBand: (id: C4BandId, p: Partial<C4BandParams>) => void;
  onRender: (result: AudioBufferSnapshot, scope: 'wholeFile' | 'selection') => void;
  onClose: () => void;
}

const DEFAULT_CROSSOVERS: [number, number, number] = [80, 3268, 11396];
const MIN_FREQ = 16;
const MAX_FREQ = 16000;
const LOG_MIN = Math.log10(MIN_FREQ);
const LOG_SPAN = Math.log10(MAX_FREQ) - LOG_MIN;

const BAND_COLORS_VAR: Record<C4BandId, string> = {
  low: '--te-c4-low',
  lmid: '--te-c4-lmid',
  hmid: '--te-c4-hmid',
  high: '--te-c4-high',
};

const BAND_DEFAULTS: Record<C4BandId, { gainDb: number; rangeDb: number; thresholdDb: number; attackMs: number; releaseMs: number }> = {
  low: { thresholdDb: -16, gainDb: 2.4, rangeDb: -6.0, attackMs: 4.5, releaseMs: 65 },
  lmid: { thresholdDb: -14, gainDb: 1.0, rangeDb: -4.5, attackMs: 10.0, releaseMs: 20 },
  hmid: { thresholdDb: -15.5, gainDb: 1.5, rangeDb: -5.0, attackMs: 8.0, releaseMs: 12 },
  high: { thresholdDb: -18, gainDb: 3.2, rangeDb: -3.0, attackMs: 2.5, releaseMs: 108 },
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function formatFreqShort(hz: number): string {
  if (hz >= 1000) {
    return `${(hz / 1000).toFixed(1)}k`;
  }
  return `${Math.round(hz)}`;
}

function formatBandSubLabel(id: C4BandId, crossovers: [number, number, number]): string {
  const [f0, f1, f2] = crossovers;
  if (id === 'low') return `(<${Math.round(f0)} Hz)`;
  if (id === 'lmid') return `(${formatFreqShort(f0)}-${formatFreqShort(f1)})`;
  if (id === 'hmid') return `(${formatFreqShort(f1)}-${formatFreqShort(f2)})`;
  return `(>${formatFreqShort(f2)})`;
}

function formatSignedDb(v: number): string {
  const clean = Math.abs(v) < 0.05 ? 0 : v;
  return `${clean >= 0 ? '+' : ''}${clean.toFixed(1)} dB`;
}

function formatMs(v: number): string {
  if (v < 10) return `${v.toFixed(1)} ms`;
  return `${Math.round(v)} ms`;
}

function sliceBufferSnapshot(
  buf: AudioBufferSnapshot,
  startSec: number,
  endSec: number
): AudioBufferSnapshot {
  const sr = buf.sampleRate;
  const startIdx = Math.max(0, Math.min(buf.length, Math.floor(startSec * sr)));
  const endIdx = Math.max(startIdx + 1, Math.min(buf.length, Math.ceil(endSec * sr)));
  const length = endIdx - startIdx;
  return {
    sampleRate: sr,
    channels: buf.channels.map((ch) => ch.slice(startIdx, endIdx)),
    length,
    duration: length / sr,
  };
}

interface DraggableNumericParamProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  format: (v: number) => string;
  disabled?: boolean;
  onChange: (v: number) => void;
}

function DraggableNumericParam({
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  format,
  disabled = false,
  onChange,
}: DraggableNumericParamProps) {
  const dragRef = useRef<{ active: boolean; lastY: number; raw: number; emitted: number }>({
    active: false,
    lastY: 0,
    raw: value,
    emitted: value,
  });

  useEffect(() => {
    if (!dragRef.current.active) {
      dragRef.current.raw = value;
      dragRef.current.emitted = value;
    }
  }, [value]);

  const snap = (raw: number) => {
    const c = clamp(raw, min, max);
    const s = Math.round((c - min) / step) * step + min;
    const dec = (step.toString().split('.')[1] ?? '').length;
    return clamp(Number(s.toFixed(Math.min(4, dec + 1))), min, max);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      lastY: e.clientY,
      raw: value,
      emitted: value,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    const dy = d.lastY - e.clientY;
    d.lastY = e.clientY;
    if (dy === 0) return;
    const fine = e.shiftKey ? 0.15 : 1;
    d.raw = clamp(d.raw + (dy / 110) * (max - min) * fine, min, max);
    const next = snap(d.raw);
    if (next !== d.emitted) {
      d.emitted = next;
      onChange(next);
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={() => !disabled && onChange(defaultValue)}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
          e.preventDefault();
          onChange(snap(value + step * (e.shiftKey ? 0.5 : 1)));
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
          e.preventDefault();
          onChange(snap(value - step * (e.shiftKey ? 0.5 : 1)));
        }
      }}
      title={`${label}: ${format(value)} (Drag vertically, Shift = fine, Dbl-click = reset)`}
      className={`flex flex-col items-center py-0.5 px-1 rounded-[3px] select-none outline-none focus-visible:ring-1 focus-visible:ring-[var(--te-accent-orange)] ${
        disabled
          ? 'opacity-45 cursor-not-allowed'
          : 'cursor-ns-resize hover:bg-[var(--te-bg-hover)]'
      }`}
      style={{ touchAction: 'none' }}
    >
      <span className="font-mono-te text-[8px] font-medium tracking-wider uppercase text-[var(--te-text-muted)] leading-none">
        {label}
      </span>
      <span className="font-mono-te text-[10px] font-semibold text-[var(--te-text-primary)] leading-tight tabular-nums mt-0.5">
        {format(value)}
      </span>
    </div>
  );
}

interface C4GraphCanvasProps {
  params: MultibandC4Params;
  telemetry: C4MeterTelemetry;
  height?: number;
  onUpdateParams: (p: Partial<MultibandC4Params>) => void;
  onUpdateBand: (id: C4BandId, p: Partial<C4BandParams>) => void;
}

function C4GraphCanvas({
  params,
  telemetry,
  height = 200,
  onUpdateParams,
  onUpdateBand,
}: C4GraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 380, height });
  const [themeTick, setThemeTick] = useState(0);
  const [hoverTarget, setHoverTarget] = useState<
    { kind: 'node'; id: C4BandId } | { kind: 'xover'; idx: 0 | 1 | 2 } | null
  >(null);
  const [hudText, setHudText] = useState<string | null>(null);

  const dragRef = useRef<
    | { kind: 'node'; id: C4BandId; alt: boolean }
    | { kind: 'xover'; idx: 0 | 1 | 2 }
    | null
  >(null);

  useEffect(() => {
    setSize((prev) => ({ ...prev, height }));
  }, [height]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(220, Math.floor(entry.contentRect.width));
        setSize((prev) => (prev.width === w ? prev : { width: w, height }));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);

  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => setThemeTick((t) => t + 1));
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => obs.disconnect();
  }, []);

  const pad = { left: 26, right: 10, top: 8, bottom: 18 };
  const plotW = Math.max(40, size.width - pad.left - pad.right);
  const plotH = Math.max(40, size.height - pad.top - pad.bottom);

  const freqToX = useCallback(
    (f: number) => {
      const ratio = clamp((Math.log10(clamp(f, MIN_FREQ, MAX_FREQ)) - LOG_MIN) / LOG_SPAN, 0, 1);
      return pad.left + ratio * plotW;
    },
    [pad.left, plotW]
  );

  const xToFreq = useCallback(
    (x: number) => {
      const ratio = clamp((x - pad.left) / plotW, 0, 1);
      return MIN_FREQ * Math.pow(10, ratio * LOG_SPAN);
    },
    [pad.left, plotW]
  );

  const dbToY = useCallback(
    (db: number) => {
      const norm = clamp((18 - db) / 36, 0, 1);
      return pad.top + norm * plotH;
    },
    [pad.top, plotH]
  );

  const yToDb = useCallback(
    (y: number) => {
      const norm = clamp((y - pad.top) / plotH, 0, 1);
      return 18 - norm * 36;
    },
    [pad.top, plotH]
  );

  const getBandNodeCoords = useCallback(
    (p: MultibandC4Params): Record<C4BandId, { x: number; y: number; freq: number; gainDb: number }> => {
      const [f0, f1, f2] = normalizeCrossovers(p.crossovers);
      const centers: Record<C4BandId, number> = {
        low: Math.sqrt(MIN_FREQ * f0),
        lmid: Math.sqrt(f0 * f1),
        hmid: Math.sqrt(f1 * f2),
        high: Math.sqrt(f2 * MAX_FREQ),
      };
      const out = {} as Record<C4BandId, { x: number; y: number; freq: number; gainDb: number }>;
      for (const id of C4_BAND_ORDER) {
        const eff = getEffectiveBandParams(p, id);
        out[id] = {
          x: freqToX(centers[id]),
          y: dbToY(eff.gainDb),
          freq: centers[id],
          gainDb: eff.gainDb,
        };
      }
      return out;
    },
    [freqToX, dbToY]
  );

  // Paint HiDPI Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.width * dpr;
    canvas.height = size.height * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const styles = getComputedStyle(document.documentElement);
    const getVar = (name: string, fallback: string) =>
      styles.getPropertyValue(name).trim() || fallback;

    const bgInset = getVar('--te-bg-inset', '#0B0B0B');
    const bgPanel = getVar('--te-bg-panel', '#141414');
    const gridColor = getVar('--te-grid-line', '#1E1E1E');
    const borderStrong = getVar('--te-border-strong', '#3A3A3A');
    const textPrimary = getVar('--te-text-primary', '#EAEAE6');
    const textMuted = getVar('--te-text-muted', '#72726D');
    const orange = getVar('--te-accent-orange', '#FF5500');
    const bandColors: Record<C4BandId, string> = {
      low: getVar(BAND_COLORS_VAR.low, '#8A7AC8'),
      lmid: getVar(BAND_COLORS_VAR.lmid, '#6E82D6'),
      hmid: getVar(BAND_COLORS_VAR.hmid, '#4EA1B8'),
      high: getVar(BAND_COLORS_VAR.high, '#00B884'),
    };

    // Background
    ctx.fillStyle = bgInset;
    ctx.fillRect(0, 0, size.width, size.height);

    // Clip to plot area for grid, spectrum, curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, plotW, plotH);
    ctx.clip();

    // Horizontal dB grid lines
    const dbTicks = [-18, -12, -6, 0, 6, 12, 18];
    ctx.lineWidth = 1;
    for (const db of dbTicks) {
      const y = Math.round(dbToY(db)) + 0.5;
      ctx.strokeStyle = db === 0 ? borderStrong : gridColor;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
    }

    // Vertical frequency grid lines
    const freqTicks = [16, 80, 250, 1000, 4000, 16000];
    for (const f of freqTicks) {
      const x = Math.round(freqToX(f)) + 0.5;
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(x, pad.top);
      ctx.lineTo(x, pad.top + plotH);
      ctx.stroke();
    }

    // Live FFT spectrum silhouette
    if (telemetry.fftBins && telemetry.fftBins.length > 4) {
      const bins = telemetry.fftBins;
      const nBins = bins.length;
      const nyquist = 22050;
      ctx.beginPath();
      ctx.moveTo(pad.left, pad.top + plotH);
      for (let px = 0; px <= plotW; px += 2) {
        const f = xToFreq(pad.left + px);
        const binFloat = clamp((f / nyquist) * nBins, 0, nBins - 1);
        const b0 = Math.floor(binFloat);
        const b1 = Math.min(nBins - 1, b0 + 1);
        const frac = binFloat - b0;
        const dbVal = bins[b0] * (1 - frac) + bins[b1] * frac;
        const norm = clamp((dbVal + 96) / 86, 0, 1);
        const y = pad.top + plotH - norm * plotH * 0.82;
        ctx.lineTo(pad.left + px, y);
      }
      ctx.lineTo(pad.left + plotW, pad.top + plotH);
      ctx.closePath();
      ctx.fillStyle = 'rgba(155, 155, 148, 0.14)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(155, 155, 148, 0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Sample curve across log frequency axis
    const sampleCount = 136;
    const xs: number[] = [];
    const staticTotalYs: number[] = [];
    const dynTotalYs: number[] = [];
    const bandYs: Record<C4BandId, number[]> = {
      low: [],
      lmid: [],
      hmid: [],
      high: [],
    };

    for (let i = 0; i <= sampleCount; i++) {
      const t = i / sampleCount;
      const f = MIN_FREQ * Math.pow(10, t * LOG_SPAN);
      const x = pad.left + t * plotW;
      xs.push(x);

      const st = computeStaticCurveDb(f, params);
      const dy = computeStaticCurveDb(f, params, telemetry.bandGrDb);
      staticTotalYs.push(dbToY(st.totalDb));
      dynTotalYs.push(dbToY(dy.totalDb));

      for (const id of C4_BAND_ORDER) {
        bandYs[id].push(dbToY(st.bandDb[id]));
      }
    }

    // Translucent gradient fill under static EQ curve relative to 0 dB
    const zeroY = dbToY(0);
    const areaGrad = ctx.createLinearGradient(pad.left, 0, pad.left + plotW, 0);
    areaGrad.addColorStop(0, `${bandColors.low}33`);
    areaGrad.addColorStop(0.35, `${bandColors.lmid}2E`);
    areaGrad.addColorStop(0.68, `${bandColors.hmid}2E`);
    areaGrad.addColorStop(1, `${bandColors.high}33`);

    ctx.beginPath();
    ctx.moveTo(xs[0], zeroY);
    for (let i = 0; i < xs.length; i++) {
      ctx.lineTo(xs[i], staticTotalYs[i]);
    }
    ctx.lineTo(xs[xs.length - 1], zeroY);
    ctx.closePath();
    ctx.fillStyle = areaGrad;
    ctx.fill();

    // Dynamic GR envelope shaded ribbon between staticTotal and dynTotal
    ctx.beginPath();
    ctx.moveTo(xs[0], staticTotalYs[0]);
    for (let i = 1; i < xs.length; i++) {
      ctx.lineTo(xs[i], staticTotalYs[i]);
    }
    for (let i = xs.length - 1; i >= 0; i--) {
      ctx.lineTo(xs[i], dynTotalYs[i]);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 184, 132, 0.22)';
    ctx.fill();

    // Individual 4 colored band crossover curves
    ctx.lineWidth = 1.25;
    for (const id of C4_BAND_ORDER) {
      const ys = bandYs[id];
      ctx.strokeStyle = bandColors[id];
      ctx.beginPath();
      for (let i = 0; i < xs.length; i++) {
        if (i === 0) ctx.moveTo(xs[i], ys[i]);
        else ctx.lineTo(xs[i], ys[i]);
      }
      ctx.stroke();
    }

    // Composite dynamic curve (subtle dashed teal) when GR is active
    const hasActiveGr = C4_BAND_ORDER.some((id) => Math.abs(telemetry.bandGrDb[id]) > 0.08);
    if (hasActiveGr && !params.bypass) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = bandColors.high;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let i = 0; i < xs.length; i++) {
        if (i === 0) ctx.moveTo(xs[i], dynTotalYs[i]);
        else ctx.lineTo(xs[i], dynTotalYs[i]);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Composite static curve (crisp white / primary stroke)
    ctx.strokeStyle = params.bypass ? textMuted : textPrimary;
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    for (let i = 0; i < xs.length; i++) {
      if (i === 0) ctx.moveTo(xs[i], staticTotalYs[i]);
      else ctx.lineTo(xs[i], staticTotalYs[i]);
    }
    ctx.stroke();

    // Crossover vertical lines & top frequency pills
    const xovers = normalizeCrossovers(params.crossovers);
    ctx.font = '600 9px "JetBrains Mono", monospace';
    const pills = xovers.map((freq, idx) => {
      const cx = Math.round(freqToX(freq)) + 0.5;
      const isActive =
        (hoverTarget?.kind === 'xover' && hoverTarget.idx === idx) ||
        (dragRef.current?.kind === 'xover' && dragRef.current.idx === idx);
      const label = `${Math.round(freq)} Hz`;
      const tw = ctx.measureText(label).width;
      const pillW = Math.round(tw + 8);
      const pillX = clamp(Math.round(cx - pillW / 2), pad.left + 2, pad.left + plotW - pillW - 2);
      return { freq, idx, cx, isActive, label, pillW, pillX };
    });

    // Ensure adjacent crossover pills never collide
    for (let i = pills.length - 2; i >= 0; i--) {
      const next = pills[i + 1];
      const cur = pills[i];
      if (cur.pillX + cur.pillW + 4 > next.pillX) {
        cur.pillX = Math.max(pad.left + 2, next.pillX - cur.pillW - 4);
      }
    }

    for (const p of pills) {
      ctx.save();
      ctx.strokeStyle = p.isActive ? orange : borderStrong;
      ctx.lineWidth = p.isActive ? 1.5 : 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(p.cx, pad.top);
      ctx.lineTo(p.cx, pad.top + plotH);
      ctx.stroke();
      ctx.restore();

      const pillH = 14;
      const pillY = pad.top + 4;
      ctx.fillStyle = bgPanel;
      ctx.strokeStyle = p.isActive ? orange : borderStrong;
      ctx.lineWidth = 1;
      ctx.fillRect(p.pillX, pillY, p.pillW, pillH);
      ctx.strokeRect(p.pillX + 0.5, pillY + 0.5, p.pillW - 1, pillH - 1);

      ctx.fillStyle = p.isActive ? orange : textPrimary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.label, p.pillX + p.pillW / 2, pillY + pillH / 2 + 0.5);
    }

    // 4 Draggable hollow square band nodes
    const nodes = getBandNodeCoords(params);
    for (const id of C4_BAND_ORDER) {
      const pt = nodes[id];
      const isNodeActive =
        (hoverTarget?.kind === 'node' && hoverTarget.id === id) ||
        (dragRef.current?.kind === 'node' && dragRef.current.id === id);
      const boxSize = isNodeActive ? 9 : 7;
      const bx = Math.round(pt.x - boxSize / 2);
      const by = Math.round(pt.y - boxSize / 2);

      ctx.fillStyle = bgInset;
      ctx.fillRect(bx, by, boxSize, boxSize);
      ctx.strokeStyle = isNodeActive ? orange : textPrimary;
      ctx.lineWidth = 1.75;
      ctx.strokeRect(bx + 0.5, by + 0.5, boxSize - 1, boxSize - 1);
    }

    ctx.restore();

    // Plot outer border
    ctx.strokeStyle = borderStrong;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left + 0.5, pad.top + 0.5, plotW - 1, plotH - 1);

    // Y-axis dB labels
    ctx.font = '500 8.5px "JetBrains Mono", monospace';
    ctx.fillStyle = textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const db of dbTicks) {
      const y = dbToY(db);
      const txt = db > 0 ? `+${db}` : `${db}`;
      ctx.fillText(txt, pad.left - 4, y);
    }

    // X-axis frequency labels
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const xLabels: Array<{ f: number; txt: string }> = [
      { f: 16, txt: '16 Hz' },
      { f: 80, txt: '80 Hz' },
      { f: 250, txt: '250' },
      { f: 1000, txt: '1 kHz' },
      { f: 4000, txt: '4 kHz' },
      { f: 16000, txt: '16 kHz' },
    ];
    for (const item of xLabels) {
      const x = clamp(freqToX(item.f), pad.left + 12, pad.left + plotW - 14);
      ctx.fillText(item.txt, x, pad.top + plotH + 4);
    }
  }, [
    size,
    params,
    telemetry,
    hoverTarget,
    themeTick,
    pad.left,
    pad.top,
    plotW,
    plotH,
    dbToY,
    freqToX,
    xToFreq,
    getBandNodeCoords,
  ]);

  const hitTest = useCallback(
    (px: number, py: number) => {
      const nodes = getBandNodeCoords(params);
      for (const id of C4_BAND_ORDER) {
        const pt = nodes[id];
        if (Math.abs(px - pt.x) <= 10 && Math.abs(py - pt.y) <= 10) {
          return { kind: 'node' as const, id };
        }
      }
      const xovers = normalizeCrossovers(params.crossovers);
      for (let i = 0; i < 3; i++) {
        const cx = freqToX(xovers[i]);
        if (Math.abs(px - cx) <= 10 && py >= pad.top && py <= pad.top + plotH) {
          return { kind: 'xover' as const, idx: i as 0 | 1 | 2 };
        }
      }
      return null;
    },
    [params, getBandNodeCoords, freqToX, pad.top, plotH]
  );

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const hit = hitTest(px, py);
    if (!hit) return;

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (hit.kind === 'node') {
      dragRef.current = { kind: 'node', id: hit.id, alt: e.altKey };
      const b = params.bands[hit.id];
      setHudText(
        e.altKey
          ? `${b.label} RANGE ${formatSignedDb(b.rangeDb)}`
          : `${b.label} GAIN ${formatSignedDb(b.gainDb)}`
      );
    } else {
      dragRef.current = { kind: 'xover', idx: hit.idx };
      setHudText(`XOVER ${hit.idx + 1}: ${Math.round(params.crossovers[hit.idx])} Hz`);
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    const active = dragRef.current;
    if (!active) {
      setHoverTarget(hitTest(px, py));
      return;
    }

    if (active.kind === 'node') {
      if (active.alt || e.altKey) {
        const norm = clamp((py - pad.top) / plotH, 0, 1);
        const rangeVal = Number(clamp(12 - norm * 36, -24, 12).toFixed(1));
        onUpdateBand(active.id, { rangeDb: rangeVal });
        setHudText(`${params.bands[active.id].label} RANGE ${formatSignedDb(rangeVal)}`);
      } else {
        const gainVal = Number(clamp(yToDb(py), -18, 18).toFixed(1));
        onUpdateBand(active.id, { gainDb: gainVal });
        setHudText(`${params.bands[active.id].label} GAIN ${formatSignedDb(gainVal)}`);
      }
    } else {
      const f = xToFreq(px);
      const cur = [...params.crossovers] as [number, number, number];
      if (active.idx === 0) {
        cur[0] = Math.round(clamp(f, 20, Math.min(cur[1] / 1.15, cur[1] - 25)));
      } else if (active.idx === 1) {
        cur[1] = Math.round(
          clamp(f, Math.max(cur[0] * 1.15, cur[0] + 25), Math.min(cur[2] / 1.15, cur[2] - 40))
        );
      } else {
        cur[2] = Math.round(clamp(f, Math.max(cur[1] * 1.15, cur[1] + 40), 16000));
      }
      onUpdateParams({ crossovers: cur });
      setHudText(`XOVER ${active.idx + 1}: ${Math.round(cur[active.idx])} Hz`);
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setHudText(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleDoubleClick = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const hit = hitTest(px, py);
    if (!hit) return;

    if (hit.kind === 'node') {
      if (e.altKey) {
        onUpdateBand(hit.id, { rangeDb: BAND_DEFAULTS[hit.id].rangeDb });
      } else {
        onUpdateBand(hit.id, { gainDb: 0 });
      }
    } else {
      const next = [...params.crossovers] as [number, number, number];
      next[hit.idx] = DEFAULT_CROSSOVERS[hit.idx];
      onUpdateParams({ crossovers: normalizeCrossovers(next) });
    }
  };

  const cursorClass =
    hoverTarget?.kind === 'xover'
      ? 'cursor-ew-resize'
      : hoverTarget?.kind === 'node'
        ? 'cursor-ns-resize'
        : 'cursor-crosshair';

  return (
    <div ref={containerRef} className="relative w-full select-none" style={{ height }}>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          if (!dragRef.current) setHoverTarget(null);
        }}
        onDoubleClick={handleDoubleClick}
        title="Drag band squares vertically (Gain), Alt+drag (Range), Dbl-click to reset. Drag crossover pills horizontally."
        className={`block w-full h-full rounded-[4px] ${cursorClass}`}
        style={{ touchAction: 'none' }}
      />
      {hudText && (
        <div className="absolute right-3 top-2.5 px-1.5 py-0.5 rounded-[3px] bg-[var(--te-bg-panel)] border border-[var(--te-accent-orange)] font-mono-te text-[9px] font-semibold text-[var(--te-accent-orange)] pointer-events-none">
          {hudText}
        </div>
      )}
    </div>
  );
}

interface C4BandStripProps {
  band: C4BandParams;
  crossovers: [number, number, number];
  grDb: number;
  levelDb: number;
  sliderHeight?: number;
  onUpdate: (partial: Partial<C4BandParams>) => void;
}

function C4BandStrip({
  band,
  crossovers,
  grDb,
  levelDb,
  sliderHeight = 76,
  onUpdate,
}: C4BandStripProps) {
  const defaults = BAND_DEFAULTS[band.id];
  const levelNorm = clamp((levelDb + 48) / 60, 0, 1);
  const grNorm = clamp(Math.abs(grDb) / 18, 0, 1);

  return (
    <div className="flex flex-col items-center justify-between px-1.5 py-1 rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] min-w-[74px]">
      {/* Band Header */}
      <div className="flex flex-col items-center leading-tight w-full">
        <div className="flex items-center gap-1">
          <span
            className="inline-block w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: `var(${BAND_COLORS_VAR[band.id]})` }}
          />
          <span className="font-mono-te text-[10px] font-bold tracking-wider text-[var(--te-text-primary)]">
            {band.label}
          </span>
        </div>
        <span className="font-mono-te text-[8px] text-[var(--te-text-muted)] tabular-nums">
          {formatBandSubLabel(band.id, crossovers)}
        </span>
      </div>

      {/* S & BYP square toggles */}
      <div className="flex items-center gap-1 my-1">
        <button
          type="button"
          onClick={() => onUpdate({ solo: !band.solo })}
          title={`Solo ${band.label} band`}
          className={`w-[20px] h-[16px] text-[8.5px] font-mono-te font-bold rounded-[2px] border flex items-center justify-center cursor-pointer transition-colors ${
            band.solo
              ? 'bg-[var(--te-accent-teal)] border-[var(--te-accent-teal)] text-white'
              : 'bg-[var(--te-bg-elevated)] border-[var(--te-border)] text-[var(--te-text-secondary)] hover:border-[var(--te-border-strong)]'
          }`}
        >
          S
        </button>
        <button
          type="button"
          onClick={() => onUpdate({ bypass: !band.bypass })}
          title={`Bypass ${band.label} band`}
          className={`w-[26px] h-[16px] text-[8.5px] font-mono-te font-bold rounded-[2px] border flex items-center justify-center cursor-pointer transition-colors ${
            band.bypass
              ? 'bg-[var(--te-accent-orange)] border-[var(--te-accent-orange)] text-white'
              : 'bg-[var(--te-bg-elevated)] border-[var(--te-border)] text-[var(--te-text-secondary)] hover:border-[var(--te-border-strong)]'
          }`}
        >
          BYP
        </button>
      </div>

      {/* Thrsh Orange-thumb Vertical Fader + Vertical #00B884 Level/GR Meter */}
      <div className="flex items-center justify-center gap-1.5 my-0.5">
        <Fader
          value={band.thresholdDb}
          min={-48}
          max={12}
          step={0.5}
          defaultValue={defaults.thresholdDb}
          orientation="vertical"
          thumbColor="orange"
          height={sliderHeight}
          width={20}
          disabled={band.bypass}
          onChange={(v) => onUpdate({ thresholdDb: v })}
        />

        {/* Teal signal activity meter + subtle downward orange GR strip */}
        <div
          className="flex items-stretch gap-[2px]"
          title={`Threshold: ${band.thresholdDb.toFixed(1)} dB | GR: ${grDb.toFixed(1)} dB`}
        >
          <BarMeter
            level={band.bypass ? 0 : levelNorm}
            orientation="vertical"
            color="teal"
            width={6}
            height={sliderHeight}
          />
          <div
            className="relative rounded-[1px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] overflow-hidden"
            style={{ width: 3, height: sliderHeight }}
          >
            {grNorm > 0.01 && !band.bypass && (
              <div
                className="absolute top-0 left-0 right-0 bg-[var(--te-accent-orange)]"
                style={{ height: `${(grNorm * 100).toFixed(1)}%` }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Stacked Numeric Readouts (GAIN, RANGE, ATTK, REL) */}
      <div className="w-full grid grid-cols-1 gap-0.5 border-t border-[var(--te-border)] pt-1 mt-0.5">
        <DraggableNumericParam
          label="GAIN"
          value={band.gainDb}
          min={-18}
          max={18}
          step={0.1}
          defaultValue={0}
          format={formatSignedDb}
          disabled={band.bypass}
          onChange={(v) => onUpdate({ gainDb: v })}
        />
        <DraggableNumericParam
          label="RANGE"
          value={band.rangeDb}
          min={-24}
          max={12}
          step={0.5}
          defaultValue={defaults.rangeDb}
          format={formatSignedDb}
          disabled={band.bypass}
          onChange={(v) => onUpdate({ rangeDb: v })}
        />
        <DraggableNumericParam
          label="ATTK"
          value={band.attackMs}
          min={0.5}
          max={200}
          step={0.5}
          defaultValue={defaults.attackMs}
          format={formatMs}
          disabled={band.bypass}
          onChange={(v) => onUpdate({ attackMs: v })}
        />
        <DraggableNumericParam
          label="REL"
          value={band.releaseMs}
          min={5}
          max={1500}
          step={1}
          defaultValue={defaults.releaseMs}
          format={formatMs}
          disabled={band.bypass}
          onChange={(v) => onUpdate({ releaseMs: v })}
        />
      </div>
    </div>
  );
}

interface C4MasterColumnProps {
  params: MultibandC4Params;
  peakL: number;
  peakR: number;
  faderHeight?: number;
  onUpdateParams: (p: Partial<MultibandC4Params>) => void;
}

function C4MasterColumn({
  params,
  peakL,
  peakR,
  faderHeight = 96,
  onUpdateParams,
}: C4MasterColumnProps) {
  return (
    <div className="flex flex-col justify-between items-stretch gap-1.5 px-2 py-1.5 rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] min-w-[92px]">
      {/* RELEASE / BEHAVIOR / KNEE Switches */}
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-col items-center gap-0.5">
          <span className="font-mono-te text-[8px] tracking-wider uppercase text-[var(--te-text-muted)]">
            RELEASE
          </span>
          <button
            type="button"
            onClick={() =>
              onUpdateParams({
                releaseMode: params.releaseMode === 'ARC' ? 'MANUAL' : 'ARC',
              })
            }
            className="te-btn w-full py-0.5 text-[9.5px] font-semibold tracking-wider uppercase text-center"
            title="Toggle Auto Release Control (ARC) vs Manual release"
          >
            {params.releaseMode}
          </button>
        </div>

        <div className="flex flex-col items-center gap-0.5">
          <span className="font-mono-te text-[8px] tracking-wider uppercase text-[var(--te-text-muted)]">
            BEHAVIOR
          </span>
          <button
            type="button"
            onClick={() =>
              onUpdateParams({
                behavior: params.behavior === 'ELECTRO' ? 'OPTO' : 'ELECTRO',
              })
            }
            className="te-btn w-full py-0.5 text-[9.5px] font-semibold tracking-wider uppercase text-center"
            title="Toggle Electro vs Opto release curve"
          >
            {params.behavior}
          </button>
        </div>

        <div className="flex flex-col items-center gap-0.5">
          <span className="font-mono-te text-[8px] tracking-wider uppercase text-[var(--te-text-muted)]">
            KNEE
          </span>
          <button
            type="button"
            onClick={() =>
              onUpdateParams({
                knee: params.knee === 'SOFT' ? 'HARD' : 'SOFT',
              })
            }
            className="te-btn w-full py-0.5 text-[9.5px] font-semibold tracking-wider uppercase text-center"
            title="Toggle Soft vs Hard compression knee"
          >
            {params.knee}
          </button>
        </div>
      </div>

      {/* MASTER OUTPUT Fader + Dual Stereo Peak Bars */}
      <div className="flex flex-col items-center gap-1 border-t border-[var(--te-border)] pt-1.5">
        <span className="font-mono-te text-[8px] font-bold leading-tight tracking-wider uppercase text-center text-[var(--te-text-primary)]">
          MASTER
          <br />
          OUTPUT
        </span>
        <div className="flex items-center justify-center gap-2 mt-0.5">
          <Fader
            value={params.outputDb}
            min={-18}
            max={18}
            step={0.1}
            defaultValue={0}
            orientation="vertical"
            thumbColor="neutral"
            height={faderHeight}
            width={20}
            onChange={(v) => onUpdateParams({ outputDb: v })}
          />
          <div className="flex items-center gap-[3px]">
            <BarMeter
              level={peakL}
              peak={peakL}
              orientation="vertical"
              color="teal"
              width={7}
              height={faderHeight}
            />
            <BarMeter
              level={peakR}
              peak={peakR}
              orientation="vertical"
              color="teal"
              width={7}
              height={faderHeight}
            />
          </div>
        </div>
        <span className="font-mono-te text-[9px] text-[var(--te-text-secondary)] tabular-nums">
          {formatSignedDb(params.outputDb)}
        </span>
      </div>
    </div>
  );
}

/**
 * Compact inline bottom-left rack panel matching the TE-01 hardware reference layout.
 */
export function MultibandC4Rack({
  params,
  telemetry,
  onUpdateParams,
  onUpdateBand,
  onOpenExpanded,
  onRender,
}: MultibandC4RackProps) {
  const xovers = normalizeCrossovers(params.crossovers);

  return (
    <section
      className="te-panel flex flex-col overflow-hidden"
      aria-label="C4 Multiband Parametric Processor"
      data-testid="c4-rack-panel"
    >
      {/* Header Bar */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--te-border)] bg-[var(--te-bg-elevated)]">
        <div className="flex items-baseline gap-1.5 min-w-0 truncate">
          <span className="font-mono-te text-[11px] font-bold tracking-wider uppercase text-[var(--te-text-primary)]">
            C4 MULTIBAND PARAMETRIC PROCESSOR
          </span>
          <span className="font-mono-te text-[10px] tracking-wider uppercase text-[var(--te-text-muted)]">
            // 4-BAND DYNAMICS
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onUpdateParams({ bypass: !params.bypass })}
            data-testid="c4-rack-byp-btn"
            className={`px-2 py-0.5 text-[9.5px] font-mono-te font-semibold rounded-[3px] border cursor-pointer transition-colors ${
              params.bypass
                ? 'bg-[var(--te-accent-orange)] border-[var(--te-accent-orange)] text-white'
                : 'bg-[var(--te-bg-inset)] border-[var(--te-border)] text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)]'
            }`}
          >
            BYP
          </button>
          <button
            type="button"
            onClick={onRender}
            data-testid="c4-rack-render-btn"
            className="te-btn-orange px-2 py-0.5 text-[9.5px] tracking-wider uppercase"
          >
            RENDER
          </button>
          <button
            type="button"
            onClick={onOpenExpanded}
            data-testid="c4-rack-expand-btn"
            title="Open expanded C4 Multiband view with Master offsets, Q, presets & audition"
            className="te-btn px-2 py-0.5 text-[9.5px] flex items-center gap-1"
          >
            <IconExpand size={11} />
            <span>EXPAND</span>
          </button>
        </div>
      </div>

      {/* Rack Body: Left Canvas Graph | Middle 4 Band Strips | Right Master Column */}
      <div className="p-2.5 grid grid-cols-[minmax(240px,1.25fr)_auto_auto] gap-2 items-stretch bg-[var(--te-bg-panel)]">
        <div className="flex flex-col justify-center">
          <C4GraphCanvas
            params={params}
            telemetry={telemetry}
            height={252}
            onUpdateParams={onUpdateParams}
            onUpdateBand={onUpdateBand}
          />
        </div>

        <div className="grid grid-cols-4 gap-1.5 items-stretch">
          {C4_BAND_ORDER.map((id) => (
            <C4BandStrip
              key={id}
              band={params.bands[id]}
              crossovers={xovers}
              grDb={telemetry.bandGrDb[id]}
              levelDb={telemetry.bandLevelDb[id]}
              sliderHeight={74}
              onUpdate={(p) => onUpdateBand(id, p)}
            />
          ))}
        </div>

        <C4MasterColumn
          params={params}
          peakL={telemetry.outputPeakL}
          peakR={telemetry.outputPeakR}
          faderHeight={92}
          onUpdateParams={onUpdateParams}
        />
      </div>
    </section>
  );
}

interface OffsetStepperProps {
  label: string;
  value: number;
  step: number;
  min: number;
  max: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}

function MasterOffsetStepper({
  label,
  value,
  step,
  min,
  max,
  format,
  onChange,
}: OffsetStepperProps) {
  const applyDelta = (dir: 1 | -1) => {
    const next = clamp(value + dir * step, min, max);
    const dec = (step.toString().split('.')[1] ?? '').length;
    onChange(Number(next.toFixed(Math.min(3, dec + 1))));
  };

  return (
    <div className="flex flex-col items-center gap-1 rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-1.5 min-w-[74px]">
      <span className="font-mono-te text-[8.5px] font-semibold tracking-wider uppercase text-[var(--te-text-muted)]">
        {label}
      </span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => applyDelta(-1)}
          aria-label={`Decrease global ${label} offset`}
          className="te-btn w-5 h-5 text-[10px] flex items-center justify-center leading-none"
        >
          ▼
        </button>
        <button
          type="button"
          onClick={() => applyDelta(1)}
          aria-label={`Increase global ${label} offset`}
          className="te-btn w-5 h-5 text-[10px] flex items-center justify-center leading-none"
        >
          ▲
        </button>
      </div>
      <button
        type="button"
        onDoubleClick={() => onChange(0)}
        title="Double-click to reset global offset to 0"
        className={`font-mono-te text-[10px] font-semibold tabular-nums cursor-pointer bg-transparent border-0 p-0 ${
          Math.abs(value) > 1e-4 ? 'text-[var(--te-accent-orange)]' : 'text-[var(--te-text-primary)]'
        }`}
      >
        {format(value)}
      </button>
    </div>
  );
}

/**
 * Expanded full-featured Waves C4 overlay modal with Master global offset steppers,
 * Q knob, factory presets, real-time preview player, and Render to Buffer.
 */
export function MultibandC4Modal({
  isOpen,
  buffer,
  selection,
  params,
  telemetry,
  onUpdateParams,
  onUpdateBand,
  onRender,
  onClose,
}: MultibandC4ModalProps) {
  const hasSelection = Boolean(selection && selection.endSec - selection.startSec > 0.002);
  const [scope, setScope] = useState<'wholeFile' | 'selection'>('wholeFile');
  const [selectedPreset, setSelectedPreset] = useState<string>('Factory Default');
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [modalTelemetry, setModalTelemetry] = useState<C4MeterTelemetry>(telemetry);

  const playerRef = useRef<C4PreviewPlayer | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!hasSelection && scope === 'selection') {
      setScope('wholeFile');
    }
  }, [hasSelection, scope]);

  useEffect(() => {
    if (isPreviewing && playerRef.current) {
      playerRef.current.updateParams(params);
    }
  }, [isPreviewing, params]);

  useEffect(() => {
    if (!isPreviewing) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }
    const tick = () => {
      if (playerRef.current && playerRef.current.isPlaying()) {
        setModalTelemetry(playerRef.current.getTelemetry(params));
        rafRef.current = requestAnimationFrame(tick);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPreviewing, params]);

  useEffect(() => {
    if (!isOpen && isPreviewing) {
      playerRef.current?.stop();
      setIsPreviewing(false);
    }
  }, [isOpen, isPreviewing]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      playerRef.current?.dispose();
      playerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const activeTelemetry = useMemo(
    () => (isPreviewing ? modalTelemetry : telemetry),
    [isPreviewing, modalTelemetry, telemetry]
  );

  if (!isOpen) return null;

  const xovers = normalizeCrossovers(params.crossovers);

  const handlePresetChange = (presetName: string) => {
    setSelectedPreset(presetName);
    const preset = C4_PRESETS.find((p) => p.name === presetName);
    if (!preset) return;
    onUpdateParams({
      crossovers: [...preset.crossovers] as [number, number, number],
      q: preset.q,
      releaseMode: preset.releaseMode,
      behavior: preset.behavior,
      knee: preset.knee,
      outputDb: preset.outputDb,
      masterOffsets: { thresholdDb: 0, gainDb: 0, rangeDb: 0, attackMs: 0, releaseMs: 0 },
    });
    for (const id of C4_BAND_ORDER) {
      onUpdateBand(id, {
        ...preset.bands[id],
        solo: false,
        bypass: false,
      });
    }
  };

  const handleTogglePreview = async () => {
    if (!buffer) return;
    if (isPreviewing) {
      playerRef.current?.stop();
      setIsPreviewing(false);
      return;
    }
    if (!playerRef.current) {
      playerRef.current = new C4PreviewPlayer();
    }
    const sel = hasSelection && scope === 'selection' ? selection : null;
    await playerRef.current.start(buffer, params, sel);
    setIsPreviewing(true);
  };

  const handleRender = () => {
    if (!buffer) return;
    if (isPreviewing) {
      playerRef.current?.stop();
      setIsPreviewing(false);
    }
    const useSel = hasSelection && scope === 'selection' && selection;
    const src = useSel ? sliceBufferSnapshot(buffer, selection.startSec, selection.endSec) : buffer;
    const { output } = processMultibandC4Offline(src, params);
    onRender(output, useSel ? 'selection' : 'wholeFile');
    onClose();
  };

  const updateOffset = (key: keyof MultibandC4Params['masterOffsets'], val: number) => {
    onUpdateParams({
      masterOffsets: {
        ...params.masterOffsets,
        [key]: val,
      },
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="C4 Multiband Parametric Processor Expanded"
      data-testid="c4-expanded-modal"
    >
      <div className="te-panel w-full max-w-[1040px] shadow-[var(--te-shadow-floating)] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--te-border)] bg-[var(--te-bg-elevated)]">
          <div className="flex items-center gap-3">
            <span className="inline-block w-2 h-2 rounded-full bg-[var(--te-accent-teal)]" />
            <div className="flex items-baseline gap-2">
              <h2 className="font-mono-te text-xs font-bold tracking-wider uppercase text-[var(--te-text-primary)] m-0">
                C4 MULTIBAND PARAMETRIC PROCESSOR
              </h2>
              <span className="font-mono-te text-[10px] tracking-wider uppercase text-[var(--te-text-muted)]">
                // LR24 PHASE-ALIGNED 4-BAND DYNAMICS
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <label className="flex items-center gap-1.5 font-mono-te text-[10px] text-[var(--te-text-secondary)]">
              <span>PRESET:</span>
              <select
                value={selectedPreset}
                onChange={(e) => handlePresetChange(e.target.value)}
                data-testid="c4-preset-select"
                className="bg-[var(--te-bg-inset)] border border-[var(--te-border-strong)] rounded-[4px] px-2 py-1 text-[10px] font-mono-te text-[var(--te-text-primary)] outline-none cursor-pointer"
              >
                {C4_PRESETS.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => onUpdateParams({ bypass: !params.bypass })}
              className={`px-2.5 py-1 text-[10px] font-mono-te font-semibold rounded-[4px] border cursor-pointer ${
                params.bypass
                  ? 'bg-[var(--te-accent-orange)] border-[var(--te-accent-orange)] text-white'
                  : 'bg-[var(--te-bg-inset)] border-[var(--te-border-strong)] text-[var(--te-accent-teal)]'
              }`}
            >
              {params.bypass ? 'BYPASSED' : 'ACTIVE'}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close C4 Multiband Modal"
              className="te-btn p-1 text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)]"
            >
              <IconClose size={15} />
            </button>
          </div>
        </div>

        {/* Main Body */}
        <div className="p-4 flex flex-col gap-3 bg-[var(--te-bg-panel)]">
          {/* Interactive Graph */}
          <C4GraphCanvas
            params={params}
            telemetry={activeTelemetry}
            height={230}
            onUpdateParams={onUpdateParams}
            onUpdateBand={onUpdateBand}
          />

          {/* Middle Controls: 4 Band Strips + Master Global Offsets + Q Knob + Master Output */}
          <div className="grid grid-cols-[1fr_auto_auto] gap-3 items-stretch">
            <div className="grid grid-cols-4 gap-2">
              {C4_BAND_ORDER.map((id) => (
                <C4BandStrip
                  key={id}
                  band={params.bands[id]}
                  crossovers={xovers}
                  grDb={activeTelemetry.bandGrDb[id]}
                  levelDb={activeTelemetry.bandLevelDb[id]}
                  sliderHeight={92}
                  onUpdate={(p) => onUpdateBand(id, p)}
                />
              ))}
            </div>

            {/* Master Global Offset Steppers + Q Knob */}
            <div className="flex flex-col justify-between gap-2 rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-te text-[9px] font-bold tracking-wider uppercase text-[var(--te-text-secondary)]">
                  MASTER GLOBAL OFFSETS
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateParams({
                      masterOffsets: {
                        thresholdDb: 0,
                        gainDb: 0,
                        rangeDb: 0,
                        attackMs: 0,
                        releaseMs: 0,
                      },
                    })
                  }
                  className="te-btn px-1.5 py-0.5 text-[8.5px]"
                >
                  ZERO ALL
                </button>
              </div>

              <div className="grid grid-cols-5 gap-1.5">
                <MasterOffsetStepper
                  label="THRSH"
                  value={params.masterOffsets.thresholdDb}
                  step={1}
                  min={-24}
                  max={24}
                  format={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
                  onChange={(v) => updateOffset('thresholdDb', v)}
                />
                <MasterOffsetStepper
                  label="GAIN"
                  value={params.masterOffsets.gainDb}
                  step={0.5}
                  min={-12}
                  max={12}
                  format={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
                  onChange={(v) => updateOffset('gainDb', v)}
                />
                <MasterOffsetStepper
                  label="RANGE"
                  value={params.masterOffsets.rangeDb}
                  step={0.5}
                  min={-12}
                  max={12}
                  format={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
                  onChange={(v) => updateOffset('rangeDb', v)}
                />
                <MasterOffsetStepper
                  label="ATTK"
                  value={params.masterOffsets.attackMs}
                  step={1}
                  min={-50}
                  max={50}
                  format={(v) => `${v >= 0 ? '+' : ''}${Math.round(v)}ms`}
                  onChange={(v) => updateOffset('attackMs', v)}
                />
                <MasterOffsetStepper
                  label="REL"
                  value={params.masterOffsets.releaseMs}
                  step={10}
                  min={-200}
                  max={200}
                  format={(v) => `${v >= 0 ? '+' : ''}${Math.round(v)}ms`}
                  onChange={(v) => updateOffset('releaseMs', v)}
                />
              </div>

              {/* Q Knob + Crossover Frequencies Summary */}
              <div className="flex items-center justify-between gap-4 border-t border-[var(--te-border)] pt-2">
                <div className="flex items-center gap-3">
                  <Knob
                    label="CROSSOVER Q"
                    value={params.q}
                    min={0.25}
                    max={2.0}
                    step={0.05}
                    defaultValue={0.5}
                    size={46}
                    accent="teal"
                    formatValue={(v) => v.toFixed(2)}
                    onChange={(v) => onUpdateParams({ q: v })}
                  />
                  <div className="flex flex-col gap-1 font-mono-te text-[9.5px] text-[var(--te-text-secondary)]">
                    <span className="text-[8.5px] uppercase text-[var(--te-text-muted)]">
                      CROSSOVER POINTS (LR24)
                    </span>
                    <div className="flex items-center gap-2 tabular-nums">
                      <span>X1: {Math.round(xovers[0])} Hz</span>
                      <span>·</span>
                      <span>X2: {Math.round(xovers[1])} Hz</span>
                      <span>·</span>
                      <span>X3: {Math.round(xovers[2])} Hz</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <C4MasterColumn
              params={params}
              peakL={activeTelemetry.outputPeakL}
              peakR={activeTelemetry.outputPeakR}
              faderHeight={110}
              onUpdateParams={onUpdateParams}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-[var(--te-border)] bg-[var(--te-bg-elevated)]">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={!buffer}
              onClick={handleTogglePreview}
              data-testid="c4-modal-preview-btn"
              className={`te-btn px-3 py-1.5 text-[11px] flex items-center gap-1.5 ${
                isPreviewing
                  ? 'border-[var(--te-accent-orange)] text-[var(--te-accent-orange)]'
                  : ''
              }`}
            >
              {isPreviewing ? <IconStop size={13} /> : <IconPlay size={13} />}
              <span>{isPreviewing ? 'STOP AUDITION' : 'AUDITION C4'}</span>
            </button>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] p-0.5 gap-0.5">
              <button
                type="button"
                onClick={() => setScope('wholeFile')}
                className={`px-2.5 py-1 text-[10px] font-mono-te font-semibold rounded-[3px] cursor-pointer ${
                  scope === 'wholeFile'
                    ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                    : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-primary)]'
                }`}
              >
                WHOLE FILE
              </button>
              <button
                type="button"
                disabled={!hasSelection}
                onClick={() => setScope('selection')}
                className={`px-2.5 py-1 text-[10px] font-mono-te font-semibold rounded-[3px] ${
                  !hasSelection
                    ? 'opacity-40 cursor-not-allowed text-[var(--te-text-muted)]'
                    : scope === 'selection'
                      ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)] cursor-pointer'
                      : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-primary)] cursor-pointer'
                }`}
              >
                SELECTION
              </button>
            </div>

            <button
              type="button"
              disabled={!buffer}
              onClick={handleRender}
              data-testid="c4-modal-render-btn"
              className="te-btn-orange px-4 py-1.5 text-[11px] tracking-wider uppercase"
            >
              RENDER TO BUFFER
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
