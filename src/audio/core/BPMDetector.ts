import type { AudioBufferSnapshot } from '../../types/audio';

export interface BpmDetectResult {
  bpm: number;
  confidence: number;
}

export interface TapTempoResult {
  bpm: number;
  tapCount: number;
}

function nextPowerOf2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wCos = Math.cos(angle);
    const wSin = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * curRe - im[i + j + half] * curIm;
        const vIm = re[i + j + half] * curIm + im[i + j + half] * curRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = curRe * wCos - curIm * wSin;
        curIm = curRe * wSin + curIm * wCos;
        curRe = nextRe;
      }
    }
  }
}

/**
 * Computes natural tempo preference weight across 60..180 BPM, favoring 75..155 BPM
 * to resolve half-time / double-time octave ambiguities.
 */
function tempoPriorWeight(bpm: number): number {
  if (bpm < 75) {
    // Smooth rolloff from 1.0 at 75 BPM down to ~0.72 at 60 BPM
    const t = Math.max(0, Math.min(1, (75 - bpm) / 15));
    return 1.0 - 0.28 * t;
  }
  if (bpm > 155) {
    // Smooth rolloff from 1.0 at 155 BPM down to ~0.72 at 180 BPM
    const t = Math.max(0, Math.min(1, (bpm - 155) / 25));
    return 1.0 - 0.28 * t;
  }
  // Slight gentle preference centered around ~112 BPM inside the 75-155 natural band
  const logDist = Math.log2(bpm / 112);
  return 1.0 + 0.06 * Math.exp(-(logDist * logDist) / 0.25);
}

/**
 * Estimates tempo in BPM (60..180) using onset-envelope autocorrelation with
 * natural-band octave-error correction (preferring 75..155 BPM).
 */
