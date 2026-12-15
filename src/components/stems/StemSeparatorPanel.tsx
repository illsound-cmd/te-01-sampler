import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ExportFormat,
  StemEngineMode,
  StemTrack,
  StemType,
} from '../../types/audio';
import { Fader } from '../ui/Fader';
import { BarMeter } from '../ui/VUMeter';
import { IconExport, IconPlay, IconStop } from '../ui/TEIcons';

export interface StemSeparatorPanelProps {
  hasBuffer: boolean;
  stems: Record<StemType, StemTrack>;
  status: 'idle' | 'separating' | 'ready' | 'error';
  progress: number;
  engine: StemEngineMode;
  stemsPlaying: boolean;
  error: string | null;
  onSeparate: () => void;
  onUpdateStem: (id: StemType, partial: Partial<StemTrack>) => void;
  onToggleStemsPlay: () => void;
  onSendToEditor: (id: StemType) => void;
  onExportStem: (id: StemType, format: ExportFormat) => void;
  onExportAllStems: (format: ExportFormat) => void;
}

const STEM_ORDER: readonly StemType[] = ['drums', 'bass', 'vocals', 'other'] as const;

interface StemMiniWaveformProps {
  peaks: number[];
  muted: boolean;
  separating: boolean;
  label: string;
}

function StemMiniWaveform({
  peaks,
  muted,
  separating,
  label,
}: StemMiniWaveformProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: 180,
    height: 32,
  });
  const [themeTick, setThemeTick] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(60, Math.floor(entry.contentRect.width));
      const h = Math.max(24, Math.floor(entry.contentRect.height));
      setSize((prev) =>
        prev.width === w && prev.height === h ? prev : { width: w, height: h }
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
      return;
    }
    const mo = new MutationObserver(() => setThemeTick((t) => t + 1));
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => mo.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const { width, height } = size;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const styles =
      typeof document !== 'undefined'
        ? getComputedStyle(document.documentElement)
        : null;
    const bgInset = styles?.getPropertyValue('--te-bg-inset').trim() || '#0B0B0B';
    const centerColor =
      styles?.getPropertyValue('--te-wave-center').trim() || '#242424';
    const waveFill =
      styles?.getPropertyValue('--te-wave-fill').trim() || '#E3E3DE';
    const borderSubtle =
      styles?.getPropertyValue('--te-border').trim() || '#282828';

    ctx.fillStyle = bgInset;
    ctx.fillRect(0, 0, width, height);

    const midY = height / 2;

    // Subtle horizontal centerline
    ctx.fillStyle = peaks.length > 0 ? centerColor : borderSubtle;
    ctx.fillRect(0, Math.round(midY) - 0.5, width, 1);

    if (peaks.length === 0) {
      return;
    }

    const padX = 4;
    const drawW = Math.max(1, width - padX * 2);
    const maxAmp = Math.max(2, midY - 3);
    const barStep = 2; // 1.5px bar + 0.5px crisp gap
    const numBars = Math.max(8, Math.floor(drawW / barStep));

    ctx.save();
    ctx.globalAlpha = muted ? 0.28 : separating ? 0.55 : 0.94;
    ctx.fillStyle = waveFill;

    for (let b = 0; b < numBars; b++) {
      const peakPos = (b / Math.max(1, numBars - 1)) * (peaks.length - 1);
      const lo = Math.floor(peakPos);
      const hi = Math.min(peaks.length - 1, lo + 1);
      const frac = peakPos - lo;
      const amp = Math.max(
        0,
        Math.min(1, peaks[lo] * (1 - frac) + peaks[hi] * frac)
      );
      const halfBar = Math.max(0.75, amp * maxAmp);
      const x = padX + b * barStep;
      ctx.fillRect(x, midY - halfBar, 1.4, halfBar * 2);
    }

    ctx.restore();
  }, [peaks, muted, separating, size, themeTick]);

  return (
    <div
      ref={containerRef}
      className="relative flex-1 min-w-[92px] h-[32px] rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] overflow-hidden"
      aria-label={`${label} stem waveform`}
    >
      <canvas
        ref={canvasRef}
        className="block w-full h-full"
        style={{ width: '100%', height: '100%' }}
      />
    </div>
  );
}

