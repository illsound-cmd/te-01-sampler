import type { AudioBufferSnapshot, PitchShiftParams } from '../../../types/audio';
import { PITCH_SHIFT_WORKLET_NAME, registerPitchShiftWorklet } from './PitchShiftWorklet';

export interface PitchShiftPreset {
  name: string;
  apply: (sourceBpm: number) => Partial<PitchShiftParams>;
}

export const PITCH_SHIFT_PRESETS: PitchShiftPreset[] = [
  {
    name: '<factory default>',
    apply: (sourceBpm) => ({
      presetName: '<factory default>',
      sourceBpm,
      targetBpm: sourceBpm,
      gainDb: 0,
      coarseSemitones: 0,
      fineCents: 0,
      ratio: 1.0,
      crossfadeMs: 22,
      minPitchHz: 60,
      accuracy: 0,
      timeCorrection: true,
      bypass: false,
    }),
  },
  {
    name: 'Half-Time (-50%)',
    apply: (sourceBpm) => ({
      presetName: 'Half-Time (-50%)',
      sourceBpm,
      targetBpm: Number((sourceBpm * 0.5).toFixed(2)),
      gainDb: 0,
      coarseSemitones: 0,
      fineCents: 0,
      ratio: 2.0,
      crossfadeMs: 28,
      minPitchHz: 50,
      accuracy: -20,
      timeCorrection: true,
      bypass: false,
    }),
  },
  {
    name: 'Double-Time (+100%)',
    apply: (sourceBpm) => ({
      presetName: 'Double-Time (+100%)',
      sourceBpm,
      targetBpm: Number((sourceBpm * 2.0).toFixed(2)),
      gainDb: 0,
      coarseSemitones: 0,
      fineCents: 0,
      ratio: 0.5,
      crossfadeMs: 16,
      minPitchHz: 70,
      accuracy: 25,
      timeCorrection: true,
      bypass: false,
    }),
  },
  {
    name: 'MPC Slowdown 100→75',
    apply: () => ({
      presetName: 'MPC Slowdown 100→75',
      sourceBpm: 100,
      targetBpm: 75,
      gainDb: 0,
      coarseSemitones: 0,
      fineCents: 0,
      ratio: Number((100 / 75).toFixed(4)),
      crossfadeMs: 22,
      minPitchHz: 60,
      accuracy: 15,
      timeCorrection: false,
      bypass: false,
    }),
  },
  {
    name: 'Chipmunk +12st',
    apply: (sourceBpm) => ({
      presetName: 'Chipmunk +12st',
      sourceBpm,
      targetBpm: sourceBpm,
      gainDb: 0,
      coarseSemitones: 12,
      fineCents: 0,
      ratio: 1.0,
      crossfadeMs: 18,
      minPitchHz: 80,
      accuracy: -15,
      timeCorrection: true,
      bypass: false,
    }),
  },
  {
    name: 'Octave Down -12st',
    apply: (sourceBpm) => ({
      presetName: 'Octave Down -12st',
      sourceBpm,
      targetBpm: sourceBpm,
      gainDb: 0,
      coarseSemitones: -12,
      fineCents: 0,
      ratio: 1.0,
      crossfadeMs: 30,
      minPitchHz: 45,
      accuracy: -25,
      timeCorrection: true,
      bypass: false,
    }),
  },
];

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const ALL_REFERENCE_NOTES: string[] = (() => {
  const notes: string[] = [];
  for (let octave = 1; octave <= 7; octave++) {
    for (const n of NOTE_NAMES) {
      notes.push(`${n}${octave}`);
      if (octave === 7 && n === 'C') break;
    }
  }
  return notes;
})();

const SEMITONE_MAP: Record<string, number> = {
  C: 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  F: 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
};

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function clampInt(val: number, min: number, max: number): number {
  return Math.round(clamp(val, min, max));
}

/**
 * Clamps a time-stretch ratio to the Pitch Shift RATIO slider bounds [0.5, 2.0].
 */
export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1.0;
  return Math.max(0.5, Math.min(2.0, ratio));
}

/**
 * Converts source & target BPM to duration stretch ratio (sourceBpm / targetBpm),
 * clamped to [0.25, 4.0].
 * E.g. 100 BPM -> 75 BPM => 1.3333 (slower, 1.333x duration).
 */
