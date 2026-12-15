import type { AudioBufferSnapshot, Marker } from '../../types/audio';

export interface BeatDetectOptions {
  sensitivity?: number; // 0 .. 100
  minSliceMs?: number; // cooldown between consecutive slices
}

function nextPowerOf2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * In-place Radix-2 Cooley-Tukey FFT. `re` and `im` lengths must be a power of 2.
 */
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

function downmixMono(buf: AudioBufferSnapshot): Float32Array {
  const len = buf.length;
  const numCh = buf.channels.length;
  const mono = new Float32Array(len);
  if (numCh === 0 || len === 0) return mono;

  if (numCh === 1) {
    mono.set(buf.channels[0]);
    return mono;
  }

  const inv = 1 / numCh;
  for (let i = 0; i < len; i++) {
    let sum = 0;
    for (let c = 0; c < numCh; c++) {
      sum += buf.channels[c][i];
    }
    mono[i] = sum * inv;
  }
  return mono;
}

/**
 * High-frequency-weighted spectral-flux + energy-flux transient onset detector.
 * Works purely on AudioBufferSnapshot (Node/Vitest safe, no DOM/AudioContext).
 */
export function detectBeats(
  buf: AudioBufferSnapshot,
  options?: BeatDetectOptions
): Marker[] {
  const sensitivity = Math.max(0, Math.min(100, options?.sensitivity ?? 62));
  const minSliceMs = Math.max(10, Math.min(5000, options?.minSliceMs ?? 140));

  if (buf.length === 0 || buf.sampleRate <= 0 || buf.channels.length === 0 || buf.duration < 0.025) {
    return [];
  }

  const mono = downmixMono(buf);
  let maxSample = 0;
  for (let i = 0; i < mono.length; i++) {
    const a = Math.abs(mono[i]);
    if (a > maxSample) maxSample = a;
  }
  if (maxSample < 1e-6) {
    return [];
  }

  // ~20ms window rounded to power of 2, 10ms hop
  const sampleRate = buf.sampleRate;
  const winSize = Math.max(256, Math.min(4096, nextPowerOf2(Math.round(0.02 * sampleRate))));
  const hopSize = Math.max(64, Math.round(0.01 * sampleRate));

  if (mono.length < winSize) {
    return [];
  }

  const numFrames = Math.floor((mono.length - winSize) / hopSize) + 1;
  if (numFrames < 3) {
    return [];
  }

  const hann = new Float64Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
  }

  const halfBins = winSize >> 1;
  const re = new Float64Array(winSize);
  const im = new Float64Array(winSize);
  const prevLogMag = new Float64Array(halfBins + 1);
  const odf = new Float64Array(numFrames);
  const frameEnergy = new Float64Array(numFrames);

  let prevLogEnergy = 0;

  for (let m = 0; m < numFrames; m++) {
    const offset = m * hopSize;
    let energy = 0;
    for (let i = 0; i < winSize; i++) {
      const s = mono[offset + i] / maxSample;
      energy += s * s;
      re[i] = s * hann[i];
      im[i] = 0;
    }

    frameEnergy[m] = energy / winSize;
    const logEnergy = Math.log1p(1000 * frameEnergy[m]);

    fftInPlace(re, im);

    let spectralFlux = 0;
    for (let k = 1; k <= halfBins; k++) {
      const mag = Math.hypot(re[k], im[k]);
      const logMag = Math.log1p(50 * mag);
      if (m > 0) {
        const diff = logMag - prevLogMag[k];
        if (diff > 0) {
          // Emphasize mid/high transient content (snap, click, hi-hat attack)
          const hfWeight = 0.6 + 1.4 * (k / halfBins);
          spectralFlux += hfWeight * diff;
        }
      }
      prevLogMag[k] = logMag;
    }

    const energyFlux = m > 0 ? Math.max(0, logEnergy - prevLogEnergy) : 0;
    prevLogEnergy = logEnergy;

    if (m > 0) {
      odf[m] = spectralFlux / halfBins + energyFlux * 0.45;
    }
  }

  let globalSum = 0;
  let globalMax = 0;
  for (let m = 1; m < numFrames; m++) {
    globalSum += odf[m];
    if (odf[m] > globalMax) globalMax = odf[m];
  }
  const globalMean = globalSum / Math.max(1, numFrames - 1);
  const absMinFlux = 0.045;
  if (globalMax < absMinFlux || globalMax <= globalMean * 1.25) {
    // Flat/steady tone without significant transients
    return [];
  }

  // Sensitivity (0..100) inversely scales adaptive threshold multiplier & floor
  const s = sensitivity / 100;
  const stdMult = 2.65 - 2.4 * s; // 2.65 (insensitive) .. 0.25 (very sensitive)
  const floorRatio = 0.32 * (1 - s) + 0.015; // 0.335 .. 0.015 of globalMax
  const localHalfWin = 14; // +/-140ms local adaptive window

  const cooldownSec = minSliceMs / 1000;
  const candidateTimes: number[] = [];
  let lastAcceptedSec = -Infinity;

  for (let m = 1; m < numFrames - 1; m++) {
    const val = odf[m];
    if (val < absMinFlux || val <= odf[m - 1] || val < odf[m + 1]) {
      continue;
    }

    const winStart = Math.max(1, m - localHalfWin);
    const winEnd = Math.min(numFrames - 1, m + localHalfWin);
    const count = winEnd - winStart + 1;

    let localSum = 0;
    for (let j = winStart; j <= winEnd; j++) {
      localSum += odf[j];
    }
    const localMean = localSum / count;

    let varSum = 0;
    for (let j = winStart; j <= winEnd; j++) {
      const d = odf[j] - localMean;
      varSum += d * d;
    }
    const localStd = Math.sqrt(varSum / count);

    const threshold = Math.max(absMinFlux, localMean + stdMult * localStd + floorRatio * globalMax);
    if (val < threshold) {
      continue;
    }

    // Refine timestamp inside the frame around peak energy rise
    const frameStart = m * hopSize;
    const frameCenter = frameStart + (winSize >> 1);
    const searchStart = Math.max(0, frameCenter - hopSize);
    const searchEnd = Math.min(mono.length - 1, frameCenter + hopSize);

    let peakAmp = 0;
    let peakIdx = frameCenter;
    for (let idx = searchStart; idx <= searchEnd; idx++) {
      const a = Math.abs(mono[idx]);
      if (a > peakAmp) {
        peakAmp = a;
        peakIdx = idx;
      }
    }

    // Step backward slightly to catch the transient attack edge if sharp
    const edgeThreshold = peakAmp * 0.35;
    let onsetIdx = peakIdx;
    for (let idx = searchStart; idx <= peakIdx; idx++) {
      if (Math.abs(mono[idx]) >= edgeThreshold) {
        onsetIdx = idx;
        break;
      }
    }

    const timeSec = Number(Math.max(0.001, Math.min(buf.duration - 0.001, onsetIdx / sampleRate)).toFixed(4));
    if (timeSec - lastAcceptedSec >= cooldownSec) {
      candidateTimes.push(timeSec);
      lastAcceptedSec = timeSec;
    }
  }

  return candidateTimes.map((timeSec, idx) => ({
    id: `auto-slice-${idx + 1}`,
    timeSec,
    label: `SLICE ${String(idx + 1).padStart(2, '0')}`,
  }));
}
