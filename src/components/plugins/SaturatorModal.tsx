import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AudioBufferSnapshot,
  SaturatorMeterSource,
  SaturatorOutputStage,
  SaturatorParams,
} from '../../types/audio';
import {
  SATURATOR_SHAPES,
  SaturatorPreviewPlayer,
  processSaturatorOffline,
  waveshapeSample,
  type SaturatorMeters,
} from '../../audio/dsp/saturator/SaturatorDSP';
import { Knob } from '../ui/Knob';
import { AnalogVUMeter } from '../ui/VUMeter';
import { IconClose, IconPlay, IconStop } from '../ui/TEIcons';

export interface SaturatorModalProps {
  isOpen: boolean;
  buffer: AudioBufferSnapshot | null;
  selection: { startSec: number; endSec: number } | null;
  params: SaturatorParams;
  onChange: (partial: Partial<SaturatorParams>) => void;
  onRender: (result: AudioBufferSnapshot, scope: 'wholeFile' | 'selection') => void;
  onClose: () => void;
}

const METER_SOURCES: readonly SaturatorMeterSource[] = ['PRE', 'DRV', 'POST'];
const OUTPUT_STAGES: readonly { id: SaturatorOutputStage; hint: string }[] = [
  { id: 'LIM', hint: '-0.3 dBFS' },
  { id: 'SAT', hint: 'SOFT CLIP' },
  { id: 'OFF', hint: 'CLEAN' },
];

const IDLE_METERS: SaturatorMeters = {
  preVuL: -24,
  preVuR: -24,
  drvVuL: -24,
  drvVuR: -24,
  postVuL: -24,
  postVuR: -24,
};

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