export function bpmToRatio(sourceBpm: number, targetBpm: number): number {
  if (!Number.isFinite(sourceBpm) || !Number.isFinite(targetBpm) || sourceBpm <= 0 || targetBpm <= 0) {
    return 1.0;
  }
  return Math.max(0.25, Math.min(4.0, sourceBpm / targetBpm));
}

/**
 * Converts source BPM & stretch ratio back to target BPM (sourceBpm / ratio).
 */
export function ratioToTargetBpm(sourceBpm: number, ratio: number): number {
  if (!Number.isFinite(sourceBpm) || sourceBpm <= 0) return 100;
  if (!Number.isFinite(ratio) || ratio <= 0) return sourceBpm;
  return sourceBpm / ratio;
}

/**
 * Returns the varispeed pitch shift in semitones corresponding to a duration ratio
 * when Time Correction is OFF: 12 * log2(1 / ratio).
 * E.g. ratio = 1.3333 (100 -> 75 BPM slower) => -4.98 st.
 */
export function varispeedSemitones(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return 12 * Math.log2(1 / ratio);
}

/**
 * Converts a musical note name ('C1'..'C7', A4 = 440 Hz) plus detune in cents
 * to frequency in Hz.
 */
export function noteToFrequency(note: string, detuneCents = 0): number {
  const cleaned = (note || 'A4').trim().toUpperCase();
  const match = /^([A-G](?:#|B)?)(-?\d+)$/.exec(cleaned);
  if (!match) {
    return 440 * Math.pow(2, detuneCents / 1200);
  }
  const [, pitchClass, octStr] = match;
  const semitone = SEMITONE_MAP[pitchClass];
  const octave = clampInt(parseInt(octStr, 10), 1, 7);
  if (semitone === undefined) {
    return 440 * Math.pow(2, detuneCents / 1200);
  }
  const midi = clampInt((octave + 1) * 12 + semitone, 24, 96); // C1=24 .. C7=96
  return 440 * Math.pow(2, (midi - 69 + detuneCents / 100) / 12);
}

/**
 * Computes live projected duration & net pitch delta in semitones for UI readouts.
 */
export function computePitchShiftStats(
  inputDurationSec: number,
  params: PitchShiftParams
): { projectedDurationSec: number; pitchDeltaSt: number } {
  const safeDur = Math.max(0, inputDurationSec);
  if (params.bypass) {
    return { projectedDurationSec: safeDur, pitchDeltaSt: 0 };
  }
  const manualSemitones = params.coarseSemitones + params.fineCents / 100;
  if (params.timeCorrection) {
    return {
      projectedDurationSec: safeDur * params.ratio,
      pitchDeltaSt: manualSemitones,
    };
  }
  const effectiveDurationRatio = params.ratio * Math.pow(2, -manualSemitones / 12);
  return {
    projectedDurationSec: safeDur * effectiveDurationRatio,
    pitchDeltaSt: varispeedSemitones(effectiveDurationRatio),
  };
}

export function cloneAudioBufferSnapshot(input: AudioBufferSnapshot): AudioBufferSnapshot {
  const channels = input.channels.map((ch) => new Float32Array(ch));
  const length = channels[0]?.length ?? input.length;
  const sampleRate = input.sampleRate || 44100;
  return {
    sampleRate,
    channels,
    length,
    duration: length / sampleRate,
  };
}

export function sliceAudioBufferSnapshot(
  input: AudioBufferSnapshot,
  startSec: number,
  endSec: number
): AudioBufferSnapshot {
  const sr = input.sampleRate || 44100;
  const startSample = clampInt(Math.floor(startSec * sr), 0, Math.max(0, input.length - 1));
  const endSample = clampInt(Math.ceil(endSec * sr), startSample + 1, input.length);
  const length = Math.max(1, endSample - startSample);
  const channels = input.channels.map((ch) => ch.slice(startSample, endSample));
  return {
    sampleRate: sr,
    channels,
    length,
    duration: length / sr,
  };
}

/**
 * 4-point Catmull-Rom cubic interpolation resampler.
 */
export function resampleCatmullRom(src: Float32Array, outLength: number): Float32Array {
  const inLen = src.length;
  const targetLen = Math.max(1, Math.round(outLength));
  if (inLen === 0) return new Float32Array(targetLen);
  if (targetLen === inLen) return new Float32Array(src);
  if (inLen === 1) {
    const out = new Float32Array(targetLen);
    out.fill(src[0]);
    return out;
  }

  const out = new Float32Array(targetLen);
  const step = inLen / targetLen;
  const maxIdx = inLen - 1;

  for (let i = 0; i < targetLen; i++) {
    const pos = i * step;
    const idx = Math.floor(pos);
    const t = pos - idx;

    const i0 = idx - 1 < 0 ? 0 : idx - 1 > maxIdx ? maxIdx : idx - 1;
    const i1 = idx < 0 ? 0 : idx > maxIdx ? maxIdx : idx;
    const i2 = idx + 1 < 0 ? 0 : idx + 1 > maxIdx ? maxIdx : idx + 1;
    const i3 = idx + 2 < 0 ? 0 : idx + 2 > maxIdx ? maxIdx : idx + 2;

    const y0 = src[i0];
    const y1 = src[i1];
    const y2 = src[i2];
    const y3 = src[i3];

    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const c3 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;

    const sample = ((c3 * t + c2) * t + c1) * t + c0;
    out[i] = Number.isFinite(sample) ? sample : 0;
  }

  return out;
}

/**
 * Waveform Similarity Overlap-Add (WSOLA) time-stretching across linked channels.
 * Keeps stereo phase coherent by computing similarity on the mono sum and
 * applying the exact optimal splice offset to all channels.
 */
export function wsolaTimeStretch(
  channels: Float32Array[],
  sampleRate: number,
  stretchFactor: number,
  options: { crossfadeMs: number; minPitchHz: number; accuracy: number }
): Float32Array[] {
  const numChannels = channels.length;
  if (numChannels === 0) return [];
  const inLen = channels[0].length;
  if (inLen === 0) return channels.map(() => new Float32Array(0));

  const safeStretch = clamp(stretchFactor, 0.125, 8.0);
  const outLen = Math.max(1, Math.round(inLen * safeStretch));

  if (Math.abs(safeStretch - 1.0) < 1e-4) {
    return channels.map((ch) => new Float32Array(ch));
  }
  if (inLen < 32) {
    return channels.map((ch) => resampleCatmullRom(ch, outLen));
  }

  const sr = sampleRate > 0 ? sampleRate : 44100;
  const crossfadeMs = clamp(options.crossfadeMs, 1, 100);
  const minPitchHz = clamp(options.minPitchHz, 20, 500);
  const accuracy = clamp(options.accuracy, -50, 50);

  // normAcc: 0.0 = SOUND (-50, smooth longer grains, wider search),
  //          1.0 = RHYTHM (+50, shorter tighter grains, transient-preserving)
  const normAcc = (accuracy + 50) / 100;

  const maxGrainBudget = Math.max(16, Math.floor(inLen * 0.45));
  const overlap = clampInt(
    Math.round((crossfadeMs / 1000) * sr),
    8,
    Math.min(Math.round(0.1 * sr), Math.floor(maxGrainBudget * 0.5))
  );

  const targetStepMs = 48 - 26 * normAcc; // 48ms (SOUND) -> 22ms (RHYTHM)
  const hopS = clampInt(Math.round((targetStepMs / 1000) * sr), overlap, Math.max(overlap, maxGrainBudget));
  const grainLen = hopS + overlap;

  const periodMax = Math.round(sr / minPitchHz);
  const tolScale = 1.25 - 0.7 * normAcc;
  const deltaMax = clampInt(
    Math.round(periodMax * tolScale),
    16,
    Math.min(Math.round(0.06 * sr), Math.max(16, Math.floor(inLen * 0.3)))
  );

  // Hann crossfade weights summing identically to 1.0 across overlap
  const fadeIn = new Float32Array(overlap);
  const fadeOut = new Float32Array(overlap);
  for (let j = 0; j < overlap; j++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * (j + 0.5)) / overlap));
    fadeIn[j] = w;
    fadeOut[j] = 1.0 - w;
  }

  // Mono reference guide for stereo-phase-locked cross-correlation
  let guide: Float32Array;
  if (numChannels === 1) {
    guide = channels[0];
  } else {
    guide = new Float32Array(inLen);
    const invCh = 1 / numChannels;
    for (let i = 0; i < inLen; i++) {
      let sum = 0;
      for (let c = 0; c < numChannels; c++) {
        sum += channels[c][i];
      }
      guide[i] = sum * invCh;
    }
  }

  const outputs = channels.map(() => new Float32Array(outLen));
  const corrStride = overlap > 256 ? Math.max(1, Math.floor(overlap / 128)) : 1;
  const searchStride = deltaMax > 96 ? 4 : 1;
  const rhythmPenalty = normAcc > 0.5 ? 0.03 * (normAcc - 0.5) * 2 : 0;

  let outPos = 0;
  let prevSrcStart = 0;
  let grainIdx = 0;

  while (outPos < outLen) {
    const remaining = outLen - outPos;
    const copyLen = Math.min(grainLen, remaining);
    const hasNextGrain = outPos + hopS < outLen;

    let bestPos = 0;

    if (grainIdx > 0) {
      const nomPos = Math.round(outPos / safeStretch);
      const natPos = clampInt(prevSrcStart + hopS, 0, Math.max(0, inLen - overlap));
      const maxStart = Math.max(0, inLen - Math.max(overlap, copyLen));

      const candMin = Math.max(0, Math.min(maxStart, nomPos - deltaMax));
      const candMax = Math.max(candMin, Math.min(maxStart, nomPos + deltaMax));

      // Reference energy over natural continuation [natPos .. natPos + overlap)
      let refEnergy = 0;
      for (let j = 0; j < overlap; j += corrStride) {
        const s = guide[natPos + j];
        refEnergy += s * s;
      }

      if (refEnergy < 1e-10 || candMin === candMax) {
        bestPos = clampInt(nomPos, candMin, candMax);
      } else {
        let bestScore = -Infinity;
        let coarseBest = clampInt(nomPos, candMin, candMax);

        // Coarse search
        for (let cand = candMin; cand <= candMax; cand += searchStride) {
          let dot = 0;
          let candEnergy = 0;
          for (let j = 0; j < overlap; j += corrStride) {
            const r = guide[natPos + j];
            const x = guide[cand + j];
            dot += r * x;
            candEnergy += x * x;
          }
          let score = dot / Math.sqrt(refEnergy * candEnergy + 1e-12);
          if (rhythmPenalty > 0 && deltaMax > 0) {
            const rel = (cand - nomPos) / deltaMax;
            score -= rhythmPenalty * rel * rel;
          }
          if (score > bestScore) {
            bestScore = score;
            coarseBest = cand;
          }
        }

        // Fine search around coarse winner
        if (searchStride > 1) {
          const fineMin = Math.max(candMin, coarseBest - searchStride);
          const fineMax = Math.min(candMax, coarseBest + searchStride);
          let fineBestScore = -Infinity;
          let fineBest = coarseBest;
          const fineCorrStep = overlap > 512 ? 2 : 1;

          for (let cand = fineMin; cand <= fineMax; cand++) {
            let dot = 0;
            let candEnergy = 0;
            for (let j = 0; j < overlap; j += fineCorrStep) {
              const r = guide[natPos + j];
              const x = guide[cand + j];
              dot += r * x;
              candEnergy += x * x;
            }
            let score = dot / Math.sqrt(refEnergy * candEnergy + 1e-12);
            if (rhythmPenalty > 0 && deltaMax > 0) {
              const rel = (cand - nomPos) / deltaMax;
              score -= rhythmPenalty * rel * rel;
            }
            if (score > fineBestScore) {
              fineBestScore = score;
              fineBest = cand;
            }
          }
          bestPos = fineBest;
        } else {
          bestPos = coarseBest;
        }
      }
    }

    // Copy & overlap-add grain into output channels
    const safeSrcLimit = inLen - 1;
    for (let ch = 0; ch < numChannels; ch++) {
      const src = channels[ch];
      const out = outputs[ch];

      if (grainIdx === 0) {
        const steadyEnd = hasNextGrain ? Math.min(hopS, copyLen) : copyLen;
        for (let j = 0; j < steadyEnd; j++) {
          const si = bestPos + j;
          out[outPos + j] = si <= safeSrcLimit ? src[si] : 0;
        }
        if (hasNextGrain) {
          const tailEnd = Math.min(grainLen, copyLen);
          for (let j = hopS; j < tailEnd; j++) {
            const si = bestPos + j;
            const s = si <= safeSrcLimit ? src[si] : 0;
            out[outPos + j] = s * fadeOut[j - hopS];
          }
        }
      } else {
        const ovEnd = Math.min(overlap, copyLen);
        for (let j = 0; j < ovEnd; j++) {
          const si = bestPos + j;
          const s = si <= safeSrcLimit ? src[si] : 0;
          out[outPos + j] += s * fadeIn[j];
        }

        const steadyEnd = hasNextGrain ? Math.min(hopS, copyLen) : copyLen;
        for (let j = overlap; j < steadyEnd; j++) {
          const si = bestPos + j;
          out[outPos + j] = si <= safeSrcLimit ? src[si] : 0;
        }

        if (hasNextGrain) {
          const tailEnd = Math.min(grainLen, copyLen);
          for (let j = hopS; j < tailEnd; j++) {
            const si = bestPos + j;
            const s = si <= safeSrcLimit ? src[si] : 0;
            out[outPos + j] = s * fadeOut[j - hopS];
          }
        }
      }
    }

    prevSrcStart = bestPos;
    outPos += hopS;
    grainIdx++;
  }

  return outputs;
}

