import type {
  AudioBufferSnapshot,
  C4BandId,
  C4MeterTelemetry,
  MultibandC4Params,
} from '../../../types/audio';

export const C4_BAND_ORDER: readonly C4BandId[] = ['low', 'lmid', 'hmid', 'high'] as const;

export interface C4Preset {
  name: string;
  crossovers: [number, number, number];
  q: number;
  releaseMode: 'ARC' | 'MANUAL';
  behavior: 'ELECTRO' | 'OPTO';
  knee: 'SOFT' | 'HARD';
  outputDb: number;
  bands: Record<
    C4BandId,
    {
      thresholdDb: number;
      gainDb: number;
      rangeDb: number;
      attackMs: number;
      releaseMs: number;
    }
  >;
}

export const C4_PRESETS: readonly C4Preset[] = [
  {
    name: 'Factory Default',
    crossovers: [80, 3268, 11396],
    q: 0.5,
    releaseMode: 'ARC',
    behavior: 'ELECTRO',
    knee: 'SOFT',
    outputDb: 0.0,
    bands: {
      low: { thresholdDb: -16, gainDb: 2.4, rangeDb: -6.0, attackMs: 4.5, releaseMs: 65 },
      lmid: { thresholdDb: -14, gainDb: 1.0, rangeDb: -4.5, attackMs: 10.0, releaseMs: 20 },
      hmid: { thresholdDb: -15.5, gainDb: 1.5, rangeDb: -5.0, attackMs: 8.0, releaseMs: 12 },
      high: { thresholdDb: -18, gainDb: 3.2, rangeDb: -3.0, attackMs: 2.5, releaseMs: 108 },
    },
  },
  {
    name: 'Multi Electro Mastering',
    crossovers: [95, 2200, 9500],
    q: 0.5,
    releaseMode: 'ARC',
    behavior: 'ELECTRO',
    knee: 'SOFT',
    outputDb: 0.5,
    bands: {
      low: { thresholdDb: -18, gainDb: 1.5, rangeDb: -4.5, attackMs: 12.0, releaseMs: 90 },
      lmid: { thresholdDb: -16, gainDb: 0.5, rangeDb: -4.0, attackMs: 18.0, releaseMs: 70 },
      hmid: { thresholdDb: -16, gainDb: 1.2, rangeDb: -4.5, attackMs: 10.0, releaseMs: 55 },
      high: { thresholdDb: -19, gainDb: 2.0, rangeDb: -3.5, attackMs: 4.0, releaseMs: 45 },
    },
  },
  {
    name: 'Pop Vocal Control',
    crossovers: [120, 2600, 8800],
    q: 0.65,
    releaseMode: 'ARC',
    behavior: 'OPTO',
    knee: 'SOFT',
    outputDb: 0.0,
    bands: {
      low: { thresholdDb: -22, gainDb: -1.5, rangeDb: -8.0, attackMs: 8.0, releaseMs: 80 },
      lmid: { thresholdDb: -18, gainDb: 1.8, rangeDb: -5.5, attackMs: 6.0, releaseMs: 60 },
      hmid: { thresholdDb: -15, gainDb: 2.4, rangeDb: -6.5, attackMs: 3.5, releaseMs: 45 },
      high: { thresholdDb: -17, gainDb: 1.5, rangeDb: -7.0, attackMs: 1.5, releaseMs: 35 },
    },
  },
  {
    name: 'Drum Bus Glue',
    crossovers: [100, 1800, 7500],
    q: 0.5,
    releaseMode: 'MANUAL',
    behavior: 'ELECTRO',
    knee: 'HARD',
    outputDb: 1.2,
    bands: {
      low: { thresholdDb: -15, gainDb: 2.8, rangeDb: -7.5, attackMs: 18.0, releaseMs: 75 },
      lmid: { thresholdDb: -17, gainDb: -0.8, rangeDb: -5.5, attackMs: 14.0, releaseMs: 55 },
      hmid: { thresholdDb: -14, gainDb: 1.6, rangeDb: -5.0, attackMs: 9.0, releaseMs: 40 },
      high: { thresholdDb: -16, gainDb: 2.5, rangeDb: -4.0, attackMs: 3.0, releaseMs: 30 },
    },
  },
  {
    name: 'Bass & Sub Tighten',
    crossovers: [65, 280, 4200],
    q: 0.5,
    releaseMode: 'ARC',
    behavior: 'OPTO',
    knee: 'SOFT',
    outputDb: 0.0,
    bands: {
      low: { thresholdDb: -18, gainDb: 1.8, rangeDb: -9.0, attackMs: 10.0, releaseMs: 120 },
      lmid: { thresholdDb: -16, gainDb: 1.0, rangeDb: -6.5, attackMs: 8.0, releaseMs: 75 },
      hmid: { thresholdDb: -14, gainDb: 0.0, rangeDb: -3.0, attackMs: 12.0, releaseMs: 50 },
      high: { thresholdDb: -14, gainDb: 0.5, rangeDb: -2.0, attackMs: 5.0, releaseMs: 40 },
    },
  },
  {
    name: 'Neutral Flat Reference',
    crossovers: [80, 3268, 11396],
    q: 0.5,
    releaseMode: 'ARC',
    behavior: 'ELECTRO',
    knee: 'SOFT',
    outputDb: 0.0,
    bands: {
      low: { thresholdDb: 0, gainDb: 0, rangeDb: 0, attackMs: 10, releaseMs: 80 },
      lmid: { thresholdDb: 0, gainDb: 0, rangeDb: 0, attackMs: 10, releaseMs: 80 },
      hmid: { thresholdDb: 0, gainDb: 0, rangeDb: 0, attackMs: 10, releaseMs: 80 },
      high: { thresholdDb: 0, gainDb: 0, rangeDb: 0, attackMs: 10, releaseMs: 80 },
    },
  },
] as const;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function linearToDb(amp: number): number {
  if (amp <= 1e-6) return -120;
  return 20 * Math.log10(amp);
}