export function detectBpm(buf: AudioBufferSnapshot): BpmDetectResult {
  if (buf.length === 0 || buf.sampleRate <= 0 || buf.channels.length === 0 || buf.duration < 0.75) {
    return { bpm: 120, confidence: 0 };
  }

  const len = buf.length;
  const numCh = buf.channels.length;
  const mono = new Float32Array(len);
  const invCh = 1 / numCh;
  let maxSample = 0;

  for (let i = 0; i < len; i++) {
    let sum = 0;
    for (let c = 0; c < numCh; c++) {
      sum += buf.channels[c][i];
    }
    const v = sum * invCh;
    mono[i] = v;
    const a = Math.abs(v);
    if (a > maxSample) maxSample = a;
  }

  if (maxSample < 1e-6) {
    return { bpm: 120, confidence: 0 };
  }

  // 5ms hop (~200 Hz envelope resolution) + ~11ms FFT window for sharp onset tracking
  const sampleRate = buf.sampleRate;
  const winSize = Math.max(256, Math.min(2048, nextPowerOf2(Math.round(0.012 * sampleRate))));
  const hopSize = Math.max(32, Math.round(0.005 * sampleRate));
  const frameRate = sampleRate / hopSize;

  if (len < winSize) {
    return { bpm: 120, confidence: 0 };
  }

  const numFrames = Math.floor((len - winSize) / hopSize) + 1;
  if (numFrames < 40) {
    return { bpm: 120, confidence: 0 };
  }

  const hann = new Float64Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
  }

  const halfBins = winSize >> 1;
  const re = new Float64Array(winSize);
  const im = new Float64Array(winSize);
  const prevLogMag = new Float64Array(halfBins + 1);
  const env = new Float64Array(numFrames);

  for (let m = 0; m < numFrames; m++) {
    const offset = m * hopSize;
    for (let i = 0; i < winSize; i++) {
      re[i] = (mono[offset + i] / maxSample) * hann[i];
      im[i] = 0;
    }

    fftInPlace(re, im);

    let flux = 0;
    for (let k = 1; k <= halfBins; k++) {
      const mag = Math.hypot(re[k], im[k]);
      const logMag = Math.log1p(40 * mag);
      if (m > 0) {
        const diff = logMag - prevLogMag[k];
        if (diff > 0) {
          // Emphasize both low-end kick thump and upper transient snap
          const weight = k <= 4 ? 1.35 : 0.7 + 0.8 * (k / halfBins);
          flux += weight * diff;
        }
      }
      prevLogMag[k] = logMag;
    }

    if (m > 0) {
      env[m] = flux / halfBins;
    }
  }

  // Local baseline removal so steady sustain doesn't bias autocorrelation
  const baselineHalf = Math.max(4, Math.round(0.075 * frameRate));
  const rectEnv = new Float64Array(numFrames);
  let envEnergy = 0;
  for (let m = 0; m < numFrames; m++) {
    const s = Math.max(0, m - baselineHalf);
    const e = Math.min(numFrames - 1, m + baselineHalf);
    let sum = 0;
    for (let j = s; j <= e; j++) sum += env[j];
    const v = Math.max(0, env[m] - sum / (e - s + 1));
    rectEnv[m] = v;
    envEnergy += v * v;
  }

  if (envEnergy < 1e-10) {
    return { bpm: 120, confidence: 0 };
  }

  // Autocorrelation up to 3x max lag (for harmonic support up to 3*T)
  const minBpm = 60;
  const maxBpm = 180;
  const minLag = Math.max(1, Math.floor((60 / maxBpm) * frameRate) - 2);
  const maxBaseLag = Math.ceil((60 / minBpm) * frameRate) + 2;
  const maxComputeLag = Math.min(numFrames - 2, maxBaseLag * 3);

  if (maxBaseLag >= numFrames - 2) {
    return { bpm: 120, confidence: 0 };
  }

  const acf = new Float64Array(maxComputeLag + 1);
  acf[0] = 1;
  for (let lag = minLag; lag <= maxComputeLag; lag++) {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    const limit = numFrames - lag;
    for (let i = 0; i < limit; i++) {
      const a = rectEnv[i];
      const b = rectEnv[i + lag];
      dot += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA * normB);
    acf[lag] = denom > 1e-12 ? dot / denom : 0;
  }

  const sampleAcf = (lagFloat: number): number => {
    if (lagFloat < minLag || lagFloat >= maxComputeLag) return 0;
    const lo = Math.floor(lagFloat);
    const hi = Math.min(maxComputeLag, lo + 1);
    const frac = lagFloat - lo;
    return acf[lo] * (1 - frac) + acf[hi] * frac;
  };

  const scoreCandidate = (bpm: number): { score: number; rawCorr: number } => {
    const lag = (60 / bpm) * frameRate;
    const c1 = sampleAcf(lag);
    const c2 = 2 * lag <= maxComputeLag ? sampleAcf(2 * lag) : c1;
    const c3 = 3 * lag <= maxComputeLag ? sampleAcf(3 * lag) : c2;
    const periodicity = 0.65 * c1 + 0.25 * c2 + 0.1 * c3;
    return {
      score: periodicity * tempoPriorWeight(bpm),
      rawCorr: Math.max(0, Math.min(1, c1)),
    };
  };

  // Coarse grid scan (0.25 BPM step)
  let bestBpm = 120;
  let bestScore = -Infinity;
  let bestRawCorr = 0;

  for (let bpm = minBpm; bpm <= maxBpm; bpm += 0.25) {
    const { score, rawCorr } = scoreCandidate(bpm);
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
      bestRawCorr = rawCorr;
    }
  }

  // Octave-error check against natural 75..155 BPM band
  if (bestBpm < 75 && bestBpm * 2 <= 155) {
    const dbl = scoreCandidate(bestBpm * 2);
    if (dbl.rawCorr >= bestRawCorr * 0.72 && dbl.score >= bestScore * 0.85) {
      bestBpm *= 2;
      bestScore = dbl.score;
      bestRawCorr = dbl.rawCorr;
    }
  } else if (bestBpm > 155 && bestBpm / 2 >= 75) {
    const half = scoreCandidate(bestBpm / 2);
    if (half.rawCorr >= bestRawCorr * 0.72 && half.score >= bestScore * 0.85) {
      bestBpm /= 2;
      bestScore = half.score;
      bestRawCorr = half.rawCorr;
    }
  }

  // Fine refinement (+/- 1.0 BPM at 0.05 BPM step)
  const fineCenter = bestBpm;
  for (let bpm = Math.max(minBpm, fineCenter - 1.0); bpm <= Math.min(maxBpm, fineCenter + 1.0); bpm += 0.05) {
    const { score, rawCorr } = scoreCandidate(bpm);
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
      bestRawCorr = rawCorr;
    }
  }

  return {
    bpm: Number(bestBpm.toFixed(1)),
    confidence: Number(Math.max(0, Math.min(1, bestRawCorr)).toFixed(3)),
  };
}

/**
 * Tap-tempo rolling-average tracker (up to 8 intervals, auto-resets after > 2500 ms idle gap).
 */
export class TapTempoTracker {
  private intervals: number[] = [];
  private lastTapMs: number | null = null;
  private tapCount = 0;
  private readonly maxIntervals = 8;
  private readonly resetGapMs = 2500;

  tap(nowMs: number = typeof performance !== 'undefined' ? performance.now() : Date.now()): TapTempoResult {
    if (this.lastTapMs !== null && nowMs - this.lastTapMs > this.resetGapMs) {
      this.reset();
    }

    if (this.lastTapMs !== null) {
      const interval = nowMs - this.lastTapMs;
      if (interval > 0) {
        this.intervals.push(interval);
        if (this.intervals.length > this.maxIntervals) {
          this.intervals.shift();
        }
      }
    }

    this.lastTapMs = nowMs;
    this.tapCount += 1;

    if (this.intervals.length === 0) {
      return { bpm: 0, tapCount: this.tapCount };
    }

    const avgMs = this.intervals.reduce((acc, v) => acc + v, 0) / this.intervals.length;
    const rawBpm = avgMs > 0 ? 60000 / avgMs : 0;
    const clampedBpm = Math.max(24, Math.min(400, Number(rawBpm.toFixed(2))));

    return {
      bpm: clampedBpm,
      tapCount: this.tapCount,
    };
  }

  reset(): void {
    this.intervals = [];
    this.lastTapMs = null;
    this.tapCount = 0;
  }
}
