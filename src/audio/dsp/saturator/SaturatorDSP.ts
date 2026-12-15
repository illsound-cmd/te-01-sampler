import type {
  AudioBufferSnapshot,
  SaturatorMeterSource,
  SaturatorParams,
  SaturatorShape,
} from '../../../types/audio';

export const SATURATOR_SHAPES: readonly SaturatorShape[] = [
  'Warm Tape',
  'Soft Tube',
  'Hard Valve',
  'Triode',
  'Transformer',
  'Clip',
  'Asymmetric',
] as const;

export interface SaturatorMeters {
  preVuL: number;
  preVuR: number;
  drvVuL: number;
  drvVuR: number;
  postVuL: number;
  postVuR: number;
}

const VU_REF_DBFS = -14.0;
const LIMITER_CEILING_DB = -0.3;
const LIMITER_CEILING_LIN = Math.pow(10, LIMITER_CEILING_DB / 20); // ~0.966051
const WAVESHAPER_HEADROOM = 4.0;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function linearToDbfs(amp: number): number {
  if (amp <= 1e-6) return -120;
  return 20 * Math.log10(amp);
}

export function dbfsToVu(dbfs: number): number {
  return dbfs - VU_REF_DBFS;
}

/**
 * Pure waveshaping transfer function for all 7 analog/digital saturation shapes.
 * Smoothly approaches y = x as saturation -> 0 and remains bounded and finite for large |x|.
 */
export function waveshapeSample(
  x: number,
  shape: SaturatorShape,
  saturation: number
): number {
  const a = clamp(saturation / 100, 0, 1);
  if (a <= 1e-5) {
    return x;
  }

  switch (shape) {
    case 'Warm Tape': {
      const d = 0.001 + a * 4.2;
      const norm = Math.tanh(d);
      const comp = Math.pow(norm / d, 0.72);
      const sym = (Math.tanh(x * d) / norm) * comp;
      const even = 0.045 * a * ((x * x) / (1 + 0.5 * x * x));
      return sym + even;
    }

    case 'Soft Tube': {
      const d = 0.001 + a * 5.2;
      const norm = Math.atan(d);
      const comp = Math.pow(norm / d, 0.72);
      const sym = (Math.atan(x * d) / norm) * comp;
      const tx = Math.tanh(x);
      const even = 0.065 * a * tx * tx;
      return sym + even;
    }

    case 'Hard Valve': {
      const d = 0.001 + a * 7.5;
      const norm = Math.cbrt(1 + d * d * d);
      const comp = Math.pow(norm, -0.74);
      const denom = Math.cbrt(1 + Math.pow(Math.abs(x * d), 3));
      return ((x * norm) / denom) * comp;
    }

    case 'Triode': {
      const d = 0.001 + a * 3.6;
      const u = x + 0.55 * a * x * Math.tanh(x * 1.5);
      const norm = Math.sqrt(1 + d * d);
      const comp = Math.pow(norm, -0.72);
      return ((u * norm) / Math.sqrt(1 + u * u * d * d)) * comp;
    }

    case 'Transformer': {
      const d = 0.001 + a * 5.8;
      const tx = Math.tanh(x);
      const s = x + 0.42 * a * tx * tx * tx;
      const ref = 1 + 0.42 * a * Math.pow(Math.tanh(1), 3);
      const norm = Math.tanh(d * ref);
      const comp = Math.pow(norm / d, 0.72);
      return (Math.tanh(s * d) / norm) * comp;
    }

    case 'Clip': {
      const drive = 1 + a * 4.5;
      const comp = Math.pow(drive, -0.58);
      return clamp(x * drive, -1, 1) * comp;
    }

    case 'Asymmetric': {
      const d = 0.001 + a * 4.5;
      const cPos = 1 / (1 + 1.8 * a);
      const norm = Math.tanh(d);
      const comp = Math.pow(norm / d, 0.72);
      return (
        (x >= 0
          ? (cPos * Math.tanh((x * d) / cPos)) / norm
          : Math.tanh(x * d) / norm) * comp
      );
    }
  }
}