export function normalizeCrossovers(
  crossovers: [number, number, number],
  sampleRate = 44100
): [number, number, number] {
  const maxFreq = Math.min(18000, sampleRate * 0.46);
  const f0 = clamp(crossovers[0], 20, maxFreq - 120);
  const f1 = clamp(crossovers[1], Math.max(f0 * 1.12, f0 + 25), maxFreq - 60);
  const f2 = clamp(crossovers[2], Math.max(f1 * 1.12, f1 + 40), maxFreq);
  return [f0, f1, f2];
}

export function getCrossoverFilterQ(qParam: number): number {
  // At default q = 0.50, returns exact 1/sqrt(2) Butterworth Q for flat LR24 summation.
  const safeQ = clamp(qParam, 0.25, 2.0);
  return Math.SQRT1_2 * Math.pow(safeQ / 0.5, 0.35);
}

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

class Biquad {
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

export function designButterworthLP(freqHz: number, sampleRate: number, q: number): BiquadCoeffs {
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

export function designButterworthHP(freqHz: number, sampleRate: number, q: number): BiquadCoeffs {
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

export function designAllpass2nd(freqHz: number, sampleRate: number, q: number): BiquadCoeffs {
  const fc = clamp(freqHz, 10, sampleRate * 0.48);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const c = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - alpha) / a0,
    b1: (-2 * c) / a0,
    b2: (1 + alpha) / a0,
    a1: (-2 * c) / a0,
    a2: (1 - alpha) / a0,
  };
}

class LR24SplitPair {
  private lp1 = new Biquad();
  private lp2 = new Biquad();
  private hp1 = new Biquad();
  private hp2 = new Biquad();

  configure(freqHz: number, sampleRate: number, q: number): void {
    const lpC = designButterworthLP(freqHz, sampleRate, q);
    const hpC = designButterworthHP(freqHz, sampleRate, q);
    this.lp1.setCoeffs(lpC);
    this.lp2.setCoeffs(lpC);
    this.hp1.setCoeffs(hpC);
    this.hp2.setCoeffs(hpC);
  }

  processLow(x: number): number {
    return this.lp2.process(this.lp1.process(x));
  }

  processHigh(x: number): number {
    return this.hp2.process(this.hp1.process(x));
  }
}

class FourBandCrossoverChannel {
  private split0 = new LR24SplitPair();
  private split1 = new LR24SplitPair();
  private split2 = new LR24SplitPair();
  private ap2Low = new Biquad();
  private ap2LMid = new Biquad();
  private ap0HMid = new Biquad();
  private ap0High = new Biquad();