function prepareWorkingChannels(input: AudioBufferSnapshot, channelMode: 'stereo' | 'mono'): Float32Array[] {
  const len = input.length;
  if (input.channels.length === 0) {
    return [new Float32Array(len)];
  }
  if (channelMode === 'mono') {
    if (input.channels.length === 1) {
      return [new Float32Array(input.channels[0])];
    }
    const mono = new Float32Array(len);
    const chCount = input.channels.length;
    const inv = 1 / chCount;
    for (let i = 0; i < len; i++) {
      let sum = 0;
      for (let c = 0; c < chCount; c++) {
        sum += input.channels[c][i];
      }
      mono[i] = sum * inv;
    }
    return [mono];
  }

  // 'stereo' preserves input channels (2 channels if stereo, 1 if mono)
  return input.channels.map((ch) => new Float32Array(ch));
}

function applyGainInPlace(channels: Float32Array[], gainDb: number): void {
  if (Math.abs(gainDb) < 1e-6) return;
  const gainLin = Math.pow(10, clamp(gainDb, -24, 24) / 20);
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    for (let i = 0; i < ch.length; i++) {
      ch[i] *= gainLin;
    }
  }
}

/**
 * Real offline Pitch Shift & Time-Stretch DSP processor.
 * - bypass === true: returns exact cloned input unchanged.
 * - timeCorrection === false: classic sampler varispeed via Catmull-Rom cubic interpolation.
 * - timeCorrection === true: WSOLA phase-locked granular stretch + cubic resample pitch shifting.
 */
