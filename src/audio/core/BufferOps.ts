import type { AudioBufferSnapshot, FadeCurve, Marker } from '../../types/audio';

export interface WaveformPeaks {
  minL: Float32Array;
  maxL: Float32Array;
  minR: Float32Array;
  maxR: Float32Array;
}

function clampSampleIndex(timeSec: number, sampleRate: number, maxLength: number): number {
  if (!Number.isFinite(timeSec) || sampleRate <= 0 || maxLength <= 0) return 0;
  return Math.max(0, Math.min(maxLength, Math.round(timeSec * sampleRate)));
}

function normalizeRange(
  buf: AudioBufferSnapshot,
  startSec: number,
  endSec: number
): { startIdx: number; endIdx: number } {
  const s = Math.min(startSec, endSec);
  const e = Math.max(startSec, endSec);
  const startIdx = clampSampleIndex(s, buf.sampleRate, buf.length);
  const endIdx = clampSampleIndex(e, buf.sampleRate, buf.length);
  return {
    startIdx,
    endIdx: Math.max(startIdx, endIdx),
  };
}

function createSnapshot(sampleRate: number, channels: Float32Array[]): AudioBufferSnapshot {
  const safeRate = sampleRate > 0 ? sampleRate : 44100;
  const length = channels[0]?.length ?? 0;
  return {
    sampleRate: safeRate,
    channels,
    length,
    duration: length / safeRate,
  };
}

/**
 * Returns a deep immutable copy of an AudioBufferSnapshot.
 */
export function cloneSnapshot(buf: AudioBufferSnapshot): AudioBufferSnapshot {
  const channels = buf.channels.map((ch) => new Float32Array(ch));
  return createSnapshot(buf.sampleRate, channels);
}

/**
 * Inserts a sorted `SLICE XX` marker at `timeSec` if no marker already exists within 5 ms.
 * Does not mutate the input `markers` array.
 */
export function splitAt(
  buf: AudioBufferSnapshot,
  markers: Marker[],
  timeSec: number
): { markers: Marker[] } {
  const clampedTime = Math.max(0, Math.min(buf.duration, Number.isFinite(timeSec) ? timeSec : 0));
  const cloned = markers.map((m) => ({ ...m }));

  const hasNearby = cloned.some((m) => Math.abs(m.timeSec - clampedTime) <= 0.005);
  if (hasNearby) {
    cloned.sort((a, b) => a.timeSec - b.timeSec);
    return { markers: cloned };
  }

  const nextIdx = cloned.length + 1;
  cloned.push({
    id: `slice-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${nextIdx}`,
    timeSec: clampedTime,
    label: `SLICE ${String(nextIdx).padStart(2, '0')}`,
  });

  cloned.sort((a, b) => a.timeSec - b.timeSec);
  let sliceNum = 0;
  const renumbered = cloned.map((m) => {
    if (m.label.startsWith('SLICE ')) {
      sliceNum += 1;
      return {
        ...m,
        label: `SLICE ${String(sliceNum).padStart(2, '0')}`,
      };
    }
    return m;
  });

  return { markers: renumbered };
}

/**
 * Extracts an immutable sub-snapshot for `[startSec, endSec]`.
 */
export function sliceBuffer(
  buf: AudioBufferSnapshot,
  startSec: number,
  endSec: number
): AudioBufferSnapshot {
  const { startIdx, endIdx } = normalizeRange(buf, startSec, endSec);
  const channels = buf.channels.map((ch) => ch.slice(startIdx, endIdx));
  return createSnapshot(buf.sampleRate, channels);
}

/**
 * Cuts `[startSec, endSec]` from `buf` (rippling remaining audio left) and returns `{ buffer, clipboard }`.
 */