export function SaturatorModal({
  isOpen,
  buffer,
  selection,
  params,
  onChange,
  onRender,
  onClose,
}: SaturatorModalProps) {
  const hasSelection = Boolean(selection && selection.endSec - selection.startSec > 0.002);
  const [scope, setScope] = useState<'wholeFile' | 'selection'>('wholeFile');
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [liveMeters, setLiveMeters] = useState<SaturatorMeters>(IDLE_METERS);
  const [isRendering, setIsRendering] = useState(false);

  const playerRef = useRef<SaturatorPreviewPlayer | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!hasSelection && scope === 'selection') {
      setScope('wholeFile');
    }
  }, [hasSelection, scope]);

  // Update live preview player parameters smoothly as knobs change
  useEffect(() => {
    if (isPreviewing && playerRef.current) {
      playerRef.current.updateParams(params);
    }
  }, [isPreviewing, params]);

  // 60fps VU telemetry polling during Web Audio auditioning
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
        setLiveMeters(playerRef.current.getMeters());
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
  }, [isPreviewing]);

  // Stop auditioning cleanly when modal closes or unmounts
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
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const transferSvgPath = useMemo(() => {
    const w = 132;
    const h = 58;
    const pts: string[] = [];
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const xNorm = (i / steps) * 2 - 1;
      const yVal = params.bypass
        ? xNorm
        : waveshapeSample(xNorm, params.shape, params.saturation);
      const px = (i / steps) * w;
      const py = h / 2 - Math.max(-1.1, Math.min(1.1, yVal)) * (h * 0.42);
      pts.push(`${i === 0 ? 'M' : 'L'} ${px.toFixed(1)} ${py.toFixed(1)}`);
    }
    return pts.join(' ');
  }, [params.bypass, params.shape, params.saturation]);

  if (!isOpen) return null;

  const activeMeters = isPreviewing ? liveMeters : IDLE_METERS;
  const vuLeft =
    params.meterSource === 'PRE'
      ? activeMeters.preVuL
      : params.meterSource === 'DRV'
        ? activeMeters.drvVuL
        : activeMeters.postVuL;
  const vuRight =
    params.meterSource === 'PRE'
      ? activeMeters.preVuR
      : params.meterSource === 'DRV'
        ? activeMeters.drvVuR
        : activeMeters.postVuR;

  const handleTogglePreview = async () => {
    if (!buffer) return;
    if (isPreviewing) {
      playerRef.current?.stop();
      setIsPreviewing(false);
      return;
    }
    if (!playerRef.current) {
      playerRef.current = new SaturatorPreviewPlayer();
    }
    const selRange = hasSelection && scope === 'selection' ? selection : null;
    await playerRef.current.start(buffer, params, selRange);
    setIsPreviewing(true);
  };

  const handleRender = () => {
    if (!buffer || isRendering) return;
    setIsRendering(true);
    if (isPreviewing) {
      playerRef.current?.stop();
      setIsPreviewing(false);
    }

    const useSelection = hasSelection && scope === 'selection' && selection;
    const sourceTarget = useSelection
      ? sliceBufferSnapshot(buffer, selection.startSec, selection.endSec)
      : buffer;
    const { output } = processSaturatorOffline(sourceTarget, params);
    setIsRendering(false);
    onRender(output, useSelection ? 'selection' : 'wholeFile');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="PSP Saturator Analog Harmonic Processor"
      data-testid="saturator-modal"
    >
      <div className="te-panel w-full max-w-[820px] shadow-[var(--te-shadow-floating)] overflow-hidden flex flex-col">
        {/* Hardware Header */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--te-border)] bg-[var(--te-bg-elevated)]">
          <div className="flex items-center gap-3">
            <span className="inline-block w-2 h-2 rounded-full bg-[var(--te-accent-orange)]" />
            <div className="flex items-baseline gap-2">
              <h2 className="font-mono-te text-xs font-bold tracking-wider uppercase text-[var(--te-text-primary)] m-0">
                PSP SATURATOR
              </h2>
              <span className="font-mono-te text-[10px] tracking-wider uppercase text-[var(--te-text-muted)]">
                // ANALOG HARMONIC SHAPING · 4X OVERSAMPLED
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChange({ bypass: !params.bypass })}
              data-testid="saturator-bypass-btn"
              className={`px-2.5 py-1 text-[10px] font-mono-te font-semibold rounded-[4px] border transition-colors cursor-pointer ${
                params.bypass
                  ? 'bg-[var(--te-accent-orange)] border-[var(--te-accent-orange)] text-white'
                  : 'bg-[var(--te-bg-inset)] border-[var(--te-border-strong)] text-[var(--te-accent-teal)]'
              }`}
            >
              {params.bypass ? 'BYPASSED' : 'PROC ON'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Saturator"
              className="te-btn p-1 text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)]"
            >
              <IconClose size={15} />
            </button>
          </div>
        </div>

        {/* Main Faceplate */}
        <div className="p-4 flex flex-col gap-3.5 bg-[var(--te-bg-panel)]">
          {/* Top Row: Dual Analog VU Meters + PRE/DRV/POST + Transfer Curve Scope */}
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 p-3 rounded-[5px] border border-[var(--te-border)] bg-[var(--te-bg-inset)]">
            <div className="flex justify-center">
              <AnalogVUMeter
                label="LEFT"
                valueDb={vuLeft}
                minDb={-20}
                maxDb={3}
                width={205}
                height={104}
              />
            </div>

            <div className="flex flex-col items-center gap-2">
              <span className="font-mono-te text-[9px] tracking-wider uppercase text-[var(--te-text-muted)]">
                METER TAP
              </span>
              <div className="flex rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] p-0.5 gap-0.5">
                {METER_SOURCES.map((src) => {
                  const active = params.meterSource === src;
                  return (
                    <button
                      key={src}
                      type="button"
                      onClick={() => onChange({ meterSource: src })}
                      className={`px-2 py-1 text-[10px] font-mono-te font-semibold rounded-[3px] cursor-pointer transition-colors ${
                        active
                          ? 'bg-[var(--te-accent-orange)] text-white'
                          : 'text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)]'
                      }`}
                    >
                      {src}
                    </button>
                  );
                })}
              </div>

              {/* Transfer curve live SVG */}
              <div
                className="relative rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] px-1.5 py-1"
                title="Live 4x waveshaping transfer curve"
              >
                <svg width={132} height={58} viewBox="0 0 132 58" className="block">
                  <line x1={0} y1={29} x2={132} y2={29} stroke="var(--te-grid-line)" strokeWidth={1} />
                  <line x1={66} y1={0} x2={66} y2={58} stroke="var(--te-grid-line)" strokeWidth={1} />
                  <line
                    x1={0}
                    y1={53}
                    x2={132}
                    y2={5}
                    stroke="var(--te-border-strong)"
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                  <path
                    d={transferSvgPath}
                    fill="none"
                    stroke={params.bypass ? 'var(--te-text-muted)' : 'var(--te-accent-orange)'}
                    strokeWidth={1.75}
                  />
                </svg>
              </div>
            </div>

            <div className="flex justify-center">
              <AnalogVUMeter
                label="RIGHT"
                valueDb={vuRight}
                minDb={-20}
                maxDb={3}
                width={205}
                height={104}
              />
            </div>
          </div>

          {/* Middle Row: LOW Section | Central SATURATION + 7 SHAPES | HIGH Section */}
          <div className="grid grid-cols-[1.05fr_1.4fr_1.05fr] gap-3">
            {/* LOW SECTION */}
            <div className="rounded-[5px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] p-3 flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between border-b border-[var(--te-border)] pb-2">
                <span className="font-mono-te text-[11px] font-bold tracking-wider text-[var(--te-text-primary)]">
                  LOW BAND
                </span>
                <button
                  type="button"
                  onClick={() => onChange({ lowEnabled: !params.lowEnabled })}
                  className={`px-2 py-0.5 text-[9px] font-mono-te font-semibold rounded-[3px] border cursor-pointer transition-colors ${
                    params.lowEnabled
                      ? 'bg-[var(--te-accent-teal-dim)] border-[var(--te-accent-teal)] text-[var(--te-accent-teal)]'
                      : 'bg-[var(--te-bg-inset)] border-[var(--te-border)] text-[var(--te-text-muted)]'
                  }`}
                >
                  {params.lowEnabled ? 'IN' : 'OUT'}
                </button>
              </div>

              <div className="flex items-center justify-around py-1">
                <Knob
                  label="WARMTH"
                  value={params.lowWarmth}
                  min={0}
                  max={100}
                  step={1}
                  defaultValue={24}
                  size={48}
                  unit="%"
                  accent="orange"
                  disabled={!params.lowEnabled}
                  onChange={(v) => onChange({ lowWarmth: v })}
                />
                <Knob
                  label="FREQ"
                  value={params.lowFreqHz}
                  min={20}
                  max={500}
                  step={1}
                  defaultValue={110}
                  size={48}
                  unit=" Hz"
                  accent="neutral"
                  disabled={!params.lowEnabled}
                  formatValue={(v) => `${Math.round(v)}Hz`}
                  onChange={(v) => onChange({ lowFreqHz: v })}
                />
                <Knob
                  label="LEVEL"
                  value={params.lowLevelDb}
                  min={-12}
                  max={12}
                  step={0.1}
                  defaultValue={1.2}
                  size={48}
                  accent="teal"
                  disabled={!params.lowEnabled}
                  formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
                  onChange={(v) => onChange({ lowLevelDb: v })}
                />
              </div>
            </div>

            {/* CENTRAL SATURATION + SHAPE SELECTOR */}
            <div className="rounded-[5px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] p-3 flex flex-col items-center justify-between gap-2.5">
              <div className="flex items-center gap-5 w-full justify-center">
                <Knob
                  label="SATURATION"
                  value={params.saturation}
                  min={0}
                  max={100}
                  step={1}
                  defaultValue={38}
                  size={78}
                  unit="%"
                  accent="orange"
                  disabled={params.bypass}
                  onChange={(v) => onChange({ saturation: v })}
                />
              </div>

              <div className="w-full">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-mono-te text-[9px] tracking-wider uppercase text-[var(--te-text-muted)]">
                    WAVESHAPE TOPOLOGY
                  </span>
                  <span className="font-mono-te text-[9px] font-semibold uppercase text-[var(--te-accent-orange)]">
                    {params.shape}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {SATURATOR_SHAPES.map((shape) => {
                    const active = params.shape === shape;
                    return (
                      <button
                        key={shape}
                        type="button"
                        onClick={() => onChange({ shape })}
                        className={`px-1.5 py-1.5 text-[9px] font-mono-te font-semibold rounded-[3px] border text-center leading-tight cursor-pointer transition-colors ${
                          active
                            ? 'bg-[var(--te-accent-orange)] border-[var(--te-accent-orange)] text-white'
                            : 'bg-[var(--te-bg-inset)] border-[var(--te-border)] text-[var(--te-text-secondary)] hover:border-[var(--te-border-strong)] hover:text-[var(--te-text-primary)]'
                        }`}
                      >
                        {shape}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* HIGH SECTION */}
            <div className="rounded-[5px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] p-3 flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between border-b border-[var(--te-border)] pb-2">
                <span className="font-mono-te text-[11px] font-bold tracking-wider text-[var(--te-text-primary)]">
                  HIGH BAND
                </span>
                <button
                  type="button"
                  onClick={() => onChange({ highEnabled: !params.highEnabled })}
                  className={`px-2 py-0.5 text-[9px] font-mono-te font-semibold rounded-[3px] border cursor-pointer transition-colors ${
                    params.highEnabled
                      ? 'bg-[var(--te-accent-teal-dim)] border-[var(--te-accent-teal)] text-[var(--te-accent-teal)]'
                      : 'bg-[var(--te-bg-inset)] border-[var(--te-border)] text-[var(--te-text-muted)]'
                  }`}
                >
                  {params.highEnabled ? 'IN' : 'OUT'}
                </button>
              </div>

              <div className="flex items-center justify-around py-1">
                <Knob
                  label="SOFTNESS"
                  value={params.highSoftness}
                  min={0}
                  max={100}
                  step={1}
                  defaultValue={30}
                  size={48}
                  unit="%"
                  accent="orange"
                  disabled={!params.highEnabled}
                  onChange={(v) => onChange({ highSoftness: v })}
                />
                <Knob
                  label="FREQ"
                  value={params.highFreqHz}
                  min={1000}
                  max={16000}
                  step={50}
                  defaultValue={6800}
                  size={48}
                  accent="neutral"
                  disabled={!params.highEnabled}
                  formatValue={(v) => `${(v / 1000).toFixed(1)}k`}
                  onChange={(v) => onChange({ highFreqHz: v })}
                />
                <Knob
                  label="LEVEL"
                  value={params.highLevelDb}
                  min={-12}
                  max={12}
                  step={0.1}
                  defaultValue={0.5}
                  size={48}
                  accent="teal"
                  disabled={!params.highEnabled}
                  formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
                  onChange={(v) => onChange({ highLevelDb: v })}
                />
              </div>
            </div>
          </div>

          {/* Master Strip */}
          <div className="rounded-[5px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] px-4 py-2.5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Knob
                label="INPUT"
                value={params.inputDb}
                min={-24}
                max={24}
                step={0.1}
                defaultValue={0}
                size={46}
                accent="neutral"
                formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
                onChange={(v) => onChange({ inputDb: v })}
              />
              <button
                type="button"
                onClick={() => onChange({ inputLink: !params.inputLink })}
                title="Link Left/Right Input Gain"
                className={`px-1.5 py-1 text-[9px] font-mono-te font-semibold rounded-[3px] border cursor-pointer ${
                  params.inputLink
                    ? 'bg-[var(--te-bg-active)] border-[var(--te-border-strong)] text-[var(--te-text-primary)]'
                    : 'bg-[var(--te-bg-inset)] border-[var(--te-border)] text-[var(--te-text-muted)]'
                }`}
              >
                L/R {params.inputLink ? 'LINK' : 'DUAL'}
              </button>
            </div>

            <div className="h-10 w-px bg-[var(--te-border)]" />

            <Knob
              label="MIX"
              value={params.mixPercent}
              min={0}
              max={100}
              step={1}
              defaultValue={100}
              size={46}
              unit="%"
              accent="teal"
              onChange={(v) => onChange({ mixPercent: v })}
            />

            <div className="h-10 w-px bg-[var(--te-border)]" />

            <div className="flex items-center gap-3">
              <Knob
                label="OUTPUT"
                value={params.outputDb}
                min={-24}
                max={24}
                step={0.1}
                defaultValue={0}
                size={46}
                accent="neutral"
                formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
                onChange={(v) => onChange({ outputDb: v })}
              />
              <button
                type="button"
                onClick={() => onChange({ outputLink: !params.outputLink })}
                title="Link Left/Right Output Gain"
                className={`px-1.5 py-1 text-[9px] font-mono-te font-semibold rounded-[3px] border cursor-pointer ${
                  params.outputLink
                    ? 'bg-[var(--te-bg-active)] border-[var(--te-border-strong)] text-[var(--te-text-primary)]'
                    : 'bg-[var(--te-bg-inset)] border-[var(--te-border)] text-[var(--te-text-muted)]'
                }`}
              >
                L/R {params.outputLink ? 'LINK' : 'DUAL'}
              </button>
            </div>

            <div className="h-10 w-px bg-[var(--te-border)]" />

            {/* Output Stage LIM / SAT / OFF */}
            <div className="flex flex-col items-end gap-1">
              <span className="font-mono-te text-[9px] tracking-wider uppercase text-[var(--te-text-muted)]">
                OUT STAGE
              </span>
              <div className="flex rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] p-0.5 gap-0.5">
                {OUTPUT_STAGES.map((st) => {
                  const active = params.outputStage === st.id;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      title={`Output stage: ${st.id} (${st.hint})`}
                      onClick={() => onChange({ outputStage: st.id })}
                      className={`px-2 py-1 text-[10px] font-mono-te font-semibold rounded-[3px] cursor-pointer transition-colors ${
                        active
                          ? st.id === 'LIM'
                            ? 'bg-[var(--te-accent-orange)] text-white'
                            : 'bg-[var(--te-accent-teal)] text-white'
                          : 'text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)]'
                      }`}
                    >
                      {st.id}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Footer Bar */}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-[var(--te-border)] bg-[var(--te-bg-elevated)]">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={!buffer}
              onClick={handleTogglePreview}
              data-testid="saturator-preview-btn"
              className={`te-btn px-3 py-1.5 text-[11px] flex items-center gap-1.5 ${
                isPreviewing
                  ? 'border-[var(--te-accent-orange)] text-[var(--te-accent-orange)]'
                  : ''
              }`}
            >
              {isPreviewing ? <IconStop size={13} /> : <IconPlay size={13} />}
              <span>{isPreviewing ? 'STOP AUDITION' : 'AUDITION'}</span>
            </button>

            <button
              type="button"
              onClick={() => onChange({ bypass: !params.bypass })}
              className={`te-btn px-2.5 py-1.5 text-[10px] ${
                params.bypass ? 'text-[var(--te-accent-orange)] border-[var(--te-accent-orange)]' : ''
              }`}
            >
              {params.bypass ? 'BYPASS' : 'PROC'}
            </button>
          </div>

          <div className="flex items-center gap-3">
            {/* Scope Toggle */}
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
              disabled={!buffer || isRendering}
              onClick={handleRender}
              data-testid="saturator-render-btn"
              className="te-btn-orange px-4 py-1.5 text-[11px] tracking-wider uppercase"
            >
              {isRendering ? 'RENDERING...' : 'RENDER'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