/**
 * Generates a Float32Array curve suitable for Web Audio WaveShaperNode.
 * Input to the WaveShaperNode is scaled by 1 / WAVESHAPER_HEADROOM so signals up to +12 dBFS
 * traverse the full nonlinear curve without hard input clamping at 0 dBFS.
 */
export function buildWaveShaperCurve(
  shape: SaturatorShape,
  saturation: number,
  length = 4097
): Float32Array<ArrayBuffer> {
  const buf = new ArrayBuffer(length * 4);
  const curve = new Float32Array(buf);
  for (let i = 0; i < length; i++) {
    const norm = (i / (length - 1)) * 2 - 1;
    const x = norm * WAVESHAPER_HEADROOM;
    curve[i] = waveshapeSample(x, shape, saturation);
  }
  return curve;
}

export function buildHighSoftnessCurve(
  softness: number,
  length = 2049
): Float32Array<ArrayBuffer> {
  const buf = new ArrayBuffer(length * 4);
  const curve = new Float32Array(buf);
  const a = clamp(softness / 100, 0, 1);
  const d = 0.001 + a * 5.0;
  const norm = Math.tanh(d);
  for (let i = 0; i < length; i++) {
    const u = (i / (length - 1)) * 2 - 1;
    const x = u * WAVESHAPER_HEADROOM;
    curve[i] = a <= 1e-5 ? x : Math.tanh(x * d) / norm;
  }
  return curve;
}

export function buildOutputStageCurve(
  stage: 'LIM' | 'SAT' | 'OFF',
  length = 4097
): Float32Array<ArrayBuffer> {
  const buf = new ArrayBuffer(length * 4);
  const curve = new Float32Array(buf);
  for (let i = 0; i < length; i++) {
    const u = (i / (length - 1)) * 2 - 1;
    const x = u * WAVESHAPER_HEADROOM;
    if (stage === 'LIM') {
      curve[i] = clamp(x, -LIMITER_CEILING_LIN, LIMITER_CEILING_LIN);
    } else if (stage === 'SAT') {
      curve[i] = Math.tanh(x * 1.05) * 0.99;
    } else {
      curve[i] = x;
    }
  }
  return curve;
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

class BiquadFilterState {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  setCoeffs(c: BiquadCoeffs): void {
    this.b0 = c.b0;
    this.b1 = c.b1;
    this.b2 = c.b2;
    this.a1 = c.a1;
    this.a2 = c.a2;
  }

  reset(): void {
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }

  process(x: number): number {
    const y =
      this.b0 * x +
      this.b1 * this.x1 +
      this.b2 * this.x2 -
      this.a1 * this.y1 -
      this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = Math.abs(y) < 1e-24 ? 0 : y;
    return this.y1;
  }
}

function designLowpassButterworth(freqHz: number, sampleRate: number, q = Math.SQRT1_2): BiquadCoeffs {
  const fc = clamp(freqHz, 10, sampleRate * 0.48);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const c = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - c) / (2 * a0),
    b1: (1 - c) / a0,
    b2: (1 - c) / (2 * a0),
    a1: (-2 * c) / a0,
    a2: (1 - alpha) / a0,
  };
}

function designHighpassButterworth(freqHz: number, sampleRate: number, q = Math.SQRT1_2): BiquadCoeffs {
  const fc = clamp(freqHz, 10, sampleRate * 0.48);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const c = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + c) / (2 * a0),
    b1: -(1 + c) / a0,
    b2: (1 + c) / (2 * a0),
    a1: (-2 * c) / a0,
    a2: (1 - alpha) / a0,
  };
}

function designLowShelf(freqHz: number, gainDb: number, sampleRate: number): BiquadCoeffs {
  const fc = clamp(freqHz, 15, sampleRate * 0.45);
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = (sinW0 / 2) * Math.sqrt((A + 1 / A) * (1 / 0.707 - 1) + 2);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
  return {
    b0: (A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha)) / a0,
    b1: (2 * A * (A - 1 - (A + 1) * cosW0)) / a0,
    b2: (A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha)) / a0,
    a1: (-2 * (A - 1 + (A + 1) * cosW0)) / a0,
    a2: (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha) / a0,
  };
}