export function cut(
  buf: AudioBufferSnapshot,
  startSec: number,
  endSec: number
): { buffer: AudioBufferSnapshot; clipboard: AudioBufferSnapshot } {
  const { startIdx, endIdx } = normalizeRange(buf, startSec, endSec);
  const cutLen = endIdx - startIdx;

  const clipboardChannels = buf.channels.map((ch) => ch.slice(startIdx, endIdx));
  const clipboard = createSnapshot(buf.sampleRate, clipboardChannels);

  if (cutLen === 0) {
    return {
      buffer: cloneSnapshot(buf),
      clipboard,
    };
  }

  const nextLen = Math.max(0, buf.length - cutLen);
  const nextChannels = buf.channels.map((ch) => {
    const out = new Float32Array(nextLen);
    if (startIdx > 0) {
      out.set(ch.subarray(0, startIdx), 0);
    }
    if (endIdx < ch.length) {
      out.set(ch.subarray(endIdx), startIdx);
    }
    return out;
  });

  return {
    buffer: createSnapshot(buf.sampleRate, nextChannels),
    clipboard,
  };
}

/**
 * Deletes `[startSec, endSec]`. When `ripple` is true, removes the selection and shifts trailing audio left.
 * When `ripple` is false, replaces `[startSec, endSec]` with digital zeros.
 */
export function deleteRegion(
  buf: AudioBufferSnapshot,
  startSec: number,
  endSec: number,
  ripple: boolean = true
): AudioBufferSnapshot {
  const { startIdx, endIdx } = normalizeRange(buf, startSec, endSec);
  const regionLen = endIdx - startIdx;

  if (regionLen === 0) {
    return cloneSnapshot(buf);
  }

  if (ripple) {
    const nextLen = Math.max(0, buf.length - regionLen);
    const nextChannels = buf.channels.map((ch) => {
      const out = new Float32Array(nextLen);
      if (startIdx > 0) {
        out.set(ch.subarray(0, startIdx), 0);
      }
      if (endIdx < ch.length) {
        out.set(ch.subarray(endIdx), startIdx);
      }
      return out;
    });
    return createSnapshot(buf.sampleRate, nextChannels);
  }

  const nextChannels = buf.channels.map((ch) => {
    const out = new Float32Array(ch);
    out.fill(0, startIdx, endIdx);
    return out;
  });
  return createSnapshot(buf.sampleRate, nextChannels);
}

function evaluateFadeGain(u: number, curve: FadeCurve): number {
  const clamped = Math.max(0, Math.min(1, u));
  if (clamped === 0) return 0;
  if (clamped === 1) return 1;

  switch (curve) {
    case 'exp': {
      const k = 4.0;
      return (Math.exp(k * clamped) - 1) / (Math.exp(k) - 1);
    }
    case 's-curve':
      return 0.5 * (1 - Math.cos(Math.PI * clamped));
    case 'linear':
    default:
      return clamped;
  }
}

/**
 * Applies a fade-in or fade-out across `[startSec, endSec]` with exact 0 at the boundary edge.
 */
export function applyFade(
  buf: AudioBufferSnapshot,
  startSec: number,
  endSec: number,
  type: 'in' | 'out',
  curve: FadeCurve = 'linear'
): AudioBufferSnapshot {
  const { startIdx, endIdx } = normalizeRange(buf, startSec, endSec);
  const span = endIdx - startIdx;
  const out = cloneSnapshot(buf);

  if (span <= 0) {
    return out;
  }

  for (let c = 0; c < out.channels.length; c++) {
    const ch = out.channels[c];
    if (span === 1) {
      ch[startIdx] = 0;
      continue;
    }

    const denom = span - 1;
    for (let k = 0; k < span; k++) {
      const u = type === 'in' ? k / denom : 1 - k / denom;
      ch[startIdx + k] *= evaluateFadeGain(u, curve);
    }
  }

  return out;
}

/**
 * Inserts digital zero frames of length `durationSec` at `atTimeSec`.
 */
export function insertSilence(
  buf: AudioBufferSnapshot,
  atTimeSec: number,
  durationSec: number
): AudioBufferSnapshot {
  const insertIdx = clampSampleIndex(atTimeSec, buf.sampleRate, buf.length);
  const silenceFrames =
    Number.isFinite(durationSec) && durationSec > 0 && buf.sampleRate > 0
      ? Math.round(durationSec * buf.sampleRate)
      : 0;

  if (silenceFrames === 0) {
    return cloneSnapshot(buf);
  }

  const nextLen = buf.length + silenceFrames;
  const nextChannels = buf.channels.map((ch) => {
    const out = new Float32Array(nextLen);
    if (insertIdx > 0) {
      out.set(ch.subarray(0, insertIdx), 0);
    }
    if (insertIdx < ch.length) {
      out.set(ch.subarray(insertIdx), insertIdx + silenceFrames);
    }
    return out;
  });

  return createSnapshot(buf.sampleRate, nextChannels);
}