export function processPitchShiftOffline(
  input: AudioBufferSnapshot,
  params: PitchShiftParams
): AudioBufferSnapshot {
  if (params.bypass || input.length === 0 || input.channels.length === 0) {
    return cloneAudioBufferSnapshot(input);
  }

  const sr = input.sampleRate || 44100;
  const working = prepareWorkingChannels(input, params.channelMode);
  const inLen = working[0].length;
  const semitoneShift = clamp(params.coarseSemitones, -12, 12) + clamp(params.fineCents, -100, 100) / 100;
  const ratio = clamp(params.ratio, 0.25, 4.0);

  let processed: Float32Array[];

  if (!params.timeCorrection) {
    // Classic sampler varispeed: pitch and duration scale together
    const effectiveDurationRatio = ratio * Math.pow(2, -semitoneShift / 12);
    const outLen = Math.max(1, Math.round(inLen * effectiveDurationRatio));
    processed = working.map((ch) => resampleCatmullRom(ch, outLen));
  } else {
    // Independent time-stretch & pitch-shift using WSOLA + Catmull-Rom resampling
    const pitchFactor = Math.pow(2, semitoneShift / 12);
    const finalOutLen = Math.max(1, Math.round(inLen * ratio));
    const totalWsolaStretch = ratio * pitchFactor;

    const stretched = wsolaTimeStretch(working, sr, totalWsolaStretch, {
      crossfadeMs: params.crossfadeMs,
      minPitchHz: params.minPitchHz,
      accuracy: params.accuracy,
    });

    if (Math.abs(pitchFactor - 1.0) < 1e-4 && stretched[0].length === finalOutLen) {
      processed = stretched;
    } else {
      processed = stretched.map((ch) => resampleCatmullRom(ch, finalOutLen));
    }
  }

  applyGainInPlace(processed, params.gainDb);

  const finalLen = processed[0]?.length ?? 0;
  return {
    sampleRate: sr,
    channels: processed,
    length: finalLen,
    duration: finalLen / sr,
  };
}