function designHighShelf(freqHz: number, gainDb: number, sampleRate: number): BiquadCoeffs {
  const fc = clamp(freqHz, 200, sampleRate * 0.47);
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = (sinW0 / 2) * Math.sqrt((A + 1 / A) * (1 / 0.707 - 1) + 2);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
  return {
    b0: (A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha)) / a0,
    b1: (-2 * A * (A - 1 + (A + 1) * cosW0)) / a0,
    b2: (A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha)) / a0,
    a1: (2 * (A - 1 - (A + 1) * cosW0)) / a0,
    a2: (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha) / a0,
  };
}

function catmullRom(ym1: number, y0: number, y1: number, y2: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * y0 +
      (-ym1 + y1) * t +
      (2 * ym1 - 5 * y0 + 4 * y1 - y2) * t2 +
      (-ym1 + 3 * y0 - 3 * y1 + y2) * t3)
  );
}

function computeChannelVu(samples: Float32Array): number {
  if (samples.length === 0) return -96;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return dbfsToVu(linearToDbfs(rms));
}

function cloneSnapshot(buf: AudioBufferSnapshot): AudioBufferSnapshot {
  return {
    sampleRate: buf.sampleRate,
    channels: buf.channels.map((ch) => new Float32Array(ch)),
    length: buf.length,
    duration: buf.duration,
  };
}

/**
 * Offline studio-grade saturator processing with:
 * - 4x Catmull-Rom oversampling + 4th-order Butterworth anti-aliasing lowpass
 * - LOW section (low-shelf EQ + low-band warm harmonic drive)
 * - 7 analog/digital waveshaping curves + 10 Hz DC blocker
 * - HIGH section (high-shelf EQ + HF soft clipping)
 * - Dry/wet mix, output gain, and LIM (-0.3 dBFS) / SAT / OFF output stage
 */
