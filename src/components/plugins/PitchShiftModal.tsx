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
import {
  IconClose,
  IconExpand,
  IconPitchShift,
  IconPlay,
  IconSpeaker,
  IconStop,
} from '../ui/TEIcons';

export interface PitchShiftRackProps {
  buffer: AudioBufferSnapshot | null;
  selection: { startSec: number; endSec: number } | null;
  editorBpm: number;
  params: PitchShiftParams;
  compareActive: boolean;
  isExpandedOpen?: boolean;
  onChange: (partial: Partial<PitchShiftParams>) => void;
  onToggleCompare: () => void;
  onOpenExpanded: () => void;
  onRender: (result: AudioBufferSnapshot, scope: 'wholeFile' | 'selection') => void;
}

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

interface HorizontalFaderRowProps {
  label: string;
  minLabel: string;
  maxLabel: string;
  valueLabel: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  referenceValue?: number;
  thumbColor: 'orange' | 'neutral';
  disabled?: boolean;
  accentValue?: 'orange' | 'teal' | 'neutral';
  compact?: boolean;
  testId?: string;
  valueTestId?: string;
  onChange: (v: number) => void;
}

function HorizontalFaderRow({
  label,
  minLabel,
  maxLabel,
  valueLabel,
  value,
  min,
  max,
  step,
  defaultValue,
  referenceValue,
  thumbColor,
  disabled = false,
  accentValue = 'neutral',
  compact = false,
  testId,
  valueTestId,
  onChange,
}: HorizontalFaderRowProps) {
  const valueColor =
    accentValue === 'orange'
      ? 'text-[var(--te-accent-orange)]'
      : accentValue === 'teal'
        ? 'text-[var(--te-accent-teal)]'
        : 'text-[var(--te-text-primary)]';

  return (
    <div
      className={`flex items-center gap-2 rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] ${
        compact ? 'px-2 py-0.5 min-h-[26px]' : 'px-3 py-1.5 min-h-[34px]'
      } transition-opacity ${disabled ? 'opacity-45' : ''}`}
    >
      <span
        className={`font-mono-te font-semibold tracking-wider uppercase shrink-0 ${
          compact ? 'w-[62px] text-[9px]' : 'w-[74px] text-[10px]'
        } ${accentValue === 'teal' ? 'text-[var(--te-accent-teal)]' : 'text-[var(--te-text-secondary)]'}`}
      >
        {label}
      </span>

      <span
        className={`hidden sm:inline-block font-mono-te text-right text-[var(--te-text-muted)] tabular-nums whitespace-nowrap shrink-0 ${
          compact ? 'w-[44px] text-[8px]' : 'w-[50px] text-[9px]'
        }`}
      >
        {minLabel}
      </span>

      <div className="flex-1 min-w-[80px] flex items-center">
        <Fader
          value={value}
          min={min}
          max={max}
          step={step}
          defaultValue={defaultValue}
          referenceValue={referenceValue}
          orientation="horizontal"
          fluid
          thumbColor={thumbColor}
          height={compact ? 18 : 22}
          disabled={disabled}
          testId={testId}
          label={label}
          onChange={onChange}
          className="[&>span]:hidden"
        />
      </div>

      <span
        className={`hidden sm:inline-block font-mono-te text-left text-[var(--te-text-muted)] tabular-nums whitespace-nowrap shrink-0 ${
          compact ? 'w-[44px] text-[8px]' : 'w-[50px] text-[9px]'
        }`}
      >
        {maxLabel}
      </span>

      <span
        data-testid={valueTestId}
        className={`rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-panel)] text-right font-mono-te font-semibold tabular-nums shrink-0 ${
          compact ? 'w-[62px] px-1.5 py-0.5 text-[9.5px]' : 'w-[70px] px-2 py-0.5 text-[10.5px]'
        } ${valueColor}`}
      >
        {valueLabel}
      </span>
    </div>
  );
}

