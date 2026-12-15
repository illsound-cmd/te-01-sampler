import type { AudioBufferSnapshot, StemEngineMode, StemType } from '../types/audio';

export const DEFAULT_STEM_SERVER_URL = 'http://127.0.0.1:8000';

const STEM_TYPES: readonly StemType[] = ['drums', 'bass', 'vocals', 'other'] as const;

export interface StemHealthStatus {
  online: boolean;
  engine: StemEngineMode;
}

export interface StemSeparationOutput {
  engine: StemEngineMode;
  stems: Record<
    StemType,
    {
      buffer: AudioBufferSnapshot;
      peaks: number[];
    }
  >;
}

function normalizeBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl ?? DEFAULT_STEM_SERVER_URL).trim();
  return raw.replace(/\/+$/, '');
}

function resolveRequestedServerUrl(baseUrl?: string): string | null {
  if (baseUrl && baseUrl.trim().length > 0) {
    return normalizeBaseUrl(baseUrl);
  }
  if (typeof window === 'undefined') {
    return normalizeBaseUrl(DEFAULT_STEM_SERVER_URL);
  }
  const params = new URLSearchParams(window.location.search);
  const queryServer = params.get('stemServer');
  if (queryServer && queryServer.trim().length > 0) {
    return normalizeBaseUrl(queryServer);
  }
  const forceLocal =
    params.get('localWorker') === '1' ||
    window.localStorage?.getItem('te01_local_stem_worker') === '1';
  const isDevServer =
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
    window.location.port === '5173';
  if (forceLocal || isDevServer) {
    return normalizeBaseUrl(DEFAULT_STEM_SERVER_URL);
  }
  return null;
}

/**
 * Checks whether the local FastAPI stem separation backend is reachable.
 * Only auto-probes localhost:8000 during `vite dev` (port 5173) or when explicitly
 * configured, preventing spurious ERR_CONNECTION_REFUSED console errors on static
 * GitHub Pages or preview builds.
 */
export async function checkStemServerHealth(
  baseUrl?: string
): Promise<StemHealthStatus> {
  const base = resolveRequestedServerUrl(baseUrl);
  if (!base) {
    return { online: false, engine: 'browser-dsp' };
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 800);

  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return { online: false, engine: 'browser-dsp' };
    }
    const data = (await res.json()) as { status?: string; engine?: string };
    if (data?.status !== 'ok') {
      return { online: false, engine: 'browser-dsp' };
    }
    const engine: StemEngineMode =
      data.engine === 'htdemucs' ? 'htdemucs' : 'spectral-server';
    return { online: true, engine };
  } catch {
    return { online: false, engine: 'browser-dsp' };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Downsample stereo/mono AudioBufferSnapshot into normalized [0..1] amplitude
 * buckets for crisp stem mini-waveform rendering.
 */
export function computeStemPeaks(
  buffer: AudioBufferSnapshot,
  bucketCount = 160
): number[] {
  const count = Math.max(16, bucketCount);
  const left = buffer.channels[0];
  const right = buffer.channels[1] ?? left;
  const total = buffer.length;

  if (!left || total === 0) {
    return new Array<number>(count).fill(0);
  }

  const rawPeaks = new Array<number>(count).fill(0);
  const samplesPerBucket = total / count;

  let maxPeak = 0;
  for (let b = 0; b < count; b++) {
    const start = Math.floor(b * samplesPerBucket);
    const end = Math.max(start + 1, Math.min(total, Math.floor((b + 1) * samplesPerBucket)));
    // Stride large buckets to stay fast while catching peaks
    const step = Math.max(1, Math.floor((end - start) / 64));
    let peak = 0;
    for (let i = start; i < end; i += step) {
      const al = Math.abs(left[i]);
      const ar = Math.abs(right[i]);
      const m = al > ar ? al : ar;
      if (m > peak) peak = m;
    }
    rawPeaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  const floorScale = maxPeak > 0.0001 ? Math.max(maxPeak, 0.18) : 1;
  return rawPeaks.map((p) => Math.min(1, p / floorScale));
}

/**
 * Self-contained 16-bit stereo RIFF/WAVE encoder for sending snapshots to the
 * local FastAPI separation service.
 */
export function encodeSnapshotToWav16(buffer: AudioBufferSnapshot): Uint8Array {
  const left = buffer.channels[0] ?? new Float32Array(buffer.length);
  const right = buffer.channels[1] ?? left;
  const numFrames = Math.min(buffer.length, left.length, right.length);
  const numChannels = 2;
  const bytesPerFrame = numChannels * 2;
  const dataBytes = numFrames * bytesPerFrame;

  const arrayBuffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(arrayBuffer);

  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i++) {
      view.setUint8(offset + i, tag.charCodeAt(i));
    }
  };

  writeTag(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeTag(8, 'WAVE');
  writeTag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * bytesPerFrame, true);
  view.setUint16(32, bytesPerFrame, true);
  view.setUint16(34, 16, true);
  writeTag(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, l < 0 ? Math.round(l * 32768) : Math.round(l * 32767), true);
    view.setInt16(offset + 2, r < 0 ? Math.round(r * 32768) : Math.round(r * 32767), true);
    offset += 4;
  }

  return new Uint8Array(arrayBuffer);
}