/**
 * Reference Pitch Sine Generator (C1..C7, A4 = 440 Hz) for pitch matching by ear.
 */
export class ReferencePitchSynth {
  private ctx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private gainNode: GainNode | null = null;
  private running = false;

  start(ctx: AudioContext, note: string, detuneCents: number, levelDb: number): void {
    if (this.running && this.ctx === ctx && this.osc && this.gainNode) {
      this.update(note, detuneCents, levelDb);
      return;
    }
    this.stop();

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const freq = noteToFrequency(note, detuneCents);
    osc.frequency.setValueAtTime(freq, ctx.currentTime);

    const gainNode = ctx.createGain();
    const targetGain = levelDb <= -95.5 ? 0 : Math.pow(10, clamp(levelDb, -96, 0) / 20);
    gainNode.gain.setValueAtTime(0, ctx.currentTime);
    gainNode.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.012);

    osc.connect(gainNode);
    gainNode.connect(ctx.destination);
    osc.start();

    this.ctx = ctx;
    this.osc = osc;
    this.gainNode = gainNode;
    this.running = true;
  }

  update(note: string, detuneCents: number, levelDb: number): void {
    if (!this.running || !this.ctx || !this.osc || !this.gainNode) return;
    const now = this.ctx.currentTime;
    const freq = noteToFrequency(note, detuneCents);
    this.osc.frequency.setTargetAtTime(freq, now, 0.01);

    const targetGain = levelDb <= -95.5 ? 0 : Math.pow(10, clamp(levelDb, -96, 0) / 20);
    this.gainNode.gain.setTargetAtTime(targetGain, now, 0.012);
  }

  stop(): void {
    if (!this.running) return;
    const osc = this.osc;
    const gainNode = this.gainNode;
    const ctx = this.ctx;

    this.running = false;
    this.osc = null;
    this.gainNode = null;
    this.ctx = null;

    if (osc && gainNode && ctx && ctx.state !== 'closed') {
      try {
        const now = ctx.currentTime;
        gainNode.gain.setTargetAtTime(0, now, 0.008);
        osc.stop(now + 0.04);
      } catch {
        try {
          osc.stop();
        } catch {
          // Ignore already stopped
        }
      }
      setTimeout(() => {
        try {
          osc.disconnect();
          gainNode.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }, 60);
    }
  }

  isRunning(): boolean {
    return this.running;
  }
}