  configure(crossovers: [number, number, number], sampleRate: number, q: number): void {
    const [f0, f1, f2] = normalizeCrossovers(crossovers, sampleRate);
    this.split0.configure(f0, sampleRate, q);
    this.split1.configure(f1, sampleRate, q);
    this.split2.configure(f2, sampleRate, q);

    const ap0 = designAllpass2nd(f0, sampleRate, q);
    const ap2 = designAllpass2nd(f2, sampleRate, q);
    this.ap2Low.setCoeffs(ap2);
    this.ap2LMid.setCoeffs(ap2);
    this.ap0HMid.setCoeffs(ap0);
    this.ap0High.setCoeffs(ap0);
  }

  process(x: number): [number, number, number, number] {
    const lo12 = this.split1.processLow(x);
    const hi34 = this.split1.processHigh(x);

    const low = this.ap2Low.process(this.split0.processLow(lo12));
    const lmid = this.ap2LMid.process(this.split0.processHigh(lo12));
    const hmid = this.ap0HMid.process(this.split2.processLow(hi34));
    const high = this.ap0High.process(this.split2.processHigh(hi34));
    return [low, lmid, hmid, high];
  }
}

export function getEffectiveBandParams(params: MultibandC4Params, id: C4BandId) {
  const b = params.bands[id];
  const off = params.masterOffsets;
  return {
    ...b,
    thresholdDb: clamp(b.thresholdDb + off.thresholdDb, -48, 12),
    gainDb: clamp(b.gainDb + off.gainDb, -18, 18),
    rangeDb: clamp(b.rangeDb + off.rangeDb, -24, 12),
    attackMs: clamp(b.attackMs + off.attackMs, 0.5, 200),
    releaseMs: clamp(b.releaseMs + off.releaseMs, 5, 1500),
  };
}

/**
 * Bounded Waves C4 gain computer:
 * - rangeDb < 0: downward compression bounded by [rangeDb, 0]
 * - rangeDb > 0: upward expansion bounded by [0, rangeDb]
 * - rangeDb == 0: static EQ (0 dB dynamic change)
 */
export function computeC4BandGainReductionDb(
  envDb: number,
  thresholdDb: number,
  rangeDb: number,
  knee: 'SOFT' | 'HARD'
): number {
  if (Math.abs(rangeDb) < 1e-4) return 0;

  const overDb = envDb - thresholdDb;
  let excess = 0;

  if (knee === 'HARD') {
    excess = Math.max(0, overDb);
  } else {
    const kneeWidth = 8.0;
    const halfKnee = kneeWidth * 0.5;
    if (overDb <= -halfKnee) {
      excess = 0;
    } else if (overDb < halfKnee) {
      const d = overDb + halfKnee;
      excess = (d * d) / (2 * kneeWidth);
    } else {
      excess = overDb;
    }
  }

  if (excess <= 0) return 0;

  if (rangeDb < 0) {
    const rawGr = -excess * 0.75;
    return Math.max(rangeDb, rawGr);
  } else {
    const rawExpand = excess * 0.65;
    return Math.min(rangeDb, rawExpand);
  }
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
 * Sample-accurate offline 4-band phase-aligned LR24 C4 multiband processor.
 */
export function processMultibandC4Offline(
  input: AudioBufferSnapshot,
  params: MultibandC4Params
): { output: AudioBufferSnapshot; bandGrDb: Record<C4BandId, number> } {
  const zeroGr: Record<C4BandId, number> = { low: 0, lmid: 0, hmid: 0, high: 0 };
  const numChannels = input.channels.length;
  const len = input.length;
  const sr = input.sampleRate || 44100;

  if (params.bypass || len === 0 || numChannels === 0) {
    return { output: cloneSnapshot(input), bandGrDb: zeroGr };
  }

  const crossovers = normalizeCrossovers(params.crossovers, sr);
  const qEff = getCrossoverFilterQ(params.q);

  const channelCrossovers: FourBandCrossoverChannel[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    const xover = new FourBandCrossoverChannel();
    xover.configure(crossovers, sr, qEff);
    channelCrossovers.push(xover);
  }

  const anySolo = C4_BAND_ORDER.some((id) => params.bands[id].solo);

  const effBands = C4_BAND_ORDER.map((id) => {
    const eff = getEffectiveBandParams(params, id);
    const active = !anySolo || eff.solo;
    const attackCoeff = Math.exp(-1 / ((eff.attackMs / 1000) * sr));
    const fastReleaseCoeff = Math.exp(-1 / ((Math.min(eff.releaseMs, 35) / 1000) * sr));
    const slowAttackCoeff = Math.exp(-1 / (0.08 * sr));
    const slowReleaseCoeff = Math.exp(-1 / ((Math.max(eff.releaseMs, 250) / 1000) * sr));
    return {
      id,
      eff,
      active,
      staticGainLin: eff.bypass ? 1.0 : dbToGain(eff.gainDb),
      attackCoeff,
      fastReleaseCoeff,
      slowAttackCoeff,
      slowReleaseCoeff,
    };
  });

  // Per-band envelope and dynamics state (stereo-linked)
  const detEnv = new Float64Array(4);
  const slowEnv = new Float64Array(4);
  const currentGrDb = new Float64Array(4);
  const peakGrDb = new Float64Array(4);

  const outChannels = input.channels.map(() => new Float32Array(len));
  const masterOutGain = dbToGain(clamp(params.outputDb, -18, 18));
  const bandSamples = new Float64Array(numChannels * 4);

  for (let i = 0; i < len; i++) {
    // 1. Run LR24 phase-aligned crossover for each channel
    for (let ch = 0; ch < numChannels; ch++) {
      const [b0, b1, b2, b3] = channelCrossovers[ch].process(input.channels[ch][i]);
      const base = ch * 4;
      bandSamples[base] = b0;
      bandSamples[base + 1] = b1;
      bandSamples[base + 2] = b2;
      bandSamples[base + 3] = b3;
    }

    // 2. Stereo-linked envelope follower & C4 gain computer per band
    for (let b = 0; b < 4; b++) {
      const cfg = effBands[b];
      if (!cfg.active) {
        continue;
      }

      if (cfg.eff.bypass) {
        currentGrDb[b] = 0;
        continue;
      }

      let det = 0;
      for (let ch = 0; ch < numChannels; ch++) {
        const a = Math.abs(bandSamples[ch * 4 + b]);
        if (a > det) det = a;
      }

      // Fast detector envelope
      if (det > detEnv[b]) {
        detEnv[b] = cfg.attackCoeff * detEnv[b] + (1 - cfg.attackCoeff) * det;
      } else {
        detEnv[b] = cfg.fastReleaseCoeff * detEnv[b] + (1 - cfg.fastReleaseCoeff) * det;
      }

      // Slow RMS-like tracker for ARC
      if (det > slowEnv[b]) {
        slowEnv[b] = cfg.slowAttackCoeff * slowEnv[b] + (1 - cfg.slowAttackCoeff) * det;
      } else {
        slowEnv[b] = cfg.slowReleaseCoeff * slowEnv[b] + (1 - cfg.slowReleaseCoeff) * det;
      }

      const envDb = linearToDb(detEnv[b]);
      const targetGrDb = computeC4BandGainReductionDb(
        envDb,
        cfg.eff.thresholdDb,
        cfg.eff.rangeDb,
        params.knee
      );

      // Determine effective release time from ARC + ELECTRO/OPTO
      let releaseMsEff = cfg.eff.releaseMs;
      if (params.releaseMode === 'ARC') {
        const crest = detEnv[b] / Math.max(slowEnv[b], 1e-6);
        // High crest (transient) -> quicker recovery; low crest (sustained) -> smoother long release
        const arcFactor = clamp(1.35 - 0.35 * (crest - 1.0), 0.35, 1.45);
        releaseMsEff = clamp(releaseMsEff * arcFactor, 5, 1800);
      }

      if (params.behavior === 'ELECTRO') {
        const absRange = Math.max(1, Math.abs(cfg.eff.rangeDb));
        const ratio = Math.min(1, Math.abs(currentGrDb[b]) / absRange);
        releaseMsEff *= 0.45 + 0.55 * ratio;
      } else {
        // OPTO: slower asymptotic recovery near 0 dB
        releaseMsEff *= 0.65 + 1.35 * Math.exp(-Math.abs(currentGrDb[b]) / 3.0);
      }

      const isAttack = Math.abs(targetGrDb) > Math.abs(currentGrDb[b]);
      const tauSec = (isAttack ? cfg.eff.attackMs : Math.max(5, releaseMsEff)) / 1000;
      const smoothCoeff = Math.exp(-1 / (tauSec * sr));

      currentGrDb[b] = smoothCoeff * currentGrDb[b] + (1 - smoothCoeff) * targetGrDb;
      if (Math.abs(currentGrDb[b]) > Math.abs(peakGrDb[b])) {
        peakGrDb[b] = currentGrDb[b];
      }
    }

    // 3. Apply per-band static gain + dynamic GR, sum phase-aligned bands, apply master output
    for (let ch = 0; ch < numChannels; ch++) {
      let sum = 0;
      const base = ch * 4;
      for (let b = 0; b < 4; b++) {
        const cfg = effBands[b];
        if (!cfg.active) continue;
        const gLin = cfg.eff.bypass ? 1.0 : cfg.staticGainLin * dbToGain(currentGrDb[b]);
        sum += bandSamples[base + b] * gLin;
      }
      outChannels[ch][i] = sum * masterOutGain;
    }
  }

  return {
    output: {
      sampleRate: sr,
      channels: outChannels,
      length: len,
      duration: len / sr,
    },
    bandGrDb: {
      low: peakGrDb[0],
      lmid: peakGrDb[1],
      hmid: peakGrDb[2],
      high: peakGrDb[3],
    },
  };
}

interface Complex {
  re: number;
  im: number;
}

function cMul(a: Complex, b: Complex): Complex {
  return {
    re: a.re * b.re - a.im * b.im,
    im: a.re * b.im + a.im * b.re,
  };
}

function evalBiquadFreqResponse(c: BiquadCoeffs, w: number): Complex {
  // z^-1 = cos(w) - j sin(w), z^-2 = cos(2w) - j sin(2w)
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);

  const numRe = c.b0 + c.b1 * cos1 + c.b2 * cos2;
  const numIm = -c.b1 * sin1 - c.b2 * sin2;
  const denRe = 1 + c.a1 * cos1 + c.a2 * cos2;
  const denIm = -c.a1 * sin1 - c.a2 * sin2;

  const denom = denRe * denRe + denIm * denIm || 1e-18;
  return {
    re: (numRe * denRe + numIm * denIm) / denom,
    im: (numIm * denRe - numRe * denIm) / denom,
  };
}

/**
 * Evaluates exact complex frequency response of the 4-band phase-aligned LR24 filterbank
 * at freqHz (16 Hz .. 16 kHz) for the interactive Canvas EQ/dynamics graph.
 */
export function computeStaticCurveDb(
  freqHz: number,
  params: MultibandC4Params,
  bandGrDb?: Record<C4BandId, number>
): { totalDb: number; bandDb: Record<C4BandId, number> } {
  const sr = 44100;
  const [f0, f1, f2] = normalizeCrossovers(params.crossovers, sr);
  const q = getCrossoverFilterQ(params.q);
  const w = (2 * Math.PI * clamp(freqHz, 5, sr * 0.49)) / sr;

  const lp0 = evalBiquadFreqResponse(designButterworthLP(f0, sr, q), w);
  const hp0 = evalBiquadFreqResponse(designButterworthHP(f0, sr, q), w);
  const lp1 = evalBiquadFreqResponse(designButterworthLP(f1, sr, q), w);
  const hp1 = evalBiquadFreqResponse(designButterworthHP(f1, sr, q), w);
  const lp2 = evalBiquadFreqResponse(designButterworthLP(f2, sr, q), w);
  const hp2 = evalBiquadFreqResponse(designButterworthHP(f2, sr, q), w);

  const l0 = cMul(lp0, lp0);
  const h0 = cMul(hp0, hp0);
  const l1 = cMul(lp1, lp1);
  const h1 = cMul(hp1, hp1);
  const l2 = cMul(lp2, lp2);
  const h2 = cMul(hp2, hp2);

  const a0 = evalBiquadFreqResponse(designAllpass2nd(f0, sr, q), w);
  const a2 = evalBiquadFreqResponse(designAllpass2nd(f2, sr, q), w);

  const hBands: Record<C4BandId, Complex> = {
    low: cMul(a2, cMul(l0, l1)),
    lmid: cMul(a2, cMul(h0, l1)),
    hmid: cMul(a0, cMul(l2, h1)),
    high: cMul(a0, cMul(h2, h1)),
  };

  const anySolo = C4_BAND_ORDER.some((id) => params.bands[id].solo);
  const bandDb: Record<C4BandId, number> = { low: -60, lmid: -60, hmid: -60, high: -60 };
  let sumRe = 0;
  let sumIm = 0;

  for (const id of C4_BAND_ORDER) {
    const eff = getEffectiveBandParams(params, id);
    let gainLin = 1;
    if (params.bypass) {
      gainLin = 1;
    } else if (anySolo && !eff.solo) {
      gainLin = 0;
    } else if (eff.bypass) {
      gainLin = 1;
    } else {
      const gr = bandGrDb ? bandGrDb[id] : 0;
      gainLin = dbToGain(eff.gainDb + gr);
    }

    const h = hBands[id];
    const scaledRe = h.re * gainLin;
    const scaledIm = h.im * gainLin;
    sumRe += scaledRe;
    sumIm += scaledIm;

    const bandMag = Math.hypot(scaledRe, scaledIm);
    bandDb[id] = clamp(20 * Math.log10(Math.max(bandMag, 1e-6)), -60, 24);
  }

  const totalMag = Math.hypot(sumRe, sumIm);
  const totalDb = clamp(20 * Math.log10(Math.max(totalMag, 1e-6)), -60, 24);

  return { totalDb, bandDb };
}

/**
 * Real-time Web Audio C4 4-band LR24 audition player used inside the expanded MultibandC4Modal.
 */
export class C4PreviewPlayer {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private playing = false;