/**
 * Pure TypeScript PCM/Float RIFF/WAVE decoder into stereo AudioBufferSnapshot.
 * Works cleanly in both Browser and Node/Vitest without AudioContext.
 */
export function decodeWavToSnapshot(wavBuffer: ArrayBuffer): AudioBufferSnapshot {
  const view = new DataView(wavBuffer);
  if (wavBuffer.byteLength < 12) {
    throw new Error('Invalid WAV buffer: too small.');
  }

  const readTag = (off: number) =>
    String.fromCharCode(
      view.getUint8(off),
      view.getUint8(off + 1),
      view.getUint8(off + 2),
      view.getUint8(off + 3)
    );

  if (readTag(0) !== 'RIFF' || readTag(8) !== 'WAVE') {
    throw new Error('Invalid WAV header: missing RIFF/WAVE signature.');
  }

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 2;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataLength = 0;

  while (offset + 8 <= wavBuffer.byteLength) {
    const chunkId = readTag(offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16) {
      audioFormat = view.getUint16(chunkStart, true);
      numChannels = view.getUint16(chunkStart + 2, true);
      sampleRate = view.getUint32(chunkStart + 4, true);
      bitsPerSample = view.getUint16(chunkStart + 14, true);
      if (audioFormat === 0xfffe && chunkSize >= 40) {
        audioFormat = view.getUint16(chunkStart + 24, true);
      }
    } else if (chunkId === 'data') {
      dataOffset = chunkStart;
      dataLength = Math.min(chunkSize, wavBuffer.byteLength - chunkStart);
      break;
    }

    offset = chunkStart + chunkSize + (chunkSize & 1);
  }

  if (dataOffset < 0 || dataLength <= 0) {
    throw new Error('Invalid WAV file: missing audio data chunk.');
  }

  const bytesPerSample = Math.max(1, bitsPerSample >> 3);
  const frameStride = bytesPerSample * Math.max(1, numChannels);
  const numFrames = Math.floor(dataLength / frameStride);

  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);

  if (audioFormat === 1 && bitsPerSample === 16) {
    const inv = 1 / 32768;
    for (let i = 0; i < numFrames; i++) {
      const base = dataOffset + i * frameStride;
      const l = view.getInt16(base, true) * inv;
      const r = numChannels > 1 ? view.getInt16(base + 2, true) * inv : l;
      left[i] = l;
      right[i] = r;
    }
  } else if (audioFormat === 1 && bitsPerSample === 24) {
    const bytes = new Uint8Array(wavBuffer);
    const inv = 1 / 8388608;
    const read24 = (pos: number) => {
      let val = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
      if (val & 0x800000) val -= 0x1000000;
      return val * inv;
    };
    for (let i = 0; i < numFrames; i++) {
      const base = dataOffset + i * frameStride;
      const l = read24(base);
      const r = numChannels > 1 ? read24(base + 3) : l;
      left[i] = l;
      right[i] = r;
    }
  } else if (audioFormat === 1 && bitsPerSample === 32) {
    const inv = 1 / 2147483648;
    for (let i = 0; i < numFrames; i++) {
      const base = dataOffset + i * frameStride;
      const l = view.getInt32(base, true) * inv;
      const r = numChannels > 1 ? view.getInt32(base + 4, true) * inv : l;
      left[i] = l;
      right[i] = r;
    }
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    for (let i = 0; i < numFrames; i++) {
      const base = dataOffset + i * frameStride;
      const l = view.getFloat32(base, true);
      const r = numChannels > 1 ? view.getFloat32(base + 4, true) : l;
      left[i] = l;
      right[i] = r;
    }
  } else if (audioFormat === 1 && bitsPerSample === 8) {
    const bytes = new Uint8Array(wavBuffer);
    const inv = 1 / 128;
    for (let i = 0; i < numFrames; i++) {
      const base = dataOffset + i * frameStride;
      const l = (bytes[base] - 128) * inv;
      const r = numChannels > 1 ? (bytes[base + 1] - 128) * inv : l;
      left[i] = l;
      right[i] = r;
    }
  } else {
    throw new Error(
      `Unsupported WAV format=${audioFormat}, bitsPerSample=${bitsPerSample}`
    );
  }

  return {
    sampleRate,
    channels: [left, right],
    length: numFrames,
    duration: numFrames / sampleRate,
  };
}