function getEngineLabel(engine: StemEngineMode): {
  text: string;
  online: boolean;
  hint: string;
} {
  switch (engine) {
    case 'htdemucs':
      return {
        text: 'MODEL: HTDEMUCS v4 [LOCAL CACHE]',
        online: true,
        hint: 'Connected to local Python HTDemucs v4 backend',
      };
    case 'spectral-server':
      return {
        text: 'MODEL: SPECTRAL SERVER [LOCAL CACHE]',
        online: true,
        hint: 'Connected to local FastAPI spectral separation worker',
      };
    case 'browser-dsp':
    default:
      return {
        text: 'MODEL: HTDEMUCS v4 [BROWSER DSP]',
        online: false,
        hint: 'Local backend offline — using browser LR24 + Mid/Side DSP engine',
      };
  }
}

export function StemSeparatorPanel({
  hasBuffer,
  stems,
  status,
  progress,
  engine,
  stemsPlaying,
  error,
  onSeparate,
  onUpdateStem,
  onToggleStemsPlay,
  onSendToEditor,
  onExportStem,
  onExportAllStems,
}: StemSeparatorPanelProps) {
  const [exportFormat, setExportFormat] = useState<ExportFormat>('wav16');

  const isSeparating = status === 'separating';
  const clampedProgress = Math.max(0, Math.min(100, Math.round(progress)));

  const anySolo = useMemo(
    () => STEM_ORDER.some((id) => stems[id]?.solo),
    [stems]
  );

  const hasReadyStems = useMemo(
    () =>
      status === 'ready' ||
      STEM_ORDER.some((id) => Boolean(stems[id]?.buffer)),
    [status, stems]
  );

  const engineMeta = getEngineLabel(engine);
  const formatExtLabel = exportFormat === 'mp3' ? 'MP3' : 'WAV';

  return (
    <section
      className="te-panel flex flex-col justify-between h-full min-h-0 overflow-hidden select-none"
      data-testid="stem-separator-panel"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--te-border)] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0 truncate">
          <span className="font-mono-te text-[11px] font-semibold tracking-wider uppercase text-[var(--te-text-primary)]">
            STEM SEPARATION
          </span>
          <span className="font-mono-te text-[11px] tracking-wider uppercase text-[var(--te-text-muted)]">
            // 4-STEM AI SPLIT
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {hasReadyStems && (
            <button
              type="button"
              onClick={onToggleStemsPlay}
              data-testid="stems-play-toggle"
              className={`te-btn inline-flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase ${
                stemsPlaying
                  ? '!border-[var(--te-accent-orange)] !text-[var(--te-accent-orange)]'
                  : ''
              }`}
              title={stemsPlaying ? 'Stop stem mixer preview' : 'Play 4-stem mix preview'}
            >
              {stemsPlaying ? (
                <>
                  <IconStop size={11} />
                  <span>STOP</span>
                </>
              ) : (
                <>
                  <IconPlay size={11} />
                  <span>PLAY STEMS</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Subheader: Engine readout + SEPARATE STEMS button */}
      <div className="relative px-3 pt-2 pb-1.5 flex items-center justify-between gap-3 shrink-0">
        <div
          className="flex items-center gap-2 min-w-0"
          title={engineMeta.hint}
          data-testid="stem-engine-status"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              engineMeta.online
                ? 'bg-[var(--te-accent-teal)]'
                : 'bg-[var(--te-accent-orange)]'
            }`}
          />
          <span className="font-mono-te text-[10px] tracking-wider uppercase text-[var(--te-text-secondary)] truncate">
            {engineMeta.text}
          </span>
        </div>

        <button
          type="button"
          disabled={!hasBuffer || isSeparating}
          onClick={onSeparate}
          data-testid="separate-stems-btn"
          className="te-btn-orange relative overflow-hidden px-3 py-1.5 text-[10px] tracking-wider uppercase shrink-0"
        >
          {isSeparating && (
            <span
              className="absolute inset-y-0 left-0 bg-white/20 transition-all duration-150"
              style={{ width: `${clampedProgress}%` }}
            />
          )}
          <span className="relative z-10">
            {isSeparating ? `SEPARATING ${clampedProgress}%` : 'SEPARATE STEMS'}
          </span>
        </button>

        {/* Subheader progress hairline while separating */}
        {isSeparating && (
          <div className="absolute left-3 right-3 bottom-0 h-[2px] bg-[var(--te-bg-inset)] rounded-full overflow-hidden">
            <div
              className="h-full bg-[var(--te-accent-orange)] transition-all duration-150"
              style={{ width: `${clampedProgress}%` }}
            />
          </div>
        )}
      </div>

      {/* 4 Stem Mixer Rows */}
      <div className="flex-1 min-h-0 flex flex-col justify-center gap-1.5 px-3 py-1.5">
        {STEM_ORDER.map((stemId) => {
          const stem = stems[stemId];
          if (!stem) return null;

          const effectiveMuted = stem.mute || (anySolo && !stem.solo);
          const hasStemBuf = Boolean(stem.buffer);
          const meterL = effectiveMuted ? 0 : stem.levelL;
          const meterR = effectiveMuted ? 0 : stem.levelR;

          return (
            <div
              key={stem.id}
              data-testid={`stem-row-${stem.id}`}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)]"
            >
              {/* Fixed-width Stem Label */}
              <span
                className={`w-[54px] shrink-0 font-mono-te text-[10px] font-semibold tracking-wider uppercase ${
                  effectiveMuted
                    ? 'text-[var(--te-text-muted)]'
                    : 'text-[var(--te-text-primary)]'
                }`}
              >
                {stem.label}
              </span>

              {/* Mini-Waveform Canvas Well */}
              <StemMiniWaveform
                peaks={stem.peaks}
                muted={effectiveMuted}
                separating={isSeparating}
                label={stem.label}
              />

              {/* Horizontal Gain Fader (0..1.5, default 1.0) */}
              <div className="shrink-0 flex items-center">
                <Fader
                  orientation="horizontal"
                  thumbColor="neutral"
                  min={0}
                  max={1.5}
                  step={0.01}
                  defaultValue={1.0}
                  value={stem.volume}
                  width={76}
                  height={22}
                  disabled={isSeparating}
                  onChange={(val) => onUpdateStem(stem.id, { volume: val })}
                />
              </div>

              {/* Solo & Mute Square Toggles */}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  aria-pressed={stem.solo}
                  data-testid={`stem-solo-${stem.id}`}
                  title={`Solo ${stem.label}`}
                  onClick={() => onUpdateStem(stem.id, { solo: !stem.solo })}
                  className={`w-[22px] h-[22px] rounded-[3px] border font-mono-te text-[10px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                    stem.solo
                      ? 'bg-[var(--te-accent-teal)] border-[var(--te-accent-teal)] text-white'
                      : 'bg-[var(--te-bg-elevated)] border-[var(--te-border)] text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)] hover:border-[var(--te-border-strong)]'
                  }`}
                >
                  S
                </button>
                <button
                  type="button"
                  aria-pressed={stem.mute}
                  data-testid={`stem-mute-${stem.id}`}
                  title={`Mute ${stem.label}`}
                  onClick={() => onUpdateStem(stem.id, { mute: !stem.mute })}
                  className={`w-[22px] h-[22px] rounded-[3px] border font-mono-te text-[10px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                    stem.mute
                      ? 'bg-[var(--te-accent-orange)] border-[var(--te-accent-orange)] text-white'
                      : 'bg-[var(--te-bg-elevated)] border-[var(--te-border)] text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)] hover:border-[var(--te-border-strong)]'
                  }`}
                >
                  M
                </button>
              </div>

              {/* Dual Stacked Horizontal Level Bars */}
              <div
                className="flex flex-col gap-[3px] shrink-0"
                title={`${stem.label} stereo output meter`}
              >
                <BarMeter
                  orientation="horizontal"
                  width={54}
                  height={5}
                  color="orange"
                  level={meterL}
                  peak={meterL}
                />
                <BarMeter
                  orientation="horizontal"
                  width={54}
                  height={5}
                  color="orange"
                  level={meterR}
                  peak={meterR}
                />
              </div>

              {/* Send to Editor + Compact Stem Export */}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={!hasStemBuf || isSeparating}
                  onClick={() => onSendToEditor(stem.id)}
                  data-testid={`stem-send-${stem.id}`}
                  className="te-btn px-2 py-1 text-[9px] font-semibold tracking-wider uppercase whitespace-nowrap"
                  title={`Load ${stem.label} stem into waveform editor`}
                >
                  SEND TO EDITOR
                </button>
                <button
                  type="button"
                  disabled={!hasStemBuf || isSeparating}
                  onClick={() => onExportStem(stem.id, exportFormat)}
                  data-testid={`stem-export-${stem.id}`}
                  className="te-btn px-1.5 py-1 inline-flex items-center justify-center"
                  title={`Export ${stem.label} stem (${formatExtLabel})`}
                  aria-label={`Export ${stem.label} (${formatExtLabel})`}
                >
                  <IconExport size={12} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Bottom Footer */}
      <div className="px-3 py-2 border-t border-[var(--te-border)] flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0 truncate font-mono-te text-[10px] tracking-wider uppercase">
          {status === 'error' && error ? (
            <span className="text-[var(--te-accent-orange)]" data-testid="stems-error-msg">
              ERR // {error}
            </span>
          ) : isSeparating ? (
            <span className="text-[var(--te-text-secondary)]">
              SPLITTING STEMS // {clampedProgress}%
            </span>
          ) : hasReadyStems ? (
            <span className="text-[var(--te-text-muted)]">
              4 STEMS READY · SOLO / MUTE / GAIN LIVE
            </span>
          ) : (
            <span className="text-[var(--te-text-muted)]">
              IDLE · CLICK SEPARATE STEMS TO SPLIT
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Format Toggle: WAV / MP3 */}
          <div
            className="inline-flex rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] p-[1px]"
            role="group"
            aria-label="Stem export format"
          >
            <button
              type="button"
              onClick={() => setExportFormat('wav16')}
              data-testid="stem-format-wav"
              className={`px-1.5 py-0.5 rounded-[3px] font-mono-te text-[9px] font-semibold uppercase cursor-pointer transition-colors ${
                exportFormat !== 'mp3'
                  ? 'bg-[var(--te-bg-elevated)] text-[var(--te-text-primary)] border border-[var(--te-border)]'
                  : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)] border border-transparent'
              }`}
            >
              WAV
            </button>
            <button
              type="button"
              onClick={() => setExportFormat('mp3')}
              data-testid="stem-format-mp3"
              className={`px-1.5 py-0.5 rounded-[3px] font-mono-te text-[9px] font-semibold uppercase cursor-pointer transition-colors ${
                exportFormat === 'mp3'
                  ? 'bg-[var(--te-bg-elevated)] text-[var(--te-text-primary)] border border-[var(--te-border)]'
                  : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)] border border-transparent'
              }`}
            >
              MP3
            </button>
          </div>

          <button
            type="button"
            disabled={!hasReadyStems || isSeparating}
            onClick={() => onExportAllStems(exportFormat)}
            data-testid="export-all-stems-btn"
            className="te-btn px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase whitespace-nowrap"
          >
            EXPORT ALL STEMS ({formatExtLabel})
          </button>
        </div>
      </div>
    </section>
  );
}