  private dryBypassGain: GainNode | null = null;
  private wetBypassGain: GainNode | null = null;
  private inputNode: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private outSplitter: ChannelSplitterNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private fftAnalyser: AnalyserNode | null = null;

  // Crossover biquad banks
  private lp1a: BiquadFilterNode | null = null;
  private lp1b: BiquadFilterNode | null = null;
  private hp1a: BiquadFilterNode | null = null;
  private hp1b: BiquadFilterNode | null = null;

  private lp0a: BiquadFilterNode | null = null;
  private lp0b: BiquadFilterNode | null = null;
  private hp0a: BiquadFilterNode | null = null;
  private hp0b: BiquadFilterNode | null = null;

  private lp2a: BiquadFilterNode | null = null;
  private lp2b: BiquadFilterNode | null = null;
  private hp2a: BiquadFilterNode | null = null;
  private hp2b: BiquadFilterNode | null = null;

  private ap2Low: BiquadFilterNode | null = null;
  private ap2LMid: BiquadFilterNode | null = null;
  private ap0HMid: BiquadFilterNode | null = null;
  private ap0High: BiquadFilterNode | null = null;

  private bandComps: Record<C4BandId, DynamicsCompressorNode> | null = null;
  private bandGains: Record<C4BandId, GainNode> | null = null;
  private timeBuf = new Float32Array(512);
  private fftBuf = new Float32Array(128);

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.buildGraph(this.ctx);
    }
    return this.ctx;
  }

  private buildGraph(ctx: AudioContext): void {
    this.inputNode = ctx.createGain();
    this.dryBypassGain = ctx.createGain();
    this.wetBypassGain = ctx.createGain();
    this.masterGain = ctx.createGain();

    const makeFilter = (type: BiquadFilterType) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.Q.value = Math.SQRT1_2;
      return f;
    };

    this.lp1a = makeFilter('lowpass');
    this.lp1b = makeFilter('lowpass');
    this.hp1a = makeFilter('highpass');
    this.hp1b = makeFilter('highpass');

    this.lp0a = makeFilter('lowpass');
    this.lp0b = makeFilter('lowpass');
    this.hp0a = makeFilter('highpass');
    this.hp0b = makeFilter('highpass');

    this.lp2a = makeFilter('lowpass');
    this.lp2b = makeFilter('lowpass');
    this.hp2a = makeFilter('highpass');
    this.hp2b = makeFilter('highpass');

    this.ap2Low = makeFilter('allpass');
    this.ap2LMid = makeFilter('allpass');
    this.ap0HMid = makeFilter('allpass');
    this.ap0High = makeFilter('allpass');

    this.bandComps = {
      low: ctx.createDynamicsCompressor(),
      lmid: ctx.createDynamicsCompressor(),
      hmid: ctx.createDynamicsCompressor(),
      high: ctx.createDynamicsCompressor(),
    };
    this.bandGains = {
      low: ctx.createGain(),
      lmid: ctx.createGain(),
      hmid: ctx.createGain(),
      high: ctx.createGain(),
    };

    // Tree wiring
    this.inputNode.connect(this.lp1a);
    this.lp1a.connect(this.lp1b);
    this.inputNode.connect(this.hp1a);
    this.hp1a.connect(this.hp1b);

    // Low & L-Mid
    this.lp1b.connect(this.lp0a);
    this.lp0a.connect(this.lp0b);
    this.lp0b.connect(this.ap2Low);
    this.ap2Low.connect(this.bandComps.low);
    this.bandComps.low.connect(this.bandGains.low);
    this.bandGains.low.connect(this.masterGain);

    this.lp1b.connect(this.hp0a);
    this.hp0a.connect(this.hp0b);
    this.hp0b.connect(this.ap2LMid);
    this.ap2LMid.connect(this.bandComps.lmid);
    this.bandComps.lmid.connect(this.bandGains.lmid);
    this.bandGains.lmid.connect(this.masterGain);

    // H-Mid & High
    this.hp1b.connect(this.lp2a);
    this.lp2a.connect(this.lp2b);
    this.lp2b.connect(this.ap0HMid);
    this.ap0HMid.connect(this.bandComps.hmid);
    this.bandComps.hmid.connect(this.bandGains.hmid);
    this.bandGains.hmid.connect(this.masterGain);

    this.hp1b.connect(this.hp2a);
    this.hp2a.connect(this.hp2b);
    this.hp2b.connect(this.ap0High);
    this.ap0High.connect(this.bandComps.high);
    this.bandComps.high.connect(this.bandGains.high);
    this.bandGains.high.connect(this.masterGain);

    this.masterGain.connect(this.wetBypassGain);

    const outBus = ctx.createGain();
    this.dryBypassGain.connect(outBus);
    this.wetBypassGain.connect(outBus);

    this.fftAnalyser = ctx.createAnalyser();
    this.fftAnalyser.fftSize = 256;
    this.fftAnalyser.smoothingTimeConstant = 0.78;
    outBus.connect(this.fftAnalyser);

    this.outSplitter = ctx.createChannelSplitter(2);
    this.analyserL = ctx.createAnalyser();
    this.analyserR = ctx.createAnalyser();
    this.analyserL.fftSize = 512;
    this.analyserR.fftSize = 512;
    outBus.connect(this.outSplitter);
    this.outSplitter.connect(this.analyserL, 0);
    this.outSplitter.connect(this.analyserR, 1);

    outBus.connect(ctx.destination);
  }

  updateParams(params: MultibandC4Params): void {
    if (!this.ctx || !this.bandComps || !this.bandGains) return;
    const now = this.ctx.currentTime;
    const tau = 0.015;
    const [f0, f1, f2] = normalizeCrossovers(params.crossovers, this.ctx.sampleRate);
    const qEff = getCrossoverFilterQ(params.q);

    const setF = (node: BiquadFilterNode | null, f: number) => {
      if (!node) return;
      node.frequency.setTargetAtTime(f, now, tau);
      node.Q.setTargetAtTime(qEff, now, tau);
    };

    setF(this.lp0a, f0);
    setF(this.lp0b, f0);
    setF(this.hp0a, f0);
    setF(this.hp0b, f0);
    setF(this.ap0HMid, f0);
    setF(this.ap0High, f0);

    setF(this.lp1a, f1);
    setF(this.lp1b, f1);
    setF(this.hp1a, f1);
    setF(this.hp1b, f1);

    setF(this.lp2a, f2);
    setF(this.lp2b, f2);
    setF(this.hp2a, f2);
    setF(this.hp2b, f2);
    setF(this.ap2Low, f2);
    setF(this.ap2LMid, f2);

    this.dryBypassGain?.gain.setTargetAtTime(params.bypass ? 1 : 0, now, tau);
    this.wetBypassGain?.gain.setTargetAtTime(params.bypass ? 0 : 1, now, tau);
    this.masterGain?.gain.setTargetAtTime(dbToGain(clamp(params.outputDb, -18, 18)), now, tau);

    const anySolo = C4_BAND_ORDER.some((id) => params.bands[id].solo);
    for (const id of C4_BAND_ORDER) {
      const eff = getEffectiveBandParams(params, id);
      const comp = this.bandComps[id];
      const gain = this.bandGains[id];

      const active = !anySolo || eff.solo;
      if (!active) {
        gain.gain.setTargetAtTime(0, now, tau);
      } else if (eff.bypass) {
        gain.gain.setTargetAtTime(1, now, tau);
      } else {
        gain.gain.setTargetAtTime(dbToGain(eff.gainDb), now, tau);
      }

      if (eff.bypass || eff.rangeDb >= 0) {
        comp.threshold.setTargetAtTime(0, now, tau);
        comp.ratio.setTargetAtTime(1, now, tau);
      } else {
        comp.threshold.setTargetAtTime(eff.thresholdDb, now, tau);
        const ratio = clamp(1 + Math.abs(eff.rangeDb) / 3, 1.2, 12);
        comp.ratio.setTargetAtTime(ratio, now, tau);
      }
      comp.knee.setTargetAtTime(params.knee === 'SOFT' ? 10 : 0.5, now, tau);
      comp.attack.setTargetAtTime(clamp(eff.attackMs / 1000, 0.0005, 0.2), now, tau);
      comp.release.setTargetAtTime(clamp(eff.releaseMs / 1000, 0.005, 1.0), now, tau);
    }
  }

  async start(
    buffer: AudioBufferSnapshot,
    params: MultibandC4Params,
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
      audioBuf.getChannelData(ch).set(src.subarray(startFrame, startFrame + frameCount));
    }

    const srcNode = ctx.createBufferSource();
    srcNode.buffer = audioBuf;
    srcNode.loop = true;

    if (this.inputNode && this.dryBypassGain) {
      srcNode.connect(this.inputNode);
      srcNode.connect(this.dryBypassGain);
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
        // ignore
      }
      this.source.disconnect();
      this.source = null;
    }
    this.playing = false;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  private readPeak(analyser: AnalyserNode | null): number {
    if (!analyser || !this.playing) return 0;
    analyser.getFloatTimeDomainData(this.timeBuf);
    let pk = 0;
    for (let i = 0; i < this.timeBuf.length; i++) {
      const a = Math.abs(this.timeBuf[i]);
      if (a > pk) pk = a;
    }
    return clamp(pk, 0, 1.2);
  }

  getTelemetry(params: MultibandC4Params): C4MeterTelemetry {
    if (!this.playing || !this.bandComps) {
      return {
        bandGrDb: { low: 0, lmid: 0, hmid: 0, high: 0 },
        bandLevelDb: { low: -48, lmid: -48, hmid: -48, high: -48 },
        outputPeakL: 0,
        outputPeakR: 0,
        fftBins: null,
      };
    }

    const bandGrDb: Record<C4BandId, number> = {
      low: params.bypass || params.bands.low.bypass ? 0 : Math.max(params.bands.low.rangeDb, this.bandComps.low.reduction),
      lmid: params.bypass || params.bands.lmid.bypass ? 0 : Math.max(params.bands.lmid.rangeDb, this.bandComps.lmid.reduction),
      hmid: params.bypass || params.bands.hmid.bypass ? 0 : Math.max(params.bands.hmid.rangeDb, this.bandComps.hmid.reduction),
      high: params.bypass || params.bands.high.bypass ? 0 : Math.max(params.bands.high.rangeDb, this.bandComps.high.reduction),
    };

    if (this.fftAnalyser) {
      this.fftAnalyser.getFloatFrequencyData(this.fftBuf);
    }

    const peakL = this.readPeak(this.analyserL);
    const peakR = this.readPeak(this.analyserR);
    const baseLvl = linearToDb(Math.max(peakL, peakR, 1e-4));

    return {
      bandGrDb,
      bandLevelDb: {
        low: clamp(baseLvl + bandGrDb.low * 0.5, -48, 12),
        lmid: clamp(baseLvl - 1 + bandGrDb.lmid * 0.5, -48, 12),
        hmid: clamp(baseLvl - 2 + bandGrDb.hmid * 0.5, -48, 12),
        high: clamp(baseLvl - 4 + bandGrDb.high * 0.5, -48, 12),
      },
      outputPeakL: peakL,
      outputPeakR: peakR,
      fftBins: new Float32Array(this.fftBuf),
    };
  }

  dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