/**
 * Looping Web Audio audition player for Pitch Shift modal with real-time
 * AudioWorklet granular preview (when available), live bypass A/B toggle,
 * varispeed preview, and instantaneous output peak level readout (0..1).
 */
export class PitchShiftPreviewPlayer {
  private ctx: AudioContext | null = null;
  private ownsCtx = false;
  private sourceNode: AudioBufferSourceNode | null = null;
  private drySourceNode: AudioBufferSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private wetGain: GainNode | null = null;
  private dryGain: GainNode | null = null;
  private fallbackGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserData: Float32Array<ArrayBuffer> | null = null;
  private playing = false;
  private currentParams: PitchShiftParams | null = null;
  private snapshot: AudioBufferSnapshot | null = null;
  private workletAvailable = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioCtx();
      this.ownsCtx = true;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  getAudioContext(): AudioContext | null {
    return this.ensureContext();
  }

  private snapshotToAudioBuffer(ctx: AudioContext, snap: AudioBufferSnapshot): AudioBuffer {
    const chCount = Math.max(1, snap.channels.length);
    const buf = ctx.createBuffer(chCount, Math.max(1, snap.length), snap.sampleRate);
    for (let c = 0; c < chCount; c++) {
      const channelData = buf.getChannelData(c);
      if (snap.channels[c]) {
        channelData.set(snap.channels[c]);
      }
    }
    return buf;
  }

