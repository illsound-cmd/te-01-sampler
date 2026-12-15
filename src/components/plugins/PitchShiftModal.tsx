import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AudioBufferSnapshot, PitchShiftParams } from '../../types/audio';
import {
  ALL_REFERENCE_NOTES,
  PITCH_SHIFT_PRESETS,
  PitchShiftPreviewPlayer,
  ReferencePitchSynth,
  bpmToRatio,
  clampRatio,
  computePitchShiftStats,
  noteToFrequency,
  processPitchShiftOffline,
  ratioToTargetBpm,
  sliceAudioBufferSnapshot,
} from '../../audio/dsp/pitchShift/PitchShiftProcessor';
import { Fader } from '../ui/Fader';
import { Knob } from '../ui/Knob';
import { BarMeter } from '../ui/VUMeter';
import { IconClose, IconPitchShift, IconPlay, IconSpeaker, IconStop } from '../ui/TEIcons';

export interface PitchShiftModalProps {
  isOpen: boolean;
  buffer: AudioBufferSnapshot | null;
  selection: { startSec: number; endSec: number } | null;
  editorBpm: number;
  params: PitchShiftParams;
  compareActive: boolean;
  onChange: (partial: Partial<PitchShiftParams>) => void;
  onToggleCompare: () => void;
  onRender: (result: AudioBufferSnapshot, scope: 'wholeFile' | 'selection') => void;
  onClose: () => void;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function formatSigned(val: number, decimals: number): string {
  if (Math.abs(val) < Math.pow(10, -decimals) * 0.5) {
    return (0).toFixed(decimals);
  }
  return `${val > 0 ? '+' : ''}${val.toFixed(decimals)}`;
}

export function PitchShiftModal({
  isOpen,
  buffer,
  selection,
  editorBpm,
  params,
  compareActive,
  onChange,
  onToggleCompare,
  onRender,
  onClose,
}: PitchShiftModalProps) {
  const previewRef = useRef<PitchShiftPreviewPlayer | null>(null);
  const refSynthRef = useRef<ReferencePitchSynth | null>(null);
  const fallbackCtxRef = useRef<AudioContext | null>(null);
  const wasOpenRef = useRef(false);

  const [isPreviewing, setIsPreviewing] = useState(false);
  const [meterLevel, setMeterLevel] = useState(0);
  const [meterPeak, setMeterPeak] = useState(0);
  const [isRendering, setIsRendering] = useState(false);

  // Editable draft strings for BPM inputs so typing multi-digit numbers isn't interrupted
  const [sourceBpmDraft, setSourceBpmDraft] = useState(params.sourceBpm.toFixed(1));
  const [targetBpmDraft, setTargetBpmDraft] = useState(params.targetBpm.toFixed(1));
  const [editingSourceBpm, setEditingSourceBpm] = useState(false);
  const [editingTargetBpm, setEditingTargetBpm] = useState(false);

  if (!previewRef.current) {
    previewRef.current = new PitchShiftPreviewPlayer();
  }
  if (!refSynthRef.current) {
    refSynthRef.current = new ReferencePitchSynth();
  }

  const hasSelection = Boolean(
    buffer && selection && selection.endSec - selection.startSec > 0.01
  );
  const activeScope: 'wholeFile' | 'selection' =
    params.targetScope === 'selection' && hasSelection ? 'selection' : 'wholeFile';

  const sourceDurationSec = useMemo(() => {
    if (!buffer) return 0;
    if (activeScope === 'selection' && selection) {
      return Math.max(0, selection.endSec - selection.startSec);
    }
    return buffer.duration;
  }, [buffer, activeScope, selection]);

  const { projectedDurationSec, pitchDeltaSt } = useMemo(
    () => computePitchShiftStats(sourceDurationSec, params),
    [sourceDurationSec, params]
  );

  const refFreqHz = useMemo(
    () => noteToFrequency(params.referencePitch.note, params.referencePitch.detuneCents),
    [params.referencePitch.note, params.referencePitch.detuneCents]
  );

  // Sync draft BPM text when params update externally
  useEffect(() => {
    if (!editingSourceBpm) {
      setSourceBpmDraft(params.sourceBpm.toFixed(1));
    }
  }, [params.sourceBpm, editingSourceBpm]);

  useEffect(() => {
    if (!editingTargetBpm) {
      setTargetBpmDraft(params.targetBpm.toFixed(1));
    }
  }, [params.targetBpm, editingTargetBpm]);

  // Seed sourceBpm from editorBpm on open when uncustomized
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      if (
        editorBpm > 0 &&
        Math.abs(params.sourceBpm - editorBpm) > 0.05 &&
        Math.abs(params.ratio - 1.0) < 0.001 &&
        Math.abs(params.sourceBpm - params.targetBpm) < 0.05
      ) {
        onChange({
          sourceBpm: Number(editorBpm.toFixed(2)),
          targetBpm: Number(editorBpm.toFixed(2)),
        });
      }
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, editorBpm, params.sourceBpm, params.targetBpm, params.ratio, onChange]);

  const stopAllAudio = useCallback(() => {
    previewRef.current?.stop();
    refSynthRef.current?.stop();
    setIsPreviewing(false);
    setMeterLevel(0);
    setMeterPeak(0);
  }, []);

  // Stop audio when modal closes
  useEffect(() => {
    if (!isOpen) {
      stopAllAudio();
    }
  }, [isOpen, stopAllAudio]);

  // Dispose audio contexts on unmount
  useEffect(() => {
    return () => {
      previewRef.current?.dispose();
      refSynthRef.current?.stop();
      if (fallbackCtxRef.current && fallbackCtxRef.current.state !== 'closed') {
        void fallbackCtxRef.current.close().catch(() => {});
      }
      fallbackCtxRef.current = null;
    };
  }, []);

  // Escape key closes modal
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        stopAllAudio();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose, stopAllAudio]);

  // Live preview parameter updates
  useEffect(() => {
    if (isOpen && isPreviewing) {
      previewRef.current?.updateParams(params);
    }
  }, [isOpen, isPreviewing, params]);

  // Restart preview if scope or buffer changes while previewing
  useEffect(() => {
    if (isOpen && isPreviewing && buffer) {
      void previewRef.current?.start(buffer, params, selection);
    }
    // Only re-trigger when scope/buffer/selection boundaries change while previewing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeScope, buffer, selection?.startSec, selection?.endSec]);

  // Output level meter animation frame loop while previewing
  useEffect(() => {
    if (!isOpen || !isPreviewing) {
      setMeterLevel(0);
      setMeterPeak(0);
      return;
    }

    let rafId = 0;
    let holdPeak = 0;
    let lastPeakTime = performance.now();

    const tick = (now: number) => {
      const instant = previewRef.current?.getOutputPeak() ?? 0;
      if (instant >= holdPeak) {
        holdPeak = instant;
        lastPeakTime = now;
      } else if (now - lastPeakTime > 450) {
        holdPeak = Math.max(instant, holdPeak * 0.94);
      }
      setMeterLevel(instant);
      setMeterPeak(holdPeak);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isOpen, isPreviewing]);

  // Reference Pitch Sine Generator synchronization
  useEffect(() => {
    const synth = refSynthRef.current;
    if (!synth) return;

    if (!isOpen || !params.referencePitch.enabled) {
      synth.stop();
      return;
    }

    let ctx = previewRef.current?.getAudioContext() ?? null;
    if (!ctx && typeof window !== 'undefined') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!fallbackCtxRef.current || fallbackCtxRef.current.state === 'closed') {
          fallbackCtxRef.current = new AudioCtx();
        }
        ctx = fallbackCtxRef.current;
      }
    }

    if (!ctx) return;

    if (synth.isRunning()) {
      synth.update(
        params.referencePitch.note,
        params.referencePitch.detuneCents,
        params.referencePitch.levelDb
      );
    } else {
      synth.start(
        ctx,
        params.referencePitch.note,
        params.referencePitch.detuneCents,
        params.referencePitch.levelDb
      );
    }
  }, [
    isOpen,
    params.referencePitch.enabled,
    params.referencePitch.note,
    params.referencePitch.detuneCents,
    params.referencePitch.levelDb,
  ]);

  const commitSourceBpm = useCallback(
    (nextSource: number) => {
      const safeSrc = clamp(nextSource, 20, 400);
      const nextRatio = clampRatio(bpmToRatio(safeSrc, params.targetBpm));
      const nextTarget = Number(ratioToTargetBpm(safeSrc, nextRatio).toFixed(2));
      onChange({
        sourceBpm: Number(safeSrc.toFixed(2)),
        targetBpm: nextTarget,
        ratio: Number(nextRatio.toFixed(4)),
        presetName: 'Custom',
      });
    },
    [params.targetBpm, onChange]
  );

  const commitTargetBpm = useCallback(
    (nextTarget: number) => {
      const minTarget = Math.max(15, params.sourceBpm / 2.0);
      const maxTarget = Math.min(600, params.sourceBpm / 0.5);
      const safeTarget = clamp(nextTarget, minTarget, maxTarget);
      const nextRatio = clampRatio(bpmToRatio(params.sourceBpm, safeTarget));
      const snappedTarget = Number(ratioToTargetBpm(params.sourceBpm, nextRatio).toFixed(2));
      onChange({
        targetBpm: snappedTarget,
        ratio: Number(nextRatio.toFixed(4)),
        presetName: 'Custom',
      });
    },
    [params.sourceBpm, onChange]
  );

  const handleRatioChange = useCallback(
    (nextRatio: number) => {
      const clamped = clampRatio(nextRatio);
      const nextTarget = Number(ratioToTargetBpm(params.sourceBpm, clamped).toFixed(2));
      onChange({
        ratio: Number(clamped.toFixed(4)),
        targetBpm: nextTarget,
        presetName: 'Custom',
      });
    },
    [params.sourceBpm, onChange]
  );

  const handlePresetChange = useCallback(
    (presetName: string) => {
      const preset = PITCH_SHIFT_PRESETS.find((p) => p.name === presetName);
      if (!preset) return;
      onChange(preset.apply(params.sourceBpm));
    },
    [params.sourceBpm, onChange]
  );

  const handleTogglePreview = useCallback(async () => {
    if (!buffer) return;
    if (isPreviewing) {
      previewRef.current?.stop();
      setIsPreviewing(false);
    } else {
      setIsPreviewing(true);
      await previewRef.current?.start(buffer, params, selection);
    }
  }, [buffer, isPreviewing, params, selection]);

  const handleRender = useCallback(() => {
    if (!buffer || isRendering) return;
    setIsRendering(true);
    try {
      stopAllAudio();
      const inputSlice =
        activeScope === 'selection' && selection
          ? sliceAudioBufferSnapshot(buffer, selection.startSec, selection.endSec)
          : buffer;
      const result = processPitchShiftOffline(inputSlice, params);
      onRender(result, activeScope);
    } finally {
      setIsRendering(false);
    }
  }, [buffer, isRendering, stopAllAudio, activeScope, selection, params, onRender]);

  if (!isOpen) return null;

  const meterDbLabel =
    meterLevel <= 0.0005 ? '-INF' : `${(20 * Math.log10(meterLevel)).toFixed(1)} dB`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Pitch Shift Legacy and BPM Time-Stretch"
      data-testid="pitch-shift-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          stopAllAudio();
          onClose();
        }
      }}
    >
      <div
        className="w-full max-w-[880px] max-h-[94vh] overflow-y-auto te-scrollbar rounded-[6px] border border-[var(--te-border-strong)] bg-[var(--te-bg-panel)] text-[var(--te-text-primary)]"
        style={{ boxShadow: 'var(--te-shadow-floating)' }}
      >
        {/* TITLE BAR */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--te-border)] bg-[var(--te-bg-elevated)] px-4 py-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-6 w-6 items-center justify-center rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] text-[var(--te-accent-orange)]">
              <IconPitchShift size={15} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-mono-te text-xs font-bold tracking-wider uppercase truncate">
                  PITCH SHIFT // LEGACY + BPM TIME-STRETCH
                </h2>
                <span className="hidden sm:inline-flex items-center rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-1.5 py-0.5 font-mono-te text-[9px] text-[var(--te-text-muted)]">
                  AUDIOSUITE DSP
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleCompare}
              data-testid="pitch-compare-btn"
              className={`px-2.5 py-1 rounded-[4px] border font-mono-te text-[10px] font-semibold tracking-wider uppercase transition-colors cursor-pointer ${
                compareActive
                  ? 'border-[var(--te-accent-orange)] bg-[var(--te-accent-orange)] text-white'
                  : 'border-[var(--te-border)] bg-[var(--te-bg-inset)] text-[var(--te-text-secondary)] hover:border-[var(--te-border-strong)] hover:text-[var(--te-text-primary)]'
              }`}
              title="Toggle A/B Compare between current settings and factory reference"
            >
              {compareActive ? 'COMPARE [B]' : 'COMPARE [A]'}
            </button>
            <button
              type="button"
              onClick={() => {
                stopAllAudio();
                onClose();
              }}
              aria-label="Close Pitch Shift"
              data-testid="pitch-close-btn"
              className="te-btn flex h-7 w-7 items-center justify-center"
            >
              <IconClose size={14} />
            </button>
          </div>
        </div>

        {/* AUDIOSUITE HEADER OPTIONS */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--te-border)] bg-[var(--te-bg-panel)] px-4 py-2">
          <div className="flex flex-wrap items-center gap-2">
            {/* Stereo / Mono */}
            <div
              className="inline-flex rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] p-0.5"
              role="group"
              aria-label="Channel Mode"
            >
              <button
                type="button"
                onClick={() => onChange({ channelMode: 'stereo' })}
                className={`px-2 py-1 rounded-[3px] font-mono-te text-[10px] font-medium uppercase cursor-pointer transition-colors ${
                  params.channelMode === 'stereo'
                    ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                    : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)]'
                }`}
              >
                Stereo Mode
              </button>
              <button
                type="button"
                onClick={() => onChange({ channelMode: 'mono' })}
                className={`px-2 py-1 rounded-[3px] font-mono-te text-[10px] font-medium uppercase cursor-pointer transition-colors ${
                  params.channelMode === 'mono'
                    ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                    : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)]'
                }`}
              >
                Mono
              </button>
            </div>

            {/* Create Continuous File / Entire Selection */}
            <div
              className="inline-flex rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] p-0.5"
              role="group"
              aria-label="File Mode"
            >
              <button
                type="button"
                onClick={() => onChange({ fileMode: 'continuous' })}
                className={`px-2 py-1 rounded-[3px] font-mono-te text-[10px] font-medium uppercase cursor-pointer transition-colors ${
                  params.fileMode === 'continuous'
                    ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                    : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)]'
                }`}
              >
                Create Continuous File
              </button>
              <button
                type="button"
                onClick={() => onChange({ fileMode: 'selection' })}
                className={`px-2 py-1 rounded-[3px] font-mono-te text-[10px] font-medium uppercase cursor-pointer transition-colors ${
                  params.fileMode === 'selection'
                    ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                    : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)]'
                }`}
              >
                Entire Selection
              </button>
            </div>
          </div>

          {/* Presets */}
          <div className="flex items-center gap-2">
            <span className="font-mono-te text-[9px] uppercase tracking-wider text-[var(--te-text-muted)]">
              PRESET
            </span>
            <select
              value={
                PITCH_SHIFT_PRESETS.some((p) => p.name === params.presetName)
                  ? params.presetName
                  : 'Custom'
              }
              onChange={(e) => handlePresetChange(e.target.value)}
              aria-label="Pitch Shift Preset"
              data-testid="pitch-preset-select"
              className="rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2.5 py-1 font-mono-te text-[11px] text-[var(--te-text-primary)] outline-none focus:border-[var(--te-accent-orange)]"
            >
              {PITCH_SHIFT_PRESETS.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
              {!PITCH_SHIFT_PRESETS.some((p) => p.name === params.presetName) && (
                <option value="Custom">Custom</option>
              )}
            </select>
          </div>
        </div>

        {/* BPM TIME-STRETCH SYNC BAR */}
        <div className="border-b border-[var(--te-border)] bg-[var(--te-bg-inset)] px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {/* Source BPM */}
              <label className="flex items-center gap-1.5">
                <span className="font-mono-te text-[9px] font-semibold tracking-wider uppercase text-[var(--te-text-secondary)]">
                  SOURCE BPM
                </span>
                <input
                  type="number"
                  step="0.1"
                  min={20}
                  max={400}
                  value={sourceBpmDraft}
                  data-testid="source-bpm-input"
                  onFocus={() => setEditingSourceBpm(true)}
                  onChange={(e) => {
                    setSourceBpmDraft(e.target.value);
                    const parsed = parseFloat(e.target.value);
                    if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 400) {
                      commitSourceBpm(parsed);
                    }
                  }}
                  onBlur={() => {
                    setEditingSourceBpm(false);
                    const parsed = parseFloat(sourceBpmDraft);
                    if (Number.isFinite(parsed)) {
                      commitSourceBpm(parsed);
                    } else {
                      setSourceBpmDraft(params.sourceBpm.toFixed(1));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    }
                  }}
                  className="w-[72px] rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] px-2 py-1 text-right font-mono-te text-xs font-semibold text-[var(--te-text-primary)] outline-none focus:border-[var(--te-accent-orange)]"
                />
              </label>

              <span className="font-mono-te text-xs text-[var(--te-accent-orange)] font-bold">→</span>

              {/* Target BPM + quick nudges */}
              <div className="flex items-center gap-1.5">
                <label className="flex items-center gap-1.5">
                  <span className="font-mono-te text-[9px] font-semibold tracking-wider uppercase text-[var(--te-text-secondary)]">
                    TARGET BPM
                  </span>
                  <input
                    type="number"
                    step="0.1"
                    min={15}
                    max={600}
                    value={targetBpmDraft}
                    data-testid="target-bpm-input"
                    onFocus={() => setEditingTargetBpm(true)}
                    onChange={(e) => {
                      setTargetBpmDraft(e.target.value);
                      const parsed = parseFloat(e.target.value);
                      const minT = Math.max(15, params.sourceBpm / 2.0);
                      const maxT = Math.min(600, params.sourceBpm / 0.5);
                      if (Number.isFinite(parsed) && parsed >= minT && parsed <= maxT) {
                        commitTargetBpm(parsed);
                      }
                    }}
                    onBlur={() => {
                      setEditingTargetBpm(false);
                      const parsed = parseFloat(targetBpmDraft);
                      if (Number.isFinite(parsed)) {
                        commitTargetBpm(parsed);
                      } else {
                        setTargetBpmDraft(params.targetBpm.toFixed(1));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                    className="w-[72px] rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] px-2 py-1 text-right font-mono-te text-xs font-semibold text-[var(--te-accent-teal)] outline-none focus:border-[var(--te-accent-teal)]"
                  />
                </label>

                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => commitTargetBpm(params.targetBpm * 0.5)}
                    className="te-btn px-1.5 py-1 text-[10px]"
                    title="Half Target BPM (2x Stretch)"
                  >
                    ½x
                  </button>
                  <button
                    type="button"
                    onClick={() => commitTargetBpm(params.targetBpm * 2.0)}
                    className="te-btn px-1.5 py-1 text-[10px]"
                    title="Double Target BPM (0.5x Stretch)"
                  >
                    2x
                  </button>
                  <button
                    type="button"
                    onClick={() => commitTargetBpm(params.targetBpm - 1)}
                    className="te-btn px-1.5 py-1 text-[10px]"
                    title="Decrease Target BPM by 1"
                  >
                    -1
                  </button>
                  <button
                    type="button"
                    onClick={() => commitTargetBpm(params.targetBpm + 1)}
                    className="te-btn px-1.5 py-1 text-[10px]"
                    title="Increase Target BPM by 1"
                  >
                    +1
                  </button>
                </div>
              </div>
            </div>

            {/* Live Monospace Sync Telemetry Readout */}
            <div
              data-testid="pitch-sync-readout"
              className="rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] px-2.5 py-1 font-mono-te text-[10px] tracking-tight text-[var(--te-text-secondary)] tabular-nums"
            >
              <span className="text-[var(--te-text-primary)] font-semibold">
                {params.sourceBpm.toFixed(1)} → {params.targetBpm.toFixed(1)} BPM
              </span>
              <span className="mx-1.5 text-[var(--te-border-strong)]">|</span>
              <span>
                Duration:{' '}
                <strong className="text-[var(--te-text-primary)]">
                  {sourceDurationSec.toFixed(2)}s → {projectedDurationSec.toFixed(2)}s
                </strong>
              </span>
              <span className="mx-1.5 text-[var(--te-border-strong)]">|</span>
              <span>
                Pitch Delta:{' '}
                <strong
                  className={
                    Math.abs(pitchDeltaSt) > 0.01
                      ? 'text-[var(--te-accent-orange)]'
                      : 'text-[var(--te-accent-teal)]'
                  }
                >
                  {formatSigned(pitchDeltaSt, 2)} st
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* MAIN 7-FADER BANK */}
        <div className="px-4 py-4 border-b border-[var(--te-border)]">
          <div className="grid grid-cols-4 sm:grid-cols-7 gap-2.5">
            {/* 1. GAIN */}
            <div className="flex flex-col items-center justify-between rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-2.5">
              <span className="font-mono-te text-[9px] font-semibold tracking-wider text-[var(--te-text-secondary)]">
                GAIN
              </span>
              <span className="my-1 rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] px-1.5 py-0.5 font-mono-te text-[10px] font-medium text-[var(--te-text-primary)] tabular-nums">
                {formatSigned(params.gainDb, 1)} dB
              </span>
              <Fader
                value={params.gainDb}
                min={-24}
                max={24}
                step={0.1}
                defaultValue={0}
                orientation="vertical"
                thumbColor="neutral"
                height={132}
                width={26}
                label={undefined}
                onChange={(v) => onChange({ gainDb: Number(v.toFixed(1)), presetName: 'Custom' })}
              />
              <div className="mt-1 flex w-full justify-between font-mono-te text-[8px] text-[var(--te-text-muted)]">
                <span>-24</span>
                <span>0</span>
                <span>+24</span>
              </div>
            </div>

            {/* 2. COARSE */}
            <div className="flex flex-col items-center justify-between rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-2.5">
              <span className="font-mono-te text-[9px] font-semibold tracking-wider text-[var(--te-text-secondary)]">
                COARSE
              </span>
              <span className="my-1 rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] px-1.5 py-0.5 font-mono-te text-[10px] font-medium text-[var(--te-accent-orange)] tabular-nums">
                {params.coarseSemitones > 0 ? `+${params.coarseSemitones}` : params.coarseSemitones} st
              </span>
              <Fader
                value={params.coarseSemitones}
                min={-12}
                max={12}
                step={1}
                defaultValue={0}
                orientation="vertical"
                thumbColor="orange"
                height={132}
                width={26}
                onChange={(v) => onChange({ coarseSemitones: Math.round(v), presetName: 'Custom' })}
              />
              <div className="mt-1 flex w-full justify-between font-mono-te text-[8px] text-[var(--te-text-muted)]">
                <span>-12</span>
                <span>0</span>
                <span>+12</span>
              </div>
            </div>

            {/* 3. FINE */}
            <div className="flex flex-col items-center justify-between rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-2.5">
              <span className="font-mono-te text-[9px] font-semibold tracking-wider text-[var(--te-text-secondary)]">
                FINE
              </span>
              <span className="my-1 rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] px-1.5 py-0.5 font-mono-te text-[10px] font-medium text-[var(--te-text-primary)] tabular-nums">
                {params.fineCents > 0 ? `+${params.fineCents}` : params.fineCents} ct
              </span>
              <Fader
                value={params.fineCents}
                min={-100}
                max={100}
                step={1}
                defaultValue={0}
                orientation="vertical"
                thumbColor="orange"
                height={132}
                width={26}
                onChange={(v) => onChange({ fineCents: Math.round(v), presetName: 'Custom' })}
              />
              <div className="mt-1 flex w-full justify-between font-mono-te text-[8px] text-[var(--te-text-muted)]">
                <span>-100</span>
                <span>0</span>
                <span>+100</span>
              </div>
            </div>

            {/* 4. RATIO */}
            <div className="flex flex-col items-center justify-between rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-2.5">
              <span className="font-mono-te text-[9px] font-semibold tracking-wider text-[var(--te-accent-teal)]">
                RATIO
              </span>
              <span
                data-testid="ratio-readout"
                className="my-1 rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] px-1.5 py-0.5 font-mono-te text-[10px] font-semibold text-[var(--te-accent-teal)] tabular-nums"
              >
                {params.ratio.toFixed(3)}:1
              </span>
              <Fader
                value={clampRatio(params.ratio)}
                min={0.5}
                max={2.0}
                step={0.001}
                defaultValue={1.0}
                orientation="vertical"
                thumbColor="orange"
                height={132}
                width={26}
                onChange={handleRatioChange}
              />
              <div className="mt-1 flex w-full justify-between font-mono-te text-[8px] text-[var(--te-text-muted)]">
                <span>0.5</span>
                <span>1.0</span>
                <span>2.0</span>
              </div>
            </div>

            {/* 5. CROSSFADE */}
            <div
              className={`flex flex-col items-center justify-between rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-2.5 transition-opacity ${
                params.timeCorrection ? '' : 'opacity-50'
              }`}
            >
              <span className="font-mono-te text-[9px] font-semibold tracking-wider text-[var(--te-text-secondary)]">
                CROSSFADE
              </span>
              <span className="my-1 rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] px-1.5 py-0.5 font-mono-te text-[10px] font-medium text-[var(--te-text-primary)] tabular-nums">
                {Math.round(params.crossfadeMs)} ms
              </span>
              <Fader
                value={params.crossfadeMs}
                min={1}
                max={100}
                step={1}
                defaultValue={22}
                orientation="vertical"
                thumbColor="neutral"
                height={132}
                width={26}
                disabled={!params.timeCorrection}
                onChange={(v) => onChange({ crossfadeMs: Math.round(v), presetName: 'Custom' })}
              />
              <div className="mt-1 flex w-full justify-between font-mono-te text-[8px] text-[var(--te-text-muted)]">
                <span>1ms</span>
                <span>100</span>
              </div>
            </div>

            {/* 6. MIN PITCH */}
            <div
              className={`flex flex-col items-center justify-between rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-2.5 transition-opacity ${
                params.timeCorrection ? '' : 'opacity-50'
              }`}
            >
              <span className="font-mono-te text-[9px] font-semibold tracking-wider text-[var(--te-text-secondary)]">
                MIN PITCH
              </span>
              <span className="my-1 rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] px-1.5 py-0.5 font-mono-te text-[10px] font-medium text-[var(--te-text-primary)] tabular-nums">
                {Math.round(params.minPitchHz)} Hz
              </span>
              <Fader
                value={params.minPitchHz}
                min={20}
                max={500}
                step={1}
                defaultValue={60}
                orientation="vertical"
                thumbColor="neutral"
                height={132}
                width={26}
                disabled={!params.timeCorrection}
                onChange={(v) => onChange({ minPitchHz: Math.round(v), presetName: 'Custom' })}
              />
              <div className="mt-1 flex w-full justify-between font-mono-te text-[8px] text-[var(--te-text-muted)]">
                <span>20</span>
                <span>500</span>
              </div>
            </div>

            {/* 7. ACCURACY */}
            <div
              className={`col-span-2 sm:col-span-1 flex flex-col items-center justify-between rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-2.5 transition-opacity ${
                params.timeCorrection ? '' : 'opacity-50'
              }`}
            >
              <span className="font-mono-te text-[9px] font-semibold tracking-wider text-[var(--te-text-secondary)]">
                ACCURACY
              </span>
              <span className="my-1 rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] px-1.5 py-0.5 font-mono-te text-[10px] font-medium text-[var(--te-text-primary)] tabular-nums">
                {params.accuracy < 0
                  ? `SND ${params.accuracy}`
                  : params.accuracy > 0
                    ? `RHY +${params.accuracy}`
                    : '0 BAL'}
              </span>
              <Fader
                value={params.accuracy}
                min={-50}
                max={50}
                step={1}
                defaultValue={0}
                orientation="vertical"
                thumbColor="neutral"
                height={132}
                width={26}
                disabled={!params.timeCorrection}
                onChange={(v) => onChange({ accuracy: Math.round(v), presetName: 'Custom' })}
              />
              <div className="mt-1 flex w-full justify-between font-mono-te text-[8px] text-[var(--te-text-muted)]">
                <span>SOUND</span>
                <span>RHYTHM</span>
              </div>
            </div>
          </div>
        </div>

        {/* TIME CORRECTION & REFERENCE PITCH SECTION */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 border-b border-[var(--te-border)] px-4 py-3">
          {/* Time Correction Toggle Panel */}
          <div className="md:col-span-5 flex flex-col justify-between rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] p-3">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={params.timeCorrection}
                  data-testid="time-correction-checkbox"
                  onChange={(e) =>
                    onChange({ timeCorrection: e.target.checked, presetName: 'Custom' })
                  }
                  className="h-4 w-4 accent-[var(--te-accent-orange)] cursor-pointer"
                />
                <span className="font-mono-te text-xs font-bold tracking-wider uppercase text-[var(--te-text-primary)]">
                  TIME CORRECTION
                </span>
              </label>
              <span
                className={`rounded-[3px] border px-1.5 py-0.5 font-mono-te text-[9px] font-semibold uppercase ${
                  params.timeCorrection
                    ? 'border-[var(--te-accent-teal)] bg-[var(--te-accent-teal-dim)] text-[var(--te-accent-teal)]'
                    : 'border-[var(--te-accent-orange)] bg-[var(--te-accent-orange-tint)] text-[var(--te-accent-orange)]'
                }`}
              >
                {params.timeCorrection ? 'WSOLA GRANULAR' : 'VARISPEED'}
              </span>
            </div>
            <p className="mt-2 font-mono-te text-[10px] leading-relaxed text-[var(--te-text-muted)]">
              {params.timeCorrection
                ? 'ON: Independent pitch & tempo via phase-locked WSOLA overlap-add. Crossfade, Min Pitch & Accuracy active.'
                : 'OFF: Classic hardware sampler varispeed (Catmull-Rom cubic). Speed & pitch shift together naturally.'}
            </p>
          </div>

          {/* Reference Pitch Sine Generator Box */}
          <div className="md:col-span-7 flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] p-3">
            <div className="flex flex-col gap-2 min-w-[160px]">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onChange({
                      referencePitch: {
                        ...params.referencePitch,
                        enabled: !params.referencePitch.enabled,
                      },
                    })
                  }
                  data-testid="ref-pitch-toggle"
                  className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-1 font-mono-te text-[10px] font-semibold uppercase cursor-pointer transition-colors ${
                    params.referencePitch.enabled
                      ? 'border-[var(--te-accent-teal)] bg-[var(--te-accent-teal)] text-[#0A0A0A]'
                      : 'border-[var(--te-border)] bg-[var(--te-bg-elevated)] text-[var(--te-text-secondary)] hover:border-[var(--te-border-strong)]'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      params.referencePitch.enabled ? 'bg-[#0A0A0A]' : 'bg-[var(--te-text-muted)]'
                    }`}
                  />
                  REFERENCE PITCH
                </button>
                <span className="font-mono-te text-[10px] text-[var(--te-text-secondary)] tabular-nums">
                  {refFreqHz.toFixed(1)} Hz
                </span>
              </div>

              <label className="flex items-center gap-2">
                <span className="font-mono-te text-[9px] uppercase tracking-wider text-[var(--te-text-muted)]">
                  NOTE
                </span>
                <select
                  value={params.referencePitch.note}
                  data-testid="ref-pitch-note-select"
                  onChange={(e) =>
                    onChange({
                      referencePitch: { ...params.referencePitch, note: e.target.value },
                    })
                  }
                  className="rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] px-2 py-1 font-mono-te text-[11px] font-semibold text-[var(--te-text-primary)] outline-none focus:border-[var(--te-accent-teal)]"
                >
                  {ALL_REFERENCE_NOTES.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex items-center gap-5">
              <Knob
                value={params.referencePitch.detuneCents}
                min={-50}
                max={50}
                step={1}
                defaultValue={0}
                size={44}
                label="DETUNE"
                unit="ct"
                accent="teal"
                formatValue={(v) => `${v > 0 ? '+' : ''}${Math.round(v)} ct`}
                onChange={(v) =>
                  onChange({
                    referencePitch: { ...params.referencePitch, detuneCents: Math.round(v) },
                  })
                }
              />
              <Knob
                value={params.referencePitch.levelDb}
                min={-96}
                max={0}
                step={1}
                defaultValue={-18}
                size={44}
                label="LEVEL"
                unit="dB"
                accent="orange"
                formatValue={(v) => (v <= -95.5 ? '-INF' : `${Math.round(v)} dB`)}
                onChange={(v) =>
                  onChange({
                    referencePitch: { ...params.referencePitch, levelDb: Math.round(v) },
                  })
                }
              />
            </div>
          </div>
        </div>

        {/* FOOTER STRIP */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[var(--te-bg-elevated)] px-4 py-3">
          {/* Audition + Bypass + Output Meter */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!buffer}
              onClick={handleTogglePreview}
              data-testid="pitch-preview-btn"
              className={`inline-flex items-center gap-1.5 rounded-[4px] border px-3 py-1.5 font-mono-te text-[11px] font-semibold uppercase cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                isPreviewing
                  ? 'border-[var(--te-accent-orange)] bg-[var(--te-accent-orange)] text-white'
                  : 'border-[var(--te-border)] bg-[var(--te-bg-panel)] text-[var(--te-text-primary)] hover:border-[var(--te-border-strong)]'
              }`}
            >
              <IconSpeaker size={14} />
              {isPreviewing ? <IconStop size={13} /> : <IconPlay size={13} />}
              <span>{isPreviewing ? 'STOP' : 'PREVIEW'}</span>
            </button>

            <button
              type="button"
              onClick={() => onChange({ bypass: !params.bypass })}
              data-testid="pitch-bypass-btn"
              className={`rounded-[4px] border px-2.5 py-1.5 font-mono-te text-[10px] font-semibold uppercase cursor-pointer transition-colors ${
                params.bypass
                  ? 'border-[var(--te-accent-orange)] bg-[var(--te-accent-orange-tint)] text-[var(--te-accent-orange)]'
                  : 'border-[var(--te-border)] bg-[var(--te-bg-inset)] text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)]'
              }`}
            >
              BYPASS
            </button>

            <div className="flex items-center gap-2 rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2.5 py-1.5">
              <span className="font-mono-te text-[9px] uppercase tracking-wider text-[var(--te-text-muted)]">
                OUT
              </span>
              <BarMeter
                level={meterLevel}
                peak={meterPeak}
                orientation="horizontal"
                color="teal"
                width={110}
                height={8}
              />
              <span className="w-[46px] text-right font-mono-te text-[9px] text-[var(--te-text-secondary)] tabular-nums">
                {meterDbLabel}
              </span>
            </div>
          </div>

          {/* Scope + Render */}
          <div className="flex items-center gap-2.5">
            <div
              className="inline-flex rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] p-0.5"
              role="group"
              aria-label="Render Scope"
            >
              <button
                type="button"
                onClick={() => onChange({ targetScope: 'wholeFile' })}
                data-testid="pitch-scope-whole"
                className={`px-2.5 py-1 rounded-[3px] font-mono-te text-[10px] font-medium uppercase cursor-pointer transition-colors ${
                  activeScope === 'wholeFile'
                    ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                    : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)]'
                }`}
              >
                WHOLE FILE
              </button>
              <button
                type="button"
                disabled={!hasSelection}
                onClick={() => onChange({ targetScope: 'selection' })}
                data-testid="pitch-scope-selection"
                className={`px-2.5 py-1 rounded-[3px] font-mono-te text-[10px] font-medium uppercase cursor-pointer transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                  activeScope === 'selection'
                    ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                    : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)]'
                }`}
              >
                SELECTION
              </button>
            </div>

            <button
              type="button"
              disabled={!buffer || isRendering}
              onClick={handleRender}
              data-testid="pitch-render-btn"
              className="te-btn-orange px-4 py-1.5 text-xs tracking-wider uppercase"
            >
              {isRendering ? 'RENDERING...' : 'RENDER'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