/**
 * Downsamples stereo (or mono mirrored) channels into min/max peak buckets for high-FPS canvas rendering.
 */
export function computeWaveformPeaks(buf: AudioBufferSnapshot, bucketCount: number): WaveformPeaks {
  const buckets = Math.max(0, Math.floor(bucketCount));
  const minL = new Float32Array(buckets);
  const maxL = new Float32Array(buckets);
  const minR = new Float32Array(buckets);
  const maxR = new Float32Array(buckets);

  if (buckets === 0 || buf.length === 0 || buf.channels.length === 0) {
    return { minL, maxL, minR, maxR };
  }

  const left = buf.channels[0];
  const right = buf.channels[1] ?? left;
  const len = buf.length;

  for (let b = 0; b < buckets; b++) {
    const start = Math.min(len - 1, Math.floor((b * len) / buckets));
    const end = Math.min(len, Math.max(start + 1, Math.floor(((b + 1) * len) / buckets)));

    let loL = Infinity;
    let hiL = -Infinity;
    let loR = Infinity;
    let hiR = -Infinity;

    for (let i = start; i < end; i++) {
      const sL = left[i];
      const sR = right[i];
      if (sL < loL) loL = sL;
      if (sL > hiL) hiL = sL;
      if (sR < loR) loR = sR;
      if (sR > hiR) hiR = sR;
    }

    minL[b] = Number.isFinite(loL) ? loL : 0;
    maxL[b] = Number.isFinite(hiL) ? hiL : 0;
    minR[b] = Number.isFinite(loR) ? loR : 0;
    maxR[b] = Number.isFinite(hiR) ? hiR : 0;
  }

  return { minL, maxL, minR, maxR };
}

/**
 * Computes normalized [0..1] peak magnitudes across all channels for compact stem waveform previews.
 */
export function computeMonoPeaks(buf: AudioBufferSnapshot, count: number): number[] {
  const buckets = Math.max(0, Math.floor(count));
  if (buckets === 0) return [];

  const peaks = new Array<number>(buckets).fill(0);
  if (buf.length === 0 || buf.channels.length === 0) {
    return peaks;
  }

  const len = buf.length;
  const numCh = buf.channels.length;

  for (let b = 0; b < buckets; b++) {
    const start = Math.min(len - 1, Math.floor((b * len) / buckets));
    const end = Math.min(len, Math.max(start + 1, Math.floor(((b + 1) * len) / buckets)));

    let maxAbs = 0;
    for (let i = start; i < end; i++) {
      for (let c = 0; c < numCh; c++) {
        const a = Math.abs(buf.channels[c][i]);
        if (a > maxAbs) maxAbs = a;
      }
    }
    peaks[b] = Math.max(0, Math.min(1, maxAbs));
  }

  return peaks;
}

/**
 * Browser helper: converts a Web Audio `AudioBuffer` into an immutable `AudioBufferSnapshot`.
 */
export function snapshotFromAudioBuffer(audioBuffer: AudioBuffer): AudioBufferSnapshot {
  const numChannels = Math.max(1, audioBuffer.numberOfChannels);
  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(new Float32Array(audioBuffer.getChannelData(c)));
  }
  return createSnapshot(audioBuffer.sampleRate, channels);
}

/**
 * Browser helper: creates a Web Audio `AudioBuffer` from an `AudioBufferSnapshot`.
 */
export function audioBufferFromSnapshot(
  ctx: BaseAudioContext,
  snapshot: AudioBufferSnapshot
): AudioBuffer {
  const numChannels = Math.max(1, snapshot.channels.length);
  const frameCount = Math.max(1, snapshot.length);
  const audioBuffer = ctx.createBuffer(numChannels, frameCount, snapshot.sampleRate || 44100);

  for (let c = 0; c < numChannels; c++) {
    const src = snapshot.channels[c];
    if (src && src.length > 0) {
      audioBuffer.getChannelData(c).set(src.subarray(0, frameCount));
    }
  }

  return audioBuffer;
}