interface UsePitchShiftControllerArgs {
  active: boolean;
  buffer: AudioBufferSnapshot | null;
  selection: { startSec: number; endSec: number } | null;
  editorBpm: number;
  params: PitchShiftParams;
  onChange: (partial: Partial<PitchShiftParams>) => void;
  onRender: (result: AudioBufferSnapshot, scope: 'wholeFile' | 'selection') => void;
  onAfterRender?: () => void;
}

function usePitchShiftController({
  active,
  buffer,
  selection,
  editorBpm,
  params,
  onChange,
  onRender,
  onAfterRender,
}: UsePitchShiftControllerArgs) {
  const previewRef = useRef<PitchShiftPreviewPlayer | null>(null);
  const refSynthRef = useRef<ReferencePitchSynth | null>(null);
  const fallbackCtxRef = useRef<AudioContext | null>(null);
  const wasActiveRef = useRef(false);

  const [isPreviewing, setIsPreviewing] = useState(false);
  const [meterLevel, setMeterLevel] = useState(0);
  const [meterPeak, setMeterPeak] = useState(0);
  const [isRendering, setIsRendering] = useState(false);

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

  useEffect(() => {
    if (active && !wasActiveRef.current) {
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
    wasActiveRef.current = active;
  }, [active, editorBpm, params.sourceBpm, params.targetBpm, params.ratio, onChange]);

  const stopAllAudio = useCallback(() => {
    previewRef.current?.stop();
    refSynthRef.current?.stop();
    setIsPreviewing(false);
    setMeterLevel(0);
    setMeterPeak(0);
  }, []);

  useEffect(() => {
    if (!active) {
      stopAllAudio();
    }
  }, [active, stopAllAudio]);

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

  useEffect(() => {
    if (active && isPreviewing) {
      previewRef.current?.updateParams(params);
    }
  }, [active, isPreviewing, params]);

  useEffect(() => {
    if (active && isPreviewing && buffer) {
      void previewRef.current?.start(buffer, params, selection);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeScope, buffer, selection?.startSec, selection?.endSec]);

  useEffect(() => {
    if (!active || !isPreviewing) {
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
  }, [active, isPreviewing]);

  useEffect(() => {
    const synth = refSynthRef.current;
    if (!synth) return;

    if (!active || !params.referencePitch.enabled) {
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
    active,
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
      onAfterRender?.();
    } finally {
      setIsRendering(false);
    }
  }, [buffer, isRendering, stopAllAudio, activeScope, selection, params, onRender, onAfterRender]);

  return {
    hasSelection,
    activeScope,
    sourceDurationSec,
    projectedDurationSec,
    pitchDeltaSt,
    refFreqHz,
    isPreviewing,
    meterLevel,
    meterPeak,
    isRendering,
    sourceBpmDraft,
    targetBpmDraft,
    setSourceBpmDraft,
    setTargetBpmDraft,
    setEditingSourceBpm,
    setEditingTargetBpm,
    stopAllAudio,
    commitSourceBpm,
    commitTargetBpm,
    handleRatioChange,
    handlePresetChange,
    handleTogglePreview,
    handleRender,
  };
}

interface HorizontalFaderBankProps {
  params: PitchShiftParams;
  onChange: (partial: Partial<PitchShiftParams>) => void;
  onRatioChange: (nextRatio: number) => void;
  compact?: boolean;
  prefixTestId: string;
}

function HorizontalFaderBank({
  params,
  onChange,
  onRatioChange,
  compact = false,
  prefixTestId,
}: HorizontalFaderBankProps) {
  return (
    <div className={`flex flex-col ${compact ? 'gap-1' : 'gap-1.5'}`}>
      {/* 1. RATIO (Time-Stretch primary horizontal fader) */}
      <HorizontalFaderRow
        label="RATIO"
        minLabel="0.50:1"
        maxLabel="2.00:1"
        valueLabel={`${params.ratio.toFixed(3)}:1`}
        value={clampRatio(params.ratio)}
        min={0.5}
        max={2.0}
        step={0.001}
        defaultValue={1.0}
        referenceValue={1.0}
        thumbColor="orange"
        accentValue="teal"
        compact={compact}
        testId={`${prefixTestId}-fader-ratio`}
        valueTestId={`${prefixTestId}-ratio-readout`}
        onChange={onRatioChange}
      />

      {/* 2. COARSE */}
      <HorizontalFaderRow
        label="COARSE"
        minLabel="-12 st"
        maxLabel="+12 st"
        valueLabel={`${params.coarseSemitones > 0 ? `+${params.coarseSemitones}` : params.coarseSemitones} st`}
        value={params.coarseSemitones}
        min={-12}
        max={12}
        step={1}
        defaultValue={0}
        referenceValue={0}
        thumbColor="orange"
        accentValue={params.coarseSemitones !== 0 ? 'orange' : 'neutral'}
        compact={compact}
        testId={`${prefixTestId}-fader-coarse`}
        valueTestId={`${prefixTestId}-coarse-readout`}
        onChange={(v) => onChange({ coarseSemitones: Math.round(v), presetName: 'Custom' })}
      />

      {/* 3. FINE */}
      <HorizontalFaderRow
        label="FINE"
        minLabel="-100 ct"
        maxLabel="+100 ct"
        valueLabel={`${params.fineCents > 0 ? `+${params.fineCents}` : params.fineCents} ct`}
        value={params.fineCents}
        min={-100}
        max={100}
        step={1}
        defaultValue={0}
        referenceValue={0}
        thumbColor="orange"
        compact={compact}
        testId={`${prefixTestId}-fader-fine`}
        onChange={(v) => onChange({ fineCents: Math.round(v), presetName: 'Custom' })}
      />

      {/* 4. GAIN */}
      <HorizontalFaderRow
        label="GAIN"
        minLabel="-24 dB"
        maxLabel="+24 dB"
        valueLabel={`${formatSigned(params.gainDb, 1)} dB`}
        value={params.gainDb}
        min={-24}
        max={24}
        step={0.1}
        defaultValue={0}
        referenceValue={0}
        thumbColor="neutral"
        compact={compact}
        testId={`${prefixTestId}-fader-gain`}
        onChange={(v) => onChange({ gainDb: Number(v.toFixed(1)), presetName: 'Custom' })}
      />

      {/* 5. CROSSFADE */}
      <HorizontalFaderRow
        label="CROSSFADE"
        minLabel="1 ms"
        maxLabel="100 ms"
        valueLabel={`${Math.round(params.crossfadeMs)} ms`}
        value={params.crossfadeMs}
        min={1}
        max={100}
        step={1}
        defaultValue={22}
        thumbColor="neutral"
        disabled={!params.timeCorrection}
        compact={compact}
        testId={`${prefixTestId}-fader-crossfade`}
        onChange={(v) => onChange({ crossfadeMs: Math.round(v), presetName: 'Custom' })}
      />

      {/* 6. MIN PITCH */}
      <HorizontalFaderRow
        label="MIN PITCH"
        minLabel="20 Hz"
        maxLabel="500 Hz"
        valueLabel={`${Math.round(params.minPitchHz)} Hz`}
        value={params.minPitchHz}
        min={20}
        max={500}
        step={1}
        defaultValue={60}
        thumbColor="neutral"
        disabled={!params.timeCorrection}
        compact={compact}
        testId={`${prefixTestId}-fader-minpitch`}
        onChange={(v) => onChange({ minPitchHz: Math.round(v), presetName: 'Custom' })}
      />

      {/* 7. ACCURACY */}
      <HorizontalFaderRow
        label="ACCURACY"
        minLabel="SOUND"
        maxLabel="RHYTHM"
        valueLabel={
          params.accuracy < 0
            ? `SND ${params.accuracy}`
            : params.accuracy > 0
              ? `RHY +${params.accuracy}`
              : '0 BAL'
        }
        value={params.accuracy}
        min={-50}
        max={50}
        step={1}
        defaultValue={0}
        referenceValue={0}
        thumbColor="neutral"
        disabled={!params.timeCorrection}
        compact={compact}
        testId={`${prefixTestId}-fader-accuracy`}
        onChange={(v) => onChange({ accuracy: Math.round(v), presetName: 'Custom' })}
      />
    </div>
  );
}

/**
 * Compact docked bottom-right Time-Stretch / Pitch Shift rack panel.
 */
export function PitchShiftRack({
  buffer,
  selection,
  editorBpm,
  params,
  compareActive,
  isExpandedOpen = false,
  onChange,
  onToggleCompare,
  onOpenExpanded,
  onRender,
}: PitchShiftRackProps) {
  const ctrl = usePitchShiftController({
    active: !isExpandedOpen,
    buffer,
    selection,
    editorBpm,
    params,
    onChange,
    onRender,
  });

  const meterDbLabel =
    ctrl.meterLevel <= 0.0005 ? '-INF' : `${(20 * Math.log10(ctrl.meterLevel)).toFixed(1)}`;

  return (
    <section
      data-testid="pitch-rack-panel"
      className="te-panel flex flex-col justify-between h-full min-h-0 overflow-hidden select-none"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--te-border)] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0 truncate">
          <span className="font-mono-te text-[11px] font-semibold tracking-wider uppercase text-[var(--te-text-primary)]">
            TIME STRETCH
          </span>
          <span className="font-mono-te text-[11px] tracking-wider uppercase text-[var(--te-text-muted)] truncate">
            // PITCH SHIFT LEGACY
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleCompare}
            data-testid="pitch-rack-compare-btn"
            className={`te-btn px-1.5 py-0.5 text-[9.5px] font-semibold uppercase ${
              compareActive
                ? '!border-[var(--te-accent-orange)] !bg-[var(--te-accent-orange-tint)] !text-[var(--te-accent-orange)]'
                : ''
            }`}
            title="A/B Compare with factory default"
          >
            {compareActive ? 'CMP B' : 'CMP A'}
          </button>

          <button
            type="button"
            onClick={() => onChange({ bypass: !params.bypass })}
            data-testid="pitch-rack-bypass-btn"
            className={`te-btn px-1.5 py-0.5 text-[9.5px] font-semibold uppercase ${
              params.bypass
                ? '!border-[var(--te-accent-orange)] !bg-[var(--te-accent-orange-tint)] !text-[var(--te-accent-orange)]'
                : ''
            }`}
          >
            BYP
          </button>

          <button
            type="button"
            disabled={!buffer}
            onClick={ctrl.handleTogglePreview}
            data-testid="pitch-rack-preview-btn"
            className={`te-btn inline-flex items-center gap-1 px-2 py-0.5 text-[9.5px] font-semibold uppercase ${
              ctrl.isPreviewing
                ? '!border-[var(--te-accent-orange)] !bg-[var(--te-accent-orange)] !text-white'
                : ''
            }`}
            title="Audition Time Stretch / Pitch Shift"
          >
            {ctrl.isPreviewing ? <IconStop size={10} /> : <IconPlay size={10} />}
            <span>{ctrl.isPreviewing ? 'STOP' : 'PREVIEW'}</span>
          </button>

          <button
            type="button"
            disabled={!buffer || ctrl.isRendering}
            onClick={ctrl.handleRender}
            data-testid="pitch-rack-render-btn"
            className="te-btn-orange px-2.5 py-0.5 text-[9.5px] tracking-wider uppercase"
          >
            {ctrl.isRendering ? 'RENDER...' : 'RENDER'}
          </button>

          <button
            type="button"
            onClick={onOpenExpanded}
            data-testid="pitch-rack-expand-btn"
            className="te-btn inline-flex items-center gap-1 px-1.5 py-0.5 text-[9.5px] uppercase"
            title="Open full Pitch Shift Legacy dialog"
          >
            <IconExpand size={10} />
            <span className="hidden xl:inline">EXPAND</span>
          </button>
        </div>
      </div>

      {/* BPM Sync Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--te-border)] bg-[var(--te-bg-inset)] shrink-0">
        <div className="flex items-center gap-1.5">
          <label className="flex items-center gap-1">
            <span className="font-mono-te text-[9px] uppercase text-[var(--te-text-muted)]">SRC</span>
            <input
              type="number"
              step="0.1"
              min={20}
              max={400}
              value={ctrl.sourceBpmDraft}
              data-testid="pitch-rack-source-bpm"
              onFocus={() => ctrl.setEditingSourceBpm(true)}
              onChange={(e) => {
                ctrl.setSourceBpmDraft(e.target.value);
                const parsed = parseFloat(e.target.value);
                if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 400) {
                  ctrl.commitSourceBpm(parsed);
                }
              }}
              onBlur={() => {
                ctrl.setEditingSourceBpm(false);
                const parsed = parseFloat(ctrl.sourceBpmDraft);
                if (Number.isFinite(parsed)) ctrl.commitSourceBpm(parsed);
                else ctrl.setSourceBpmDraft(params.sourceBpm.toFixed(1));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-[54px] rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] px-1.5 py-0.5 text-right font-mono-te text-[10.5px] font-semibold text-[var(--te-text-primary)] outline-none focus:border-[var(--te-accent-orange)] tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
          </label>

          <span className="font-mono-te text-[10px] text-[var(--te-accent-orange)] font-bold">→</span>

          <label className="flex items-center gap-1">
            <span className="font-mono-te text-[9px] uppercase text-[var(--te-text-muted)]">TGT</span>
            <input
              type="number"
              step="0.1"
              min={15}
              max={600}
              value={ctrl.targetBpmDraft}
              data-testid="pitch-rack-target-bpm"
              onFocus={() => ctrl.setEditingTargetBpm(true)}
              onChange={(e) => {
                ctrl.setTargetBpmDraft(e.target.value);
                const parsed = parseFloat(e.target.value);
                const minT = Math.max(15, params.sourceBpm / 2.0);
                const maxT = Math.min(600, params.sourceBpm / 0.5);
                if (Number.isFinite(parsed) && parsed >= minT && parsed <= maxT) {
                  ctrl.commitTargetBpm(parsed);
                }
              }}
              onBlur={() => {
                ctrl.setEditingTargetBpm(false);
                const parsed = parseFloat(ctrl.targetBpmDraft);
                if (Number.isFinite(parsed)) ctrl.commitTargetBpm(parsed);
                else ctrl.setTargetBpmDraft(params.targetBpm.toFixed(1));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-[54px] rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] px-1.5 py-0.5 text-right font-mono-te text-[10.5px] font-semibold text-[var(--te-accent-teal)] outline-none focus:border-[var(--te-accent-teal)] tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
          </label>

          <div className="inline-flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => ctrl.commitTargetBpm(params.targetBpm * 0.5)}
              className="te-btn px-1 py-0.5 text-[9px]"
              title="Half Target BPM"
            >
              ½x
            </button>
            <button
              type="button"
              onClick={() => ctrl.commitTargetBpm(params.targetBpm * 2.0)}
              className="te-btn px-1 py-0.5 text-[9px]"
              title="Double Target BPM"
            >
              2x
            </button>
            <button
              type="button"
              onClick={() => ctrl.commitTargetBpm(params.targetBpm - 1)}
              className="te-btn px-1 py-0.5 text-[9px]"
              title="-1 BPM"
            >
              -1
            </button>
            <button
              type="button"
              onClick={() => ctrl.commitTargetBpm(params.targetBpm + 1)}
              className="te-btn px-1 py-0.5 text-[9px]"
              title="+1 BPM"
            >
              +1
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            data-testid="pitch-rack-sync-readout"
            className="hidden sm:inline-block font-mono-te text-[9.5px] text-[var(--te-text-secondary)] tabular-nums"
          >
            {ctrl.sourceDurationSec.toFixed(2)}s→{ctrl.projectedDurationSec.toFixed(2)}s{' '}
            <span className="text-[var(--te-border-strong)]">|</span>{' '}
            <span
              className={
                Math.abs(ctrl.pitchDeltaSt) > 0.01
                  ? 'text-[var(--te-accent-orange)]'
                  : 'text-[var(--te-accent-teal)]'
              }
            >
              {formatSigned(ctrl.pitchDeltaSt, 2)}st
            </span>
          </span>

          <button
            type="button"
            onClick={() => onChange({ timeCorrection: !params.timeCorrection, presetName: 'Custom' })}
            data-testid="pitch-rack-time-corr"
            className={`rounded-[3px] border px-1.5 py-0.5 font-mono-te text-[9px] font-semibold uppercase cursor-pointer transition-colors ${
              params.timeCorrection
                ? 'border-[var(--te-accent-teal)] bg-[var(--te-accent-teal-dim)] text-[var(--te-accent-teal)]'
                : 'border-[var(--te-accent-orange)] bg-[var(--te-accent-orange-tint)] text-[var(--te-accent-orange)]'
            }`}
            title="Toggle WSOLA Time Correction vs Varispeed"
          >
            {params.timeCorrection ? 'WSOLA' : 'VARI'}
          </button>
        </div>
      </div>

      {/* Horizontal Faders Bank */}
      <div className="flex-1 min-h-0 px-3 py-1.5 flex flex-col justify-center overflow-y-auto te-scrollbar">
        <HorizontalFaderBank
          params={params}
          onChange={onChange}
          onRatioChange={ctrl.handleRatioChange}
          compact
          prefixTestId="pitch-rack"
        />
      </div>

      {/* Compact Footer */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-t border-[var(--te-border)] bg-[var(--te-bg-elevated)] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <select
            value={
              PITCH_SHIFT_PRESETS.some((p) => p.name === params.presetName)
                ? params.presetName
                : 'Custom'
            }
            onChange={(e) => ctrl.handlePresetChange(e.target.value)}
            aria-label="Time Stretch Preset"
            data-testid="pitch-rack-preset-select"
            className="max-w-[140px] rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-1.5 py-0.5 font-mono-te text-[9.5px] text-[var(--te-text-primary)] outline-none focus:border-[var(--te-accent-orange)]"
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
            className={`rounded-[3px] border px-1.5 py-0.5 font-mono-te text-[9px] font-semibold uppercase cursor-pointer ${
              params.referencePitch.enabled
                ? 'border-[var(--te-accent-teal)] bg-[var(--te-accent-teal)] text-[#0A0A0A]'
                : 'border-[var(--te-border)] bg-[var(--te-bg-inset)] text-[var(--te-text-muted)] hover:text-[var(--te-text-primary)]'
            }`}
            title={`Toggle Reference Pitch Sine (${params.referencePitch.note} ${ctrl.refFreqHz.toFixed(1)}Hz)`}
          >
            REF {params.referencePitch.note}
          </button>
        </div>

        <div className="hidden sm:flex items-center gap-1.5 rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-0.5">
          <span className="font-mono-te text-[8.5px] text-[var(--te-text-muted)]">OUT</span>
          <BarMeter
            level={ctrl.meterLevel}
            peak={ctrl.meterPeak}
            orientation="horizontal"
            color="teal"
            width={64}
            height={6}
          />
          <span className="w-[30px] text-right font-mono-te text-[8.5px] text-[var(--te-text-secondary)] tabular-nums">
            {meterDbLabel}
          </span>
        </div>

        <div className="inline-flex rounded-[3px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] p-0.5 shrink-0">
          <button
            type="button"
            onClick={() => onChange({ targetScope: 'wholeFile' })}
            className={`px-1.5 py-0.5 rounded-[2px] font-mono-te text-[9px] font-medium uppercase cursor-pointer ${
              ctrl.activeScope === 'wholeFile'
                ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                : 'text-[var(--te-text-muted)]'
            }`}
          >
            WHOLE
          </button>
          <button
            type="button"
            disabled={!ctrl.hasSelection}
            onClick={() => onChange({ targetScope: 'selection' })}
            className={`px-1.5 py-0.5 rounded-[2px] font-mono-te text-[9px] font-medium uppercase cursor-pointer disabled:opacity-35 ${
              ctrl.activeScope === 'selection'
                ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                : 'text-[var(--te-text-muted)]'
            }`}
          >
            SEL
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * Full expanded Pitch Shift Legacy + BPM Time-Stretch AudioSuite modal with horizontal faders.
 */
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
  const ctrl = usePitchShiftController({
    active: isOpen,
    buffer,
    selection,
    editorBpm,
    params,
    onChange,
    onRender,
  });

  const { stopAllAudio } = ctrl;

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

  if (!isOpen) return null;

  const meterDbLabel =
    ctrl.meterLevel <= 0.0005 ? '-INF' : `${(20 * Math.log10(ctrl.meterLevel)).toFixed(1)} dB`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Pitch Shift Legacy and BPM Time-Stretch"
      data-testid="pitch-shift-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          ctrl.stopAllAudio();
          onClose();
        }
      }}
    >
      <div
        className="w-full max-w-[820px] max-h-[94vh] overflow-y-auto te-scrollbar rounded-[6px] border border-[var(--te-border-strong)] bg-[var(--te-bg-panel)] text-[var(--te-text-primary)]"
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
                ctrl.stopAllAudio();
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
              onChange={(e) => ctrl.handlePresetChange(e.target.value)}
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
              <label className="flex items-center gap-1.5">
                <span className="font-mono-te text-[9px] font-semibold tracking-wider uppercase text-[var(--te-text-secondary)]">
                  SOURCE BPM
                </span>
                <input
                  type="number"
                  step="0.1"
                  min={20}
                  max={400}
                  value={ctrl.sourceBpmDraft}
                  data-testid="source-bpm-input"
                  onFocus={() => ctrl.setEditingSourceBpm(true)}
                  onChange={(e) => {
                    ctrl.setSourceBpmDraft(e.target.value);
                    const parsed = parseFloat(e.target.value);
                    if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 400) {
                      ctrl.commitSourceBpm(parsed);
                    }
                  }}
                  onBlur={() => {
                    ctrl.setEditingSourceBpm(false);
                    const parsed = parseFloat(ctrl.sourceBpmDraft);
                    if (Number.isFinite(parsed)) {
                      ctrl.commitSourceBpm(parsed);
                    } else {
                      ctrl.setSourceBpmDraft(params.sourceBpm.toFixed(1));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  className="w-[72px] rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] px-2 py-1 text-right font-mono-te text-xs font-semibold text-[var(--te-text-primary)] outline-none focus:border-[var(--te-accent-orange)]"
                />
              </label>

              <span className="font-mono-te text-xs text-[var(--te-accent-orange)] font-bold">→</span>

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
                    value={ctrl.targetBpmDraft}
                    data-testid="target-bpm-input"
                    onFocus={() => ctrl.setEditingTargetBpm(true)}
                    onChange={(e) => {
                      ctrl.setTargetBpmDraft(e.target.value);
                      const parsed = parseFloat(e.target.value);
                      const minT = Math.max(15, params.sourceBpm / 2.0);
                      const maxT = Math.min(600, params.sourceBpm / 0.5);
                      if (Number.isFinite(parsed) && parsed >= minT && parsed <= maxT) {
                        ctrl.commitTargetBpm(parsed);
                      }
                    }}
                    onBlur={() => {
                      ctrl.setEditingTargetBpm(false);
                      const parsed = parseFloat(ctrl.targetBpmDraft);
                      if (Number.isFinite(parsed)) {
                        ctrl.commitTargetBpm(parsed);
                      } else {
                        ctrl.setTargetBpmDraft(params.targetBpm.toFixed(1));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    className="w-[72px] rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-elevated)] px-2 py-1 text-right font-mono-te text-xs font-semibold text-[var(--te-accent-teal)] outline-none focus:border-[var(--te-accent-teal)]"
                  />
                </label>

                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => ctrl.commitTargetBpm(params.targetBpm * 0.5)}
                    className="te-btn px-1.5 py-1 text-[10px]"
                    title="Half Target BPM (2x Stretch)"
                  >
                    ½x
                  </button>
                  <button
                    type="button"
                    onClick={() => ctrl.commitTargetBpm(params.targetBpm * 2.0)}
                    className="te-btn px-1.5 py-1 text-[10px]"
                    title="Double Target BPM (0.5x Stretch)"
                  >
                    2x
                  </button>
                  <button
                    type="button"
                    onClick={() => ctrl.commitTargetBpm(params.targetBpm - 1)}
                    className="te-btn px-1.5 py-1 text-[10px]"
                    title="Decrease Target BPM by 1"
                  >
                    -1
                  </button>
                  <button
                    type="button"
                    onClick={() => ctrl.commitTargetBpm(params.targetBpm + 1)}
                    className="te-btn px-1.5 py-1 text-[10px]"
                    title="Increase Target BPM by 1"
                  >
                    +1
                  </button>
                </div>
              </div>
            </div>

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
                  {ctrl.sourceDurationSec.toFixed(2)}s → {ctrl.projectedDurationSec.toFixed(2)}s
                </strong>
              </span>
              <span className="mx-1.5 text-[var(--te-border-strong)]">|</span>
              <span>
                Pitch Delta:{' '}
                <strong
                  className={
                    Math.abs(ctrl.pitchDeltaSt) > 0.01
                      ? 'text-[var(--te-accent-orange)]'
                      : 'text-[var(--te-accent-teal)]'
                  }
                >
                  {formatSigned(ctrl.pitchDeltaSt, 2)} st
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* REDESIGNED HORIZONTAL 7-FADER BANK */}
        <div className="px-4 py-3 border-b border-[var(--te-border)]">
          <HorizontalFaderBank
            params={params}
            onChange={onChange}
            onRatioChange={ctrl.handleRatioChange}
            prefixTestId="pitch"
          />
        </div>

        {/* TIME CORRECTION & REFERENCE PITCH SECTION */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 border-b border-[var(--te-border)] px-4 py-3">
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
                  {ctrl.refFreqHz.toFixed(1)} Hz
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
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!buffer}
              onClick={ctrl.handleTogglePreview}
              data-testid="pitch-preview-btn"
              className={`inline-flex items-center gap-1.5 rounded-[4px] border px-3 py-1.5 font-mono-te text-[11px] font-semibold uppercase cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                ctrl.isPreviewing
                  ? 'border-[var(--te-accent-orange)] bg-[var(--te-accent-orange)] text-white'
                  : 'border-[var(--te-border)] bg-[var(--te-bg-panel)] text-[var(--te-text-primary)] hover:border-[var(--te-border-strong)]'
              }`}
            >
              <IconSpeaker size={14} />
              {ctrl.isPreviewing ? <IconStop size={13} /> : <IconPlay size={13} />}
              <span>{ctrl.isPreviewing ? 'STOP' : 'PREVIEW'}</span>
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
                level={ctrl.meterLevel}
                peak={ctrl.meterPeak}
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
                  ctrl.activeScope === 'wholeFile'
                    ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                    : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)]'
                }`}
              >
                WHOLE FILE
              </button>
              <button
                type="button"
                disabled={!ctrl.hasSelection}
                onClick={() => onChange({ targetScope: 'selection' })}
                data-testid="pitch-scope-selection"
                className={`px-2.5 py-1 rounded-[3px] font-mono-te text-[10px] font-medium uppercase cursor-pointer transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                  ctrl.activeScope === 'selection'
                    ? 'bg-[var(--te-bg-active)] text-[var(--te-text-primary)]'
                    : 'text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)]'
                }`}
              >
                SELECTION
              </button>
            </div>

            <button
              type="button"
              disabled={!buffer || ctrl.isRendering}
              onClick={ctrl.handleRender}
              data-testid="pitch-render-btn"
              className="te-btn-orange px-4 py-1.5 text-xs tracking-wider uppercase"
            >
              {ctrl.isRendering ? 'RENDERING...' : 'RENDER'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