export function processSaturatorOffline(
  input: AudioBufferSnapshot,
  params: SaturatorParams
): { output: AudioBufferSnapshot; meters: SaturatorMeters } {
  const numChannels = input.channels.length;
  const len = input.length;
  const sr = input.sampleRate || 44100;

  if (params.bypass || len === 0 || numChannels === 0) {
    const out = cloneSnapshot(input);
    const vuL = numChannels > 0 ? computeChannelVu(out.channels[0]) : -96;
    const vuR = numChannels > 1 ? computeChannelVu(out.channels[1]) : vuL;
    return {
      output: out,
      meters: {
        preVuL: vuL,
        preVuR: vuR,
        drvVuL: vuL,
        drvVuR: vuR,
        postVuL: vuL,
        postVuR: vuR,
      },
    };
  }

  const inputGain = dbToGain(params.inputDb);
  const outputGain = dbToGain(params.outputDb);
  const wetMix = clamp(params.mixPercent / 100, 0, 1);
  const dryMix = 1 - wetMix;

  const lowWarmthAmt = clamp(params.lowWarmth / 100, 0, 1);
  const highSoftAmt = clamp(params.highSoftness / 100, 0, 1);

  const osRate = sr * 4;
  // 4th-order Butterworth anti-aliasing filter at 0.44 * sr (before 4:1 decimation)
  const aaStage1Coeffs = designLowpassButterworth(sr * 0.44, osRate, 0.5411961);
  const aaStage2Coeffs = designLowpassButterworth(sr * 0.44, osRate, 1.306563);
  const dcBlockCoeffs = designHighpassButterworth(10, osRate, Math.SQRT1_2);

  const lowShelfCoeffs = designLowShelf(params.lowFreqHz, params.lowLevelDb, sr);
  const lowSplitLpCoeffs = designLowpassButterworth(params.lowFreqHz, sr, Math.SQRT1_2);
  const highShelfCoeffs = designHighShelf(params.highFreqHz, params.highLevelDb, sr);
  const highSplitHpCoeffs = designHighpassButterworth(params.highFreqHz, sr, Math.SQRT1_2);

  const outChannels: Float32Array[] = [];
  const preSumSq = new Float64Array(numChannels);
  const drvSumSq = new Float64Array(numChannels);
  const postSumSq = new Float64Array(numChannels);

  // Limiter envelope state (stereo-linked when 2 channels, per-sample fast attack / release)
  const limAttackCoeff = Math.exp(-1 / (0.0004 * sr)); // 0.4 ms
  const limReleaseCoeff = Math.exp(-1 / (0.06 * sr)); // 60 ms
  const limEnv = new Float64Array(len);

  const wetChannels: Float32Array[] = [];
  const preChannels: Float32Array[] = [];

  for (let ch = 0; ch < numChannels; ch++) {
    const src = input.channels[ch];
    const preBuf = new Float32Array(len);
    const drvBuf = new Float32Array(len);
    const postBuf = new Float32Array(len);

    const lowShelf = new BiquadFilterState();
    lowShelf.setCoeffs(lowShelfCoeffs);
    const lowTapLp = new BiquadFilterState();
    lowTapLp.setCoeffs(lowSplitLpCoeffs);

    const highShelf = new BiquadFilterState();
    highShelf.setCoeffs(highShelfCoeffs);
    const highTapHp = new BiquadFilterState();
    highTapHp.setCoeffs(highSplitHpCoeffs);

    const aa1 = new BiquadFilterState();
    aa1.setCoeffs(aaStage1Coeffs);
    const aa2 = new BiquadFilterState();
    aa2.setCoeffs(aaStage2Coeffs);
    const dcBlock = new BiquadFilterState();
    dcBlock.setCoeffs(dcBlockCoeffs);

    // First pass per channel: Input -> LOW -> 4x Oversampled Shaper -> HIGH -> Mix -> OutputGain
    for (let i = 0; i < len; i++) {
      preBuf[i] = src[i] * inputGain;
      preSumSq[ch] += preBuf[i] * preBuf[i];
    }

    // Apply LOW section before main waveshaper
    const postLow = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      let s = preBuf[i];
      if (params.lowEnabled) {
        s = lowShelf.process(s);
        if (lowWarmthAmt > 1e-4) {
          const lowBand = lowTapLp.process(s);
          const drive = 1 + lowWarmthAmt * 4.5;
          const warm =
            Math.tanh(lowBand * drive + 0.16 * lowWarmthAmt * lowBand * lowBand) /
              Math.tanh(drive) -
            lowBand;
          s += warm * (0.65 * lowWarmthAmt);
        }
      }
      postLow[i] = s;
    }

    // 4x Oversampled Waveshaping + Anti-Aliasing Downsampling
    for (let i = 0; i < len; i++) {
      const xm1 = i > 0 ? postLow[i - 1] : postLow[0];
      const x0 = postLow[i];
      const x1 = i + 1 < len ? postLow[i + 1] : postLow[len - 1];
      const x2 = i + 2 < len ? postLow[i + 2] : x1;

      let decimated = 0;
      for (let sub = 0; sub < 4; sub++) {
        const interp = sub === 0 ? x0 : catmullRom(xm1, x0, x1, x2, sub * 0.25);
        const shaped = waveshapeSample(interp, params.shape, params.saturation);
        const dcClean = dcBlock.process(shaped);
        const filtered = aa2.process(aa1.process(dcClean));
        if (sub === 0) {
          decimated = filtered;
        }
      }

      // HIGH section (high-shelf EQ + HF soft clipping)
      let y = decimated;
      if (params.highEnabled) {
        y = highShelf.process(y);
        if (highSoftAmt > 1e-4) {
          const hi = highTapHp.process(y);
          const lo = y - hi;
          const hfDrive = 1 + highSoftAmt * 5.0;
          const hiSoft = Math.tanh(hi * hfDrive) / Math.tanh(hfDrive);
          y = lo + hiSoft;
        }
      }

      drvBuf[i] = y;
      drvSumSq[ch] += y * y;
      postBuf[i] = (dryMix * preBuf[i] + wetMix * y) * outputGain;
    }

    preChannels.push(preBuf);
    wetChannels.push(postBuf);
  }

  // Output Stage (LIM / SAT / OFF) — stereo-linked limiter envelope for LIM
  if (params.outputStage === 'LIM') {
    let env = 0;
    for (let i = 0; i < len; i++) {
      let peak = 0;
      for (let ch = 0; ch < numChannels; ch++) {
        const a = Math.abs(wetChannels[ch][i]);
        if (a > peak) peak = a;
      }
      if (peak > env) {
        env = limAttackCoeff * env + (1 - limAttackCoeff) * peak;
      } else {
        env = limReleaseCoeff * env + (1 - limReleaseCoeff) * peak;
      }
      limEnv[i] = env;
    }
  }

  for (let ch = 0; ch < numChannels; ch++) {
    const buf = wetChannels[ch];
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      let s = buf[i];
      if (params.outputStage === 'LIM') {
        const gain = limEnv[i] > LIMITER_CEILING_LIN ? LIMITER_CEILING_LIN / limEnv[i] : 1;
        s = clamp(s * gain, -LIMITER_CEILING_LIN, LIMITER_CEILING_LIN);
      } else if (params.outputStage === 'SAT') {
        s = Math.tanh(s * 1.05) * 0.99;
      }
      out[i] = s;
      postSumSq[ch] += s * s;
    }
    outChannels.push(out);
  }

  const preVuL = dbfsToVu(linearToDbfs(Math.sqrt(preSumSq[0] / len)));
  const preVuR =
    numChannels > 1 ? dbfsToVu(linearToDbfs(Math.sqrt(preSumSq[1] / len))) : preVuL;
  const drvVuL = dbfsToVu(linearToDbfs(Math.sqrt(drvSumSq[0] / len)));
  const drvVuR =
    numChannels > 1 ? dbfsToVu(linearToDbfs(Math.sqrt(drvSumSq[1] / len))) : drvVuL;
  const postVuL = dbfsToVu(linearToDbfs(Math.sqrt(postSumSq[0] / len)));
  const postVuR =
    numChannels > 1 ? dbfsToVu(linearToDbfs(Math.sqrt(postSumSq[1] / len))) : postVuL;

  return {
    output: {
      sampleRate: sr,
      channels: outChannels,
      length: len,
      duration: len / sr,
    },
    meters: {
      preVuL,
      preVuR,
      drvVuL,
      drvVuR,
      postVuL,
      postVuR,
    },
  };
}