  async start(
    buffer: AudioBufferSnapshot,
    params: PitchShiftParams,
    selection?: { startSec: number; endSec: number } | null
  ): Promise<void> {
    this.stop();

    const ctx = this.ensureContext();
    if (!ctx || buffer.length === 0) return;

    const previewSnap =
      params.targetScope === 'selection' &&
      selection &&
      selection.endSec - selection.startSec > 0.01
        ? sliceAudioBufferSnapshot(buffer, selection.startSec, selection.endSec)
        : cloneAudioBufferSnapshot(buffer);

    this.snapshot = previewSnap;
    this.currentParams = { ...params, referencePitch: { ...params.referencePitch } };

    this.workletAvailable = await registerPitchShiftWorklet(ctx);
    // Abort if stop() was called while awaiting worklet registration
    if (this.snapshot !== previewSnap) return;

    const audioBuf = this.snapshotToAudioBuffer(ctx, previewSnap);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.35;
    this.analyser = analyser;
    this.analyserData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    analyser.connect(ctx.destination);

    const wetGain = ctx.createGain();
    const dryGain = ctx.createGain();
    this.wetGain = wetGain;
    this.dryGain = dryGain;

    wetGain.connect(analyser);
    dryGain.connect(analyser);

    const drySrc = ctx.createBufferSource();
    drySrc.buffer = audioBuf;
    drySrc.loop = true;
    drySrc.connect(dryGain);
    this.drySourceNode = drySrc;

    const wetSrc = ctx.createBufferSource();
    wetSrc.buffer = audioBuf;
    wetSrc.loop = true;
    this.sourceNode = wetSrc;

    if (this.workletAvailable && typeof AudioWorkletNode !== 'undefined') {
      try {
        const worklet = new AudioWorkletNode(ctx, PITCH_SHIFT_WORKLET_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        wetSrc.connect(worklet);
        worklet.connect(wetGain);
        this.workletNode = worklet;
      } catch {
        this.workletAvailable = false;
      }
    }

    if (!this.workletNode) {
      // Fallback graph (gain + optional mono mix) without AudioWorklet
      const fallbackGain = ctx.createGain();
      wetSrc.connect(fallbackGain);
      fallbackGain.connect(wetGain);
      this.fallbackGain = fallbackGain;
    }

    this.playing = true;
    this.applyLiveParams(params);

    const startTime = ctx.currentTime + 0.01;
    drySrc.start(startTime);
    wetSrc.start(startTime);
  }

  updateParams(params: PitchShiftParams): void {
    this.currentParams = { ...params, referencePitch: { ...params.referencePitch } };
    if (!this.playing) return;
    this.applyLiveParams(params);
  }

  setBypass(bypass: boolean): void {
    if (!this.currentParams) return;
    this.updateParams({ ...this.currentParams, bypass });
  }

  private applyLiveParams(params: PitchShiftParams): void {
    if (!this.ctx || !this.sourceNode || !this.wetGain || !this.dryGain) return;
    const now = this.ctx.currentTime;

    const bypass = Boolean(params.bypass);
    this.wetGain.gain.setTargetAtTime(bypass ? 0 : 1, now, 0.012);
    this.dryGain.gain.setTargetAtTime(bypass ? 1 : 0, now, 0.012);

    const semitones = clamp(params.coarseSemitones, -12, 12) + clamp(params.fineCents, -100, 100) / 100;
    const pitchFactor = Math.pow(2, semitones / 12);
    const ratio = clamp(params.ratio, 0.25, 4.0);
    const gainLin = Math.pow(10, clamp(params.gainDb, -24, 24) / 20);

    if (!params.timeCorrection) {
      // Varispeed: playbackRate drives both tempo and pitch
      const effectiveDurationRatio = ratio * Math.pow(2, -semitones / 12);
      const playbackRate = clamp(1 / effectiveDurationRatio, 0.125, 8.0);
      this.sourceNode.playbackRate.setTargetAtTime(playbackRate, now, 0.015);

      if (this.workletNode) {
        this.setWorkletParam('pitchFactor', 1.0, now);
        this.setWorkletParam('gainLinear', gainLin, now);
        this.setWorkletParam('crossfadeMs', params.crossfadeMs, now);
        this.setWorkletParam('minPitchHz', params.minPitchHz, now);
        this.setWorkletParam('accuracy', params.accuracy, now);
        this.setWorkletParam('bypass', 0, now);
        this.setWorkletParam('mono', params.channelMode === 'mono' ? 1 : 0, now);
      } else if (this.fallbackGain) {
        this.fallbackGain.gain.setTargetAtTime(gainLin, now, 0.012);
        this.fallbackGain.channelCount = params.channelMode === 'mono' ? 1 : 2;
        this.fallbackGain.channelCountMode = 'explicit';
      }
    } else {
      // Time Correction ON: playbackRate adjusts tempo (1 / ratio),
      // while AudioWorklet compensates pitch by (ratio * pitchFactor)
      const playbackRate = clamp(1 / ratio, 0.25, 4.0);
      this.sourceNode.playbackRate.setTargetAtTime(playbackRate, now, 0.015);

      if (this.workletNode) {
        const compensatedPitch = clamp(ratio * pitchFactor, 0.25, 4.0);
        this.setWorkletParam('pitchFactor', compensatedPitch, now);
        this.setWorkletParam('gainLinear', gainLin, now);
        this.setWorkletParam('crossfadeMs', params.crossfadeMs, now);
        this.setWorkletParam('minPitchHz', params.minPitchHz, now);
        this.setWorkletParam('accuracy', params.accuracy, now);
        this.setWorkletParam('bypass', 0, now);
        this.setWorkletParam('mono', params.channelMode === 'mono' ? 1 : 0, now);
      } else if (this.fallbackGain) {
        this.fallbackGain.gain.setTargetAtTime(gainLin, now, 0.012);
        this.fallbackGain.channelCount = params.channelMode === 'mono' ? 1 : 2;
        this.fallbackGain.channelCountMode = 'explicit';
      }
    }
  }

  private setWorkletParam(name: string, value: number, time: number): void {
    if (!this.workletNode) return;
    const param = (this.workletNode.parameters as unknown as Map<string, AudioParam>).get(name);
    if (param) {
      param.setTargetAtTime(value, time, 0.01);
    }
  }

  /**
   * Returns instantaneous output peak level in [0..1].
   */
  getOutputPeak(): number {
    if (!this.playing || !this.analyser || !this.analyserData) return 0;
    this.analyser.getFloatTimeDomainData(this.analyserData);
    let peak = 0;
    for (let i = 0; i < this.analyserData.length; i++) {
      const abs = Math.abs(this.analyserData[i]);
      if (abs > peak) peak = abs;
    }
    return Math.min(1, peak);
  }

  isPlaying(): boolean {
    return this.playing;
  }

  stop(): void {
    this.playing = false;
    this.snapshot = null;

    const nodesToStop = [this.sourceNode, this.drySourceNode];
    for (const node of nodesToStop) {
      if (node) {
        try {
          node.stop();
        } catch {
          // Ignore already stopped
        }
        try {
          node.disconnect();
        } catch {
          // Ignore
        }
      }
    }

    const otherNodes: (AudioNode | null)[] = [
      this.workletNode,
      this.wetGain,
      this.dryGain,
      this.fallbackGain,
      this.analyser,
    ];
    for (const node of otherNodes) {
      if (node) {
        try {
          node.disconnect();
        } catch {
          // Ignore
        }
      }
    }

    this.sourceNode = null;
    this.drySourceNode = null;
    this.workletNode = null;
    this.wetGain = null;
    this.dryGain = null;
    this.fallbackGain = null;
    this.analyser = null;
    this.analyserData = null;
  }

  dispose(): void {
    this.stop();
    if (this.ownsCtx && this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.ownsCtx = false;
  }
}