interface JobStatusResponse {
  job_id: string;
  status: 'pending' | 'running' | 'completed' | 'error';
  progress: number;
  engine: StemEngineMode;
  error?: string | null;
}

async function pollJobUntilDone(
  base: string,
  jobId: string,
  engine: StemEngineMode,
  onProgress: (pct: number, engine: StemEngineMode) => void
): Promise<void> {
  while (true) {
    const res = await fetch(`${base}/api/jobs/${jobId}`);
    if (!res.ok) {
      throw new Error(`Stem job status request failed (${res.status})`);
    }
    const data = (await res.json()) as JobStatusResponse;
    onProgress(Math.min(95, Math.max(0, data.progress ?? 0)), engine);
    if (data.status === 'completed') {
      return;
    }
    if (data.status === 'error') {
      throw new Error(data.error || 'Stem separation failed on server.');
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
  }
}

async function waitForJobEvents(
  base: string,
  jobId: string,
  engine: StemEngineMode,
  onProgress: (pct: number, engine: StemEngineMode) => void
): Promise<void> {
  if (typeof EventSource === 'undefined') {
    await pollJobUntilDone(base, jobId, engine, onProgress);
    return;
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const es = new EventSource(`${base}/api/jobs/${jobId}/events`);

    const fallbackToPoll = () => {
      if (settled) return;
      es.close();
      pollJobUntilDone(base, jobId, engine, onProgress)
        .then(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
    };

    es.onmessage = (evt) => {
      if (settled) return;
      try {
        const msg = JSON.parse(evt.data) as JobStatusResponse;
        onProgress(Math.min(95, Math.max(0, msg.progress ?? 0)), engine);
        if (msg.status === 'completed') {
          settled = true;
          es.close();
          resolve();
        } else if (msg.status === 'error') {
          settled = true;
          es.close();
          reject(new Error(msg.error || 'Stem separation failed on server.'));
        }
      } catch {
        // Ignore malformed event line and wait for next update
      }
    };

    es.onerror = () => {
      fallbackToPoll();
    };
  });
}

// ---------------------------------------------------------------------------
// Browser-side Linkwitz-Riley 4th-order (LR24) + Mid/Side + Transient DSP
// ---------------------------------------------------------------------------

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeButterworthCoeffs(
  kind: 'lp' | 'hp',
  cutoffHz: number,
  sampleRate: number
): BiquadCoeffs {
  const safeFc = Math.max(20, Math.min(cutoffHz, sampleRate * 0.45));
  const w0 = (2 * Math.PI * safeFc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / Math.SQRT2;
  const a0 = 1 + alpha;

  const b0 =
    kind === 'lp' ? ((1 - cosW0) * 0.5) / a0 : ((1 + cosW0) * 0.5) / a0;
  const b1 = kind === 'lp' ? (1 - cosW0) / a0 : -(1 + cosW0) / a0;
  const b2 = b0;
  const a1 = (-2 * cosW0) / a0;
  const a2 = (1 - alpha) / a0;

  return { b0, b1, b2, a1, a2 };
}

class LR24Filter {
  private readonly c: BiquadCoeffs;
  private z1a = 0;
  private z2a = 0;
  private z1b = 0;
  private z2b = 0;

  constructor(kind: 'lp' | 'hp', cutoffHz: number, sampleRate: number) {
    this.c = makeButterworthCoeffs(kind, cutoffHz, sampleRate);
  }

  processSample(x: number): number {
    const { b0, b1, b2, a1, a2 } = this.c;
    const y1 = b0 * x + this.z1a;
    this.z1a = b1 * x - a1 * y1 + this.z2a;
    this.z2a = b2 * x - a2 * y1;

    const y2 = b0 * y1 + this.z1b;
    this.z1b = b1 * y1 - a1 * y2 + this.z2b;
    this.z2b = b2 * y1 - a2 * y2;
    return y2;
  }
}

async function separateStemsBrowserDsp(
  buffer: AudioBufferSnapshot,
  onProgress: (pct: number, engine: StemEngineMode) => void
): Promise<StemSeparationOutput> {
  const engine: StemEngineMode = 'browser-dsp';
  onProgress(2, engine);

  const sr = buffer.sampleRate;
  const n = buffer.length;
  const inL = buffer.channels[0] ?? new Float32Array(n);
  const inR = buffer.channels[1] ?? inL;

  const drumsL = new Float32Array(n);
  const drumsR = new Float32Array(n);
  const bassL = new Float32Array(n);
  const bassR = new Float32Array(n);
  const vocalsL = new Float32Array(n);
  const vocalsR = new Float32Array(n);
  const otherL = new Float32Array(n);
  const otherR = new Float32Array(n);

  // LR24 crossover filterbank
  const lp220Mid = new LR24Filter('lp', 220, sr);
  const hp220Mid = new LR24Filter('hp', 220, sr);
  const hp260Mid = new LR24Filter('hp', 260, sr);
  const lp4200Mid = new LR24Filter('lp', 4200, sr);
  const hp260Side = new LR24Filter('hp', 260, sr);
  const lp4200Side = new LR24Filter('lp', 4200, sr);
  const hp4200L = new LR24Filter('hp', 4200, sr);
  const hp4200R = new LR24Filter('hp', 4200, sr);
  const hp160Mid = new LR24Filter('hp', 160, sr);
  const lp3500Mid = new LR24Filter('lp', 3500, sr);
  const hp140Side = new LR24Filter('hp', 140, sr);

  const dt = 1 / sr;
  const attLowF = 1 - Math.exp(-dt / 0.002);
  const relLowF = 1 - Math.exp(-dt / 0.028);
  const attLowS = 1 - Math.exp(-dt / 0.045);
  const relLowS = 1 - Math.exp(-dt / 0.18);

  const attMidF = 1 - Math.exp(-dt / 0.001);
  const relMidF = 1 - Math.exp(-dt / 0.02);
  const attMidS = 1 - Math.exp(-dt / 0.032);
  const relMidS = 1 - Math.exp(-dt / 0.15);

  const attHiF = 1 - Math.exp(-dt / 0.0005);
  const relHiF = 1 - Math.exp(-dt / 0.016);
  const attHiS = 1 - Math.exp(-dt / 0.028);
  const relHiS = 1 - Math.exp(-dt / 0.13);

  const csCoeff = 1 - Math.exp(-dt / 0.015);

  let lowF = 0;
  let lowS = 0;
  let midF = 0;
  let midS = 0;
  let hiF = 0;
  let hiS = 0;
  let mVoxEnv = 0;
  let sVoxEnv = 0;

  const chunkSize = 16384;
  for (let start = 0; start < n; start += chunkSize) {
    const end = Math.min(n, start + chunkSize);
    for (let i = start; i < end; i++) {
      const l = inL[i];
      const r = inR[i];
      const m = 0.5 * (l + r);
      const s = 0.5 * (l - r);

      const mLow = lp220Mid.processSample(m);
      const mAbove220 = hp220Mid.processSample(m);
      const mHp260 = hp260Mid.processSample(m);
      const mVoxBand = lp4200Mid.processSample(mHp260);
      const sVoxBand = lp4200Side.processSample(hp260Side.processSample(s));
      const lHi = hp4200L.processSample(l);
      const rHi = hp4200R.processSample(r);
      const mPercBand = lp3500Mid.processSample(hp160Mid.processSample(m));
      const sHi = hp140Side.processSample(s);

      const aLow = Math.abs(mLow);
      lowF += (aLow > lowF ? attLowF : relLowF) * (aLow - lowF);
      lowS += (aLow > lowS ? attLowS : relLowS) * (aLow - lowS);
      const kickDiff = lowF - 1.16 * lowS;
      const kickGate =
        kickDiff > 0 ? Math.min(1, (kickDiff / (lowF + 1e-6)) * 2.6) : 0;

      const aMid = Math.abs(mPercBand);
      midF += (aMid > midF ? attMidF : relMidF) * (aMid - midF);
      midS += (aMid > midS ? attMidS : relMidS) * (aMid - midS);
      const snareDiff = midF - 1.15 * midS;
      const snareGate =
        snareDiff > 0 ? Math.min(1, (snareDiff / (midF + 1e-6)) * 2.8) : 0;

      const aHi = 0.5 * (Math.abs(lHi) + Math.abs(rHi));
      hiF += (aHi > hiF ? attHiF : relHiF) * (aHi - hiF);
      hiS += (aHi > hiS ? attHiS : relHiS) * (aHi - hiS);
      const hatDiff = hiF - 1.1 * hiS;
      const hatGate =
        hatDiff > 0 ? Math.min(1, (hatDiff / (hiF + 1e-6)) * 2.4) : 0;
      const hiWeight = 0.35 + 0.65 * hatGate;

      mVoxEnv += csCoeff * (Math.abs(mVoxBand) - mVoxEnv);
      sVoxEnv += csCoeff * (Math.abs(sVoxBand) - sVoxEnv);
      const centerMask = mVoxEnv / (mVoxEnv + 1.25 * sVoxEnv + 1e-6);

      const drumMono =
        mLow * (0.14 + 0.86 * kickGate) + mPercBand * snareGate * 0.95;
      drumsL[i] = Math.max(-1, Math.min(1, drumMono + lHi * hiWeight));
      drumsR[i] = Math.max(-1, Math.min(1, drumMono + rHi * hiWeight));

      const bassMono = Math.max(-1, Math.min(1, mLow * (1 - 0.68 * kickGate)));
      bassL[i] = bassMono;
      bassR[i] = bassMono;

      const voxMono = Math.max(
        -1,
        Math.min(1, mVoxBand * centerMask * (1 - 0.62 * snareGate))
      );
      vocalsL[i] = voxMono;
      vocalsR[i] = voxMono;

      const otherMidRes =
        mVoxBand * (1 - centerMask) * (1 - 0.45 * snareGate) +
        (mAbove220 - mHp260) * 0.65 +
        mPercBand * (1 - snareGate) * (1 - centerMask) * 0.28;
      otherL[i] = Math.max(
        -1,
        Math.min(1, otherMidRes + sHi + lHi * (1 - hiWeight) * 0.45)
      );
      otherR[i] = Math.max(
        -1,
        Math.min(1, otherMidRes - sHi + rHi * (1 - hiWeight) * 0.45)
      );
    }

    const pct = Math.min(92, 6 + Math.round(86 * (end / Math.max(1, n))));
    onProgress(pct, engine);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  const duration = n / sr;
  const makeSnapshot = (l: Float32Array, r: Float32Array): AudioBufferSnapshot => ({
    sampleRate: sr,
    channels: [l, r],
    length: n,
    duration,
  });

  const drumsSnap = makeSnapshot(drumsL, drumsR);
  const bassSnap = makeSnapshot(bassL, bassR);
  const vocalsSnap = makeSnapshot(vocalsL, vocalsR);
  const otherSnap = makeSnapshot(otherL, otherR);

  onProgress(100, engine);

  return {
    engine,
    stems: {
      drums: { buffer: drumsSnap, peaks: computeStemPeaks(drumsSnap) },
      bass: { buffer: bassSnap, peaks: computeStemPeaks(bassSnap) },
      vocals: { buffer: vocalsSnap, peaks: computeStemPeaks(vocalsSnap) },
      other: { buffer: otherSnap, peaks: computeStemPeaks(otherSnap) },
    },
  };
}

/**
 * Separates a stereo/mono AudioBufferSnapshot into 4 distinct stems (`drums`,
 * `bass`, `vocals`, `other`). Uses local HTDemucs/spectral FastAPI server when
 * reachable, automatically falling back to chunked browser DSP when offline.
 */
export async function separateStems(
  buffer: AudioBufferSnapshot,
  onProgress: (pct: number, engine: StemEngineMode) => void,
  baseUrl?: string
): Promise<StemSeparationOutput> {
  const health = await checkStemServerHealth(baseUrl);
  const base = resolveRequestedServerUrl(baseUrl);

  if (!health.online || !base) {
    return separateStemsBrowserDsp(buffer, onProgress);
  }

  try {
    onProgress(2, health.engine);
    const wavBytes = encodeSnapshotToWav16(buffer);
    const wavCopy = new Uint8Array(wavBytes.byteLength);
    wavCopy.set(wavBytes);
    const blob = new Blob([wavCopy.buffer], { type: 'audio/wav' });
    const formData = new FormData();
    formData.append('file', blob, 'mix.wav');

    const startRes = await fetch(`${base}/api/separate`, {
      method: 'POST',
      body: formData,
    });
    if (!startRes.ok) {
      throw new Error(`Server rejected separation request (${startRes.status})`);
    }
    const startJson = (await startRes.json()) as {
      job_id: string;
      engine?: StemEngineMode;
    };
    const jobId = startJson.job_id;
    const engine: StemEngineMode =
      startJson.engine === 'htdemucs'
        ? 'htdemucs'
        : startJson.engine === 'spectral-server'
          ? 'spectral-server'
          : health.engine;

    await waitForJobEvents(base, jobId, engine, onProgress);

    const fetched = await Promise.all(
      STEM_TYPES.map(async (stemType) => {
        const res = await fetch(`${base}/api/jobs/${jobId}/stems/${stemType}.wav`);
        if (!res.ok) {
          throw new Error(`Failed downloading stem "${stemType}" (${res.status})`);
        }
        const ab = await res.arrayBuffer();
        const stemBuffer = decodeWavToSnapshot(ab);
        return [
          stemType,
          {
            buffer: stemBuffer,
            peaks: computeStemPeaks(stemBuffer),
          },
        ] as const;
      })
    );

    const stems = Object.fromEntries(fetched) as Record<
      StemType,
      { buffer: AudioBufferSnapshot; peaks: number[] }
    >;

    onProgress(100, engine);
    return { engine, stems };
  } catch (err) {
    // If local server suddenly dropped mid-connection before processing, fall back cleanly
    if (err instanceof TypeError) {
      return separateStemsBrowserDsp(buffer, onProgress);
    }
    throw err;
  }
}