/**
 * Real-time Web Audio saturator preview engine using:
 * - WaveShaperNode (4x oversample)
 * - Low/High BiquadFilterNodes
 * - DynamicsCompressorNode (-0.3 dBFS brickwall limiter)
 * - PRE / DRV / POST stereo AnalyserNodes for live AnalogVUMeter telemetry
 */
export class SaturatorPreviewPlayer {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private playing = false;

  // Graph nodes
  private inputGain: GainNode | null = null;
  private bypassDryGain: GainNode | null = null;
  private bypassWetGain: GainNode | null = null;
  private dryMixGain: GainNode | null = null;
  private wetMixGain: GainNode | null = null;

  private lowShelf: BiquadFilterNode | null = null;
  private preShaperScale: GainNode | null = null;
  private waveShaper: WaveShaperNode | null = null;
  private dcBlocker: BiquadFilterNode | null = null;
  private highShelf: BiquadFilterNode | null = null;
  private highSoftSplitter: BiquadFilterNode | null = null;
  private highSoftShaper: WaveShaperNode | null = null;
  private highSoftScale: GainNode | null = null;
  private highCancelGain: GainNode | null = null;
  private highSoftOutGain: GainNode | null = null;
  private highCombineGain: GainNode | null = null;

  private outputGain: GainNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;
  private outputSatShaper: WaveShaperNode | null = null;
  private outLimGain: GainNode | null = null;
  private outSatGain: GainNode | null = null;
  private outOffGain: GainNode | null = null;

  private preAnalyserL: AnalyserNode | null = null;
  private preAnalyserR: AnalyserNode | null = null;
  private drvAnalyserL: AnalyserNode | null = null;
  private drvAnalyserR: AnalyserNode | null = null;
  private postAnalyserL: AnalyserNode | null = null;
  private postAnalyserR: AnalyserNode | null = null;
  private analyserBuf = new Float32Array(512);

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.buildGraph(this.ctx);
    }
    return this.ctx;
  }

  private createStereoTap(
    ctx: AudioContext
  ): { input: GainNode; left: AnalyserNode; right: AnalyserNode } {
    const input = ctx.createGain();
    const splitter = ctx.createChannelSplitter(2);
    const left = ctx.createAnalyser();
    const right = ctx.createAnalyser();
    left.fftSize = 512;
    right.fftSize = 512;
    input.connect(splitter);
    splitter.connect(left, 0);
    splitter.connect(right, 1);
    return { input, left, right };
  }

  private buildGraph(ctx: AudioContext): void {
    this.inputGain = ctx.createGain();
    this.bypassDryGain = ctx.createGain();
    this.bypassWetGain = ctx.createGain();
    this.dryMixGain = ctx.createGain();
    this.wetMixGain = ctx.createGain();

    this.lowShelf = ctx.createBiquadFilter();
    this.lowShelf.type = 'lowshelf';

    this.preShaperScale = ctx.createGain();
    this.preShaperScale.gain.value = 1 / WAVESHAPER_HEADROOM;

    this.waveShaper = ctx.createWaveShaper();
    this.waveShaper.oversample = '4x';

    this.dcBlocker = ctx.createBiquadFilter();
    this.dcBlocker.type = 'highpass';
    this.dcBlocker.frequency.value = 10;
    this.dcBlocker.Q.value = Math.SQRT1_2;

    this.highShelf = ctx.createBiquadFilter();
    this.highShelf.type = 'highshelf';

    this.highSoftSplitter = ctx.createBiquadFilter();
    this.highSoftSplitter.type = 'highpass';
    this.highSoftSplitter.Q.value = Math.SQRT1_2;
    this.highCancelGain = ctx.createGain();
    this.highCancelGain.gain.value = 0;
    this.highSoftScale = ctx.createGain();
    this.highSoftScale.gain.value = 1 / WAVESHAPER_HEADROOM;
    this.highSoftShaper = ctx.createWaveShaper();
    this.highSoftShaper.oversample = '4x';
    this.highSoftOutGain = ctx.createGain();
    this.highSoftOutGain.gain.value = 0;
    this.highCombineGain = ctx.createGain();

    this.outputGain = ctx.createGain();

    this.limiterNode = ctx.createDynamicsCompressor();
    this.limiterNode.threshold.value = LIMITER_CEILING_DB;
    this.limiterNode.knee.value = 0.5;
    this.limiterNode.ratio.value = 20;
    this.limiterNode.attack.value = 0.001;
    this.limiterNode.release.value = 0.06;

    const limPreScale = ctx.createGain();
    limPreScale.gain.value = 1 / WAVESHAPER_HEADROOM;
    const limHardClamp = ctx.createWaveShaper();
    limHardClamp.curve = buildOutputStageCurve('LIM');

    const satPreScale = ctx.createGain();
    satPreScale.gain.value = 1 / WAVESHAPER_HEADROOM;
    this.outputSatShaper = ctx.createWaveShaper();
    this.outputSatShaper.oversample = '4x';
    this.outputSatShaper.curve = buildOutputStageCurve('SAT');

    this.outLimGain = ctx.createGain();
    this.outSatGain = ctx.createGain();
    this.outOffGain = ctx.createGain();

    const preTap = this.createStereoTap(ctx);
    const drvTap = this.createStereoTap(ctx);
    const postTap = this.createStereoTap(ctx);
    this.preAnalyserL = preTap.left;
    this.preAnalyserR = preTap.right;
    this.drvAnalyserL = drvTap.left;
    this.drvAnalyserR = drvTap.right;
    this.postAnalyserL = postTap.left;
    this.postAnalyserR = postTap.right;

    // Signal flow:
    // inputGain -> preTap
    this.inputGain.connect(preTap.input);
    // Dry/Wet split after inputGain
    this.inputGain.connect(this.dryMixGain);
    this.inputGain.connect(this.lowShelf);

    // Wet chain: lowShelf -> preShaperScale -> waveShaper -> dcBlocker -> highShelf
    this.lowShelf.connect(this.preShaperScale);
    this.preShaperScale.connect(this.waveShaper);
    this.waveShaper.connect(this.dcBlocker);
    this.dcBlocker.connect(this.highShelf);

    // Notch-free High-band softness: y - hi + softClip(hi)
    this.highShelf.connect(this.highCombineGain);
    this.highShelf.connect(this.highSoftSplitter);
    this.highSoftSplitter.connect(this.highCancelGain);
    this.highCancelGain.connect(this.highCombineGain);
    this.highSoftSplitter.connect(this.highSoftScale);
    this.highSoftScale.connect(this.highSoftShaper);
    this.highSoftShaper.connect(this.highSoftOutGain);
    this.highSoftOutGain.connect(this.highCombineGain);

    // Drv tap
    this.highCombineGain.connect(drvTap.input);
    this.highCombineGain.connect(this.wetMixGain);

    // Mix -> outputGain
    const mixBus = ctx.createGain();
    this.dryMixGain.connect(mixBus);
    this.wetMixGain.connect(mixBus);
    mixBus.connect(this.outputGain);

    // Output stage branches (mutually isolated)
    const postStageBus = ctx.createGain();
    this.outputGain.connect(this.limiterNode);
    this.limiterNode.connect(limPreScale);
    limPreScale.connect(limHardClamp);
    limHardClamp.connect(this.outLimGain);
    this.outLimGain.connect(postStageBus);

    this.outputGain.connect(satPreScale);
    satPreScale.connect(this.outputSatShaper);
    this.outputSatShaper.connect(this.outSatGain);
    this.outSatGain.connect(postStageBus);

    this.outputGain.connect(this.outOffGain);
    this.outOffGain.connect(postStageBus);

    // Final bypass merge
    postStageBus.connect(this.bypassWetGain);
    const masterOut = ctx.createGain();
    this.bypassDryGain.connect(masterOut);
    this.bypassWetGain.connect(masterOut);
    masterOut.connect(postTap.input);
    masterOut.connect(ctx.destination);
  }

  updateParams(params: SaturatorParams): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const tau = 0.015;

    this.inputGain?.gain.setTargetAtTime(dbToGain(params.inputDb), now, tau);
    this.outputGain?.gain.setTargetAtTime(dbToGain(params.outputDb), now, tau);

    const wet = clamp(params.mixPercent / 100, 0, 1);
    this.dryMixGain?.gain.setTargetAtTime(1 - wet, now, tau);
    this.wetMixGain?.gain.setTargetAtTime(wet, now, tau);

    const isBypass = params.bypass;
    this.bypassDryGain?.gain.setTargetAtTime(isBypass ? 1 : 0, now, tau);
    this.bypassWetGain?.gain.setTargetAtTime(isBypass ? 0 : 1, now, tau);

    if (this.lowShelf) {
      this.lowShelf.frequency.setTargetAtTime(clamp(params.lowFreqHz, 20, 500), now, tau);
      const lowBoost = params.lowEnabled
        ? params.lowLevelDb + (params.lowWarmth / 100) * 1.5
        : 0;
      this.lowShelf.gain.setTargetAtTime(lowBoost, now, tau);
    }

    if (this.waveShaper) {
      this.waveShaper.curve = buildWaveShaperCurve(params.shape, params.saturation);
    }

    if (
      this.highShelf &&
      this.highSoftSplitter &&
      this.highSoftShaper &&
      this.highCancelGain &&
      this.highSoftOutGain
    ) {
      const hf = clamp(params.highFreqHz, 1000, 16000);
      const hfSoftActive = params.highEnabled && params.highSoftness > 0.5;
      this.highShelf.frequency.setTargetAtTime(hf, now, tau);
      this.highShelf.gain.setTargetAtTime(params.highEnabled ? params.highLevelDb : 0, now, tau);
      this.highSoftSplitter.frequency.setTargetAtTime(hf, now, tau);
      this.highCancelGain.gain.setTargetAtTime(hfSoftActive ? -1 : 0, now, tau);
      this.highSoftOutGain.gain.setTargetAtTime(hfSoftActive ? 1 : 0, now, tau);
      this.highSoftShaper.curve = buildHighSoftnessCurve(
        hfSoftActive ? params.highSoftness : 0
      );
    }

    this.outLimGain?.gain.setTargetAtTime(params.outputStage === 'LIM' ? 1 : 0, now, tau);
    this.outSatGain?.gain.setTargetAtTime(params.outputStage === 'SAT' ? 1 : 0, now, tau);
    this.outOffGain?.gain.setTargetAtTime(params.outputStage === 'OFF' ? 1 : 0, now, tau);
  }

  async start(
    buffer: AudioBufferSnapshot,
    params: SaturatorParams,
    selection?: { startSec: number; endSec: number } | null
  ): Promise<void> {
    this.stop();
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const sr = buffer.sampleRate;
    const startFrame = selection
      ? clamp(Math.floor(selection.startSec * sr), 0, buffer.length - 1)
      : 0;
    const endFrame = selection
      ? clamp(Math.ceil(selection.endSec * sr), startFrame + 1, buffer.length)
      : buffer.length;
    const frameCount = Math.max(1, endFrame - startFrame);

    const numCh = Math.max(1, Math.min(2, buffer.channels.length));
    const audioBuf = ctx.createBuffer(2, frameCount, sr);
    for (let ch = 0; ch < 2; ch++) {
      const src = buffer.channels[Math.min(ch, numCh - 1)];
      const dst = audioBuf.getChannelData(ch);
      dst.set(src.subarray(startFrame, startFrame + frameCount));
    }

    const srcNode = ctx.createBufferSource();
    srcNode.buffer = audioBuf;
    srcNode.loop = true;

    if (this.inputGain && this.bypassDryGain) {
      srcNode.connect(this.inputGain);
      srcNode.connect(this.bypassDryGain);
    }

    this.updateParams(params);
    srcNode.start();
    this.source = srcNode;
    this.playing = true;
  }

  stop(): void {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        // ignore if already stopped
      }
      this.source.disconnect();
      this.source = null;
    }
    this.playing = false;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  private readAnalyserVu(analyser: AnalyserNode | null): number {
    if (!analyser || !this.playing) return -24;
    analyser.getFloatTimeDomainData(this.analyserBuf);
    let sumSq = 0;
    for (let i = 0; i < this.analyserBuf.length; i++) {
      const s = this.analyserBuf[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / this.analyserBuf.length);
    return dbfsToVu(linearToDbfs(rms));
  }

  getMeters(): SaturatorMeters {
    return {
      preVuL: this.readAnalyserVu(this.preAnalyserL),
      preVuR: this.readAnalyserVu(this.preAnalyserR),
      drvVuL: this.readAnalyserVu(this.drvAnalyserL),
      drvVuR: this.readAnalyserVu(this.drvAnalyserR),
      postVuL: this.readAnalyserVu(this.postAnalyserL),
      postVuR: this.readAnalyserVu(this.postAnalyserR),
    };
  }

  selectDisplayMeters(
    meters: SaturatorMeters,
    source: SaturatorMeterSource
  ): { leftVu: number; rightVu: number } {
    if (source === 'PRE') return { leftVu: meters.preVuL, rightVu: meters.preVuR };
    if (source === 'DRV') return { leftVu: meters.drvVuL, rightVu: meters.drvVuR };
    return { leftVu: meters.postVuL, rightVu: meters.postVuR };
  }

  dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
