import type {
  AudioBufferSnapshot,
  C4BandId,
  C4MeterTelemetry,
  MultibandC4Params,
  StemTrack,
  StemType,
} from '../../types/audio';
import { audioBufferFromSnapshot, snapshotFromAudioBuffer } from './BufferOps';

const BAND_IDS: C4BandId[] = ['low', 'lmid', 'hmid', 'high'];
const STEM_IDS: StemType[] = ['drums', 'bass', 'vocals', 'other'];

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

function createDefaultC4Params(): MultibandC4Params {
  return {
    bypass: false,
    crossovers: [80, 3268, 11396],
    q: 0.5,
    bands: {
      low: {
        id: 'low',
        label: 'LOW',
        solo: false,
        bypass: false,
        thresholdDb: -16,
        gainDb: 2.4,
        rangeDb: -6,
        attackMs: 4.5,
        releaseMs: 65,
      },
      lmid: {
        id: 'lmid',
        label: 'L-MID',
        solo: false,
        bypass: false,
        thresholdDb: -14,
        gainDb: 1.0,
        rangeDb: -4.5,
        attackMs: 10,
        releaseMs: 20,
      },
      hmid: {
        id: 'hmid',
        label: 'H-MID',
        solo: false,
        bypass: false,
        thresholdDb: -15.5,
        gainDb: 1.5,
        rangeDb: -5,
        attackMs: 8,
        releaseMs: 12,
      },
      high: {
        id: 'high',
        label: 'HIGH',
        solo: false,
        bypass: false,
        thresholdDb: -18,
        gainDb: 3.2,
        rangeDb: -3,
        attackMs: 2.5,
        releaseMs: 108,
      },
    },
    releaseMode: 'ARC',
    behavior: 'ELECTRO',
    knee: 'SOFT',
    outputDb: 0,
    masterOffsets: {
      thresholdDb: 0,
      gainDb: 0,
      rangeDb: 0,
      attackMs: 0,
      releaseMs: 0,
    },
  };
}

/**
 * Parses WAV `fmt ` subchunk or FLAC StreamInfo header to detect 16-bit vs 24-bit source depth.
 */
function detectBitDepthFromBytes(buffer: ArrayBuffer): 16 | 24 {
  if (buffer.byteLength < 16) return 16;
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const ascii = (offset: number, len: number): string => {
    let out = '';
    for (let i = 0; i < len && offset + i < bytes.length; i++) {
      out += String.fromCharCode(bytes[offset + i]);
    }
    return out;
  };

  // WAV (RIFF....WAVE)
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE') {
    let offset = 12;
    while (offset + 8 <= buffer.byteLength) {
      const chunkId = ascii(offset, 4);
      const chunkSize = view.getUint32(offset + 4, true);
      if (chunkId === 'fmt ' && offset + 8 + 16 <= buffer.byteLength) {
        const bitsPerSample = view.getUint16(offset + 8 + 14, true);
        return bitsPerSample >= 24 ? 24 : 16;
      }
      offset += 8 + chunkSize + (chunkSize & 1);
    }
    return 16;
  }

  // FLAC (fLaC) StreamInfo block bits-per-sample
  if (ascii(0, 4) === 'fLaC' && buffer.byteLength >= 22) {
    const bpsMinus1 = ((bytes[20] & 0x01) << 4) | ((bytes[21] & 0xf0) >> 4);
    const bps = bpsMinus1 + 1;
    return bps >= 24 ? 24 : 16;
  }

  return 16;
}

/**
 * Pure-JS PCM WAV fallback decoder for non-browser / headless environments without AudioContext.
 */
function tryDecodeWavPcmFallback(buffer: ArrayBuffer): { buffer: AudioBufferSnapshot; bitDepth: 16 | 24 } | null {
  if (buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const ascii = (offset: number, len: number): string => {
    let out = '';
    for (let i = 0; i < len && offset + i < bytes.length; i++) {
      out += String.fromCharCode(bytes[offset + i]);
    }
    return out;
  };

  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') {
    return null;
  }

  let audioFormat = 1;
  let numChannels = 2;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const chunkId = ascii(offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === 'fmt ' && offset + 24 <= buffer.byteLength) {
      audioFormat = view.getUint16(offset + 8, true);
      numChannels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bitsPerSample = view.getUint16(offset + 22, true);
    } else if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, buffer.byteLength - dataOffset);
      break;
    }
    offset += 8 + chunkSize + (chunkSize & 1);
  }

  if (dataOffset < 0 || numChannels < 1 || sampleRate <= 0) {
    return null;
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    return null;
  }

  const bytesPerSample = Math.floor(bitsPerSample / 8);
  if (bytesPerSample < 2 || bytesPerSample > 4) return null;
  const frameCount = Math.floor(dataSize / (numChannels * bytesPerSample));
  const channels = Array.from({ length: numChannels }, () => new Float32Array(frameCount));

  let readPos = dataOffset;
  for (let i = 0; i < frameCount; i++) {
    for (let c = 0; c < numChannels; c++) {
      if (audioFormat === 3 && bytesPerSample === 4) {
        channels[c][i] = view.getFloat32(readPos, true);
      } else if (bytesPerSample === 2) {
        channels[c][i] = view.getInt16(readPos, true) / 32768;
      } else if (bytesPerSample === 3) {
        const b0 = bytes[readPos];
        const b1 = bytes[readPos + 1];
        const b2 = bytes[readPos + 2];
        let val = b0 | (b1 << 8) | (b2 << 16);
        if (val & 0x800000) val |= ~0xffffff;
        channels[c][i] = val / 8388608;
      } else if (bytesPerSample === 4) {
        channels[c][i] = view.getInt32(readPos, true) / 2147483648;
      }
      readPos += bytesPerSample;
    }
  }

  return {
    buffer: {
      sampleRate,
      channels,
      length: frameCount,
      duration: frameCount / sampleRate,
    },
    bitDepth: bitsPerSample >= 24 ? 24 : 16,
  };
}

interface BandNodes {
  compressor: DynamicsCompressorNode;
  gain: GainNode;
  analyser: AnalyserNode;
  timeBuffer: Float32Array<ArrayBuffer>;
}

interface C4MonitorGraph {
  input: GainNode;
  dryGain: GainNode;
  wetGain: GainNode;
  c4Sum: GainNode;
  masterOutputGain: GainNode;
  outputAnalyser: AnalyserNode;
  outputSplitter: ChannelSplitterNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  // LR24 crossover + phase-compensating allpass filters
  apHighCross: BiquadFilterNode;
  apLowCross: BiquadFilterNode;
  lpMid1: BiquadFilterNode;
  lpMid2: BiquadFilterNode;
  hpMid1: BiquadFilterNode;
  hpMid2: BiquadFilterNode;
  lpLow1: BiquadFilterNode;
  lpLow2: BiquadFilterNode;
  hpLow1: BiquadFilterNode;
  hpLow2: BiquadFilterNode;
  lpHigh1: BiquadFilterNode;
  lpHigh2: BiquadFilterNode;
  hpHigh1: BiquadFilterNode;
  hpHigh2: BiquadFilterNode;
  bands: Record<C4BandId, BandNodes>;
  fftBuffer: Float32Array<ArrayBuffer>;
  peakTimeBufferL: Float32Array<ArrayBuffer>;
  peakTimeBufferR: Float32Array<ArrayBuffer>;
}

interface StemNodeChain {
  source: AudioBufferSourceNode;
  gain: GainNode;
  splitter: ChannelSplitterNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  bufL: Float32Array<ArrayBuffer>;
  bufR: Float32Array<ArrayBuffer>;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private snapshot: AudioBufferSnapshot | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;

  private isPlaying = false;
  private isLooping = false;
  private loopRegion: { startSec: number; endSec: number } | null = null;
  private pausePositionSec = 0;
  private playStartCtxTime = 0;
  private playStartOffsetSec = 0;
  private playbackSeq = 0;

  private c4Params: MultibandC4Params = createDefaultC4Params();
  private c4Graph: C4MonitorGraph | null = null;

  private stemChains: Partial<Record<StemType, StemNodeChain>> = {};
  private stemMasterGain: GainNode | null = null;
  private stemsPlaying = false;
  private stemsSeq = 0;
  private lastStemsConfig: Record<StemType, StemTrack> | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtxCtor =
        typeof window !== 'undefined'
          ? window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
          : undefined;

      if (!AudioCtxCtor) {
        throw new Error('Web Audio API (AudioContext) is not available in this environment.');
      }

      this.ctx = new AudioCtxCtor();
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    return this.ctx;
  }

  private ensureMonitorGraph(): C4MonitorGraph {
    const ctx = this.ensureContext();
    if (this.c4Graph) {
      return this.c4Graph;
    }

    const input = ctx.createGain();
    input.channelCount = 2;
    input.channelCountMode = 'explicit';
    input.channelInterpretation = 'speakers';

    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();
    const c4Sum = ctx.createGain();
    const masterOutputGain = ctx.createGain();

    const outputAnalyser = ctx.createAnalyser();
    outputAnalyser.fftSize = 1024;
    outputAnalyser.smoothingTimeConstant = 0.72;
    outputAnalyser.channelCount = 2;
    outputAnalyser.channelCountMode = 'explicit';

    const outputSplitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    analyserL.fftSize = 512;
    const analyserR = ctx.createAnalyser();
    analyserR.fftSize = 512;

    // Crossover & phase compensation nodes (LR24)
    const makeFilter = (type: BiquadFilterType, freq: number, q: number): BiquadFilterNode => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      return f;
    };

    const q = Math.SQRT1_2;
    const [f0, f1, f2] = this.c4Params.crossovers;

    const apHighCross = makeFilter('allpass', f2, q);
    const apLowCross = makeFilter('allpass', f0, q);

    const lpMid1 = makeFilter('lowpass', f1, q);
    const lpMid2 = makeFilter('lowpass', f1, q);
    const hpMid1 = makeFilter('highpass', f1, q);
    const hpMid2 = makeFilter('highpass', f1, q);

    const lpLow1 = makeFilter('lowpass', f0, q);
    const lpLow2 = makeFilter('lowpass', f0, q);
    const hpLow1 = makeFilter('highpass', f0, q);
    const hpLow2 = makeFilter('highpass', f0, q);

    const lpHigh1 = makeFilter('lowpass', f2, q);
    const lpHigh2 = makeFilter('lowpass', f2, q);
    const hpHigh1 = makeFilter('highpass', f2, q);
    const hpHigh2 = makeFilter('highpass', f2, q);

    const createBandNodes = (): BandNodes => {
      const compressor = ctx.createDynamicsCompressor();
      const gain = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      compressor.connect(gain);
      gain.connect(analyser);
      analyser.connect(c4Sum);
      return {
        compressor,
        gain,
        analyser,
        timeBuffer: new Float32Array(analyser.fftSize),
      };
    };

    const bands: Record<C4BandId, BandNodes> = {
      low: createBandNodes(),
      lmid: createBandNodes(),
      hmid: createBandNodes(),
      high: createBandNodes(),
    };

    // Wire input -> dry bypass path -> outputAnalyser
    input.connect(dryGain);
    dryGain.connect(outputAnalyser);

    // Wire input -> Low+LMid LR24 tree -> low & lmid bands
    input.connect(apHighCross);
    apHighCross.connect(lpMid1);
    lpMid1.connect(lpMid2);
    lpMid2.connect(lpLow1);
    lpLow1.connect(lpLow2);
    lpLow2.connect(bands.low.compressor);

    lpMid2.connect(hpLow1);
    hpLow1.connect(hpLow2);
    hpLow2.connect(bands.lmid.compressor);

    // Wire input -> HMid+High LR24 tree -> hmid & high bands
    input.connect(apLowCross);
    apLowCross.connect(hpMid1);
    hpMid1.connect(hpMid2);
    hpMid2.connect(lpHigh1);
    lpHigh1.connect(lpHigh2);
    lpHigh2.connect(bands.hmid.compressor);

    hpMid2.connect(hpHigh1);
    hpHigh1.connect(hpHigh2);
    hpHigh2.connect(bands.high.compressor);

    // Wire C4 sum -> masterOutputGain -> wetGain -> outputAnalyser
    c4Sum.connect(masterOutputGain);
    masterOutputGain.connect(wetGain);
    wetGain.connect(outputAnalyser);

    // Output destination + stereo split metering
    outputAnalyser.connect(ctx.destination);
    outputAnalyser.connect(outputSplitter);
    outputSplitter.connect(analyserL, 0);
    outputSplitter.connect(analyserR, 1);

    this.c4Graph = {
      input,
      dryGain,
      wetGain,
      c4Sum,
      masterOutputGain,
      outputAnalyser,
      outputSplitter,
      analyserL,
      analyserR,
      apHighCross,
      apLowCross,
      lpMid1,
      lpMid2,
      hpMid1,
      hpMid2,
      lpLow1,
      lpLow2,
      hpLow1,
      hpLow2,
      lpHigh1,
      lpHigh2,
      hpHigh1,
      hpHigh2,
      bands,
      fftBuffer: new Float32Array(outputAnalyser.frequencyBinCount),
      peakTimeBufferL: new Float32Array(analyserL.fftSize),
      peakTimeBufferR: new Float32Array(analyserR.fftSize),
    };

    this.applyC4ParamsToGraph();
    return this.c4Graph;
  }

  private applyC4ParamsToGraph(): void {
    if (!this.ctx || !this.c4Graph) return;
    const ctx = this.ctx;
    const g = this.c4Graph;
    const params = this.c4Params;
    const now = ctx.currentTime;
    const nyquist = ctx.sampleRate * 0.5;
    const maxCutoff = Math.max(1000, nyquist * 0.45);

    const f0 = clamp(params.crossovers[0], 20, maxCutoff - 200);
    const f1 = clamp(params.crossovers[1], f0 + 40, maxCutoff - 100);
    const f2 = clamp(params.crossovers[2], f1 + 40, maxCutoff);

    const crossoverQ = Math.SQRT1_2 * clamp(0.65 + 0.7 * params.q, 0.4, 2.0);
    const allpassQ = Math.SQRT1_2;

    const setFilter = (node: BiquadFilterNode, freq: number, qVal: number): void => {
      node.frequency.setTargetAtTime(freq, now, 0.012);
      node.Q.setTargetAtTime(qVal, now, 0.012);
    };

    setFilter(g.apHighCross, f2, allpassQ);
    setFilter(g.apLowCross, f0, allpassQ);
    setFilter(g.lpMid1, f1, crossoverQ);
    setFilter(g.lpMid2, f1, crossoverQ);
    setFilter(g.hpMid1, f1, crossoverQ);
    setFilter(g.hpMid2, f1, crossoverQ);
    setFilter(g.lpLow1, f0, crossoverQ);
    setFilter(g.lpLow2, f0, crossoverQ);
    setFilter(g.hpLow1, f0, crossoverQ);
    setFilter(g.hpLow2, f0, crossoverQ);
    setFilter(g.lpHigh1, f2, crossoverQ);
    setFilter(g.lpHigh2, f2, crossoverQ);
    setFilter(g.hpHigh1, f2, crossoverQ);
    setFilter(g.hpHigh2, f2, crossoverQ);

    // Master bypass crossfade
    g.dryGain.gain.setTargetAtTime(params.bypass ? 1 : 0, now, 0.015);
    g.wetGain.gain.setTargetAtTime(params.bypass ? 0 : 1, now, 0.015);
    g.masterOutputGain.gain.setTargetAtTime(dbToLinear(clamp(params.outputDb, -24, 24)), now, 0.015);

    const anySolo = BAND_IDS.some((id) => params.bands[id].solo);
    const offsets = params.masterOffsets;
    const kneeVal = params.knee === 'SOFT' ? 18 : 2;
    const optoScale = params.behavior === 'OPTO' ? 1.35 : 1.0;

    for (const id of BAND_IDS) {
      const band = params.bands[id];
      const nodes = g.bands[id];
      const mutedBySolo = anySolo && !band.solo;

      if (mutedBySolo) {
        nodes.gain.gain.setTargetAtTime(0, now, 0.012);
      } else if (band.bypass) {
        nodes.gain.gain.setTargetAtTime(1, now, 0.012);
      } else {
        const effGainDb = clamp(band.gainDb + offsets.gainDb, -24, 24);
        nodes.gain.gain.setTargetAtTime(dbToLinear(effGainDb), now, 0.012);
      }

      if (band.bypass || params.bypass) {
        nodes.compressor.threshold.setTargetAtTime(0, now, 0.012);
        nodes.compressor.ratio.setTargetAtTime(1, now, 0.012);
      } else {
        const effThreshold = clamp(band.thresholdDb + offsets.thresholdDb, -100, 0);
        const effRange = clamp(band.rangeDb + offsets.rangeDb, -24, 12);
        const ratio = effRange < 0 ? clamp(1 + Math.abs(effRange) / 3, 1, 20) : 1;
        const effAttack = clamp(((band.attackMs + offsets.attackMs) * optoScale) / 1000, 0.0005, 1.0);
        const releaseBase = band.releaseMs + offsets.releaseMs;
        const arcAdjusted = params.releaseMode === 'ARC' ? releaseBase * 0.9 : releaseBase;
        const effRelease = clamp((arcAdjusted * optoScale) / 1000, 0.005, 1.0);

        nodes.compressor.threshold.setTargetAtTime(effThreshold, now, 0.012);
        nodes.compressor.ratio.setTargetAtTime(ratio, now, 0.012);
        nodes.compressor.knee.setTargetAtTime(kneeVal, now, 0.012);
        nodes.compressor.attack.setTargetAtTime(effAttack, now, 0.012);
        nodes.compressor.release.setTargetAtTime(effRelease, now, 0.012);
      }
    }
  }

  /**
   * Decodes WAV, MP3, or FLAC bytes (File or ArrayBuffer) into an `AudioBufferSnapshot` and detected bit depth.
   */
  async decodeAudioFile(
    fileOrBytes: File | ArrayBuffer
  ): Promise<{ buffer: AudioBufferSnapshot; bitDepth: 16 | 24 }> {
    const rawBuffer =
      fileOrBytes instanceof ArrayBuffer ? fileOrBytes : await fileOrBytes.arrayBuffer();
    const bitDepth = detectBitDepthFromBytes(rawBuffer);

    const hasAudioCtx =
      typeof window !== 'undefined' &&
      Boolean(
        window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      );

    if (hasAudioCtx) {
      const ctx = this.ensureContext();
      const decoded = await ctx.decodeAudioData(rawBuffer.slice(0));
      return {
        buffer: snapshotFromAudioBuffer(decoded),
        bitDepth,
      };
    }

    const wavFallback = tryDecodeWavPcmFallback(rawBuffer);
    if (wavFallback) {
      return wavFallback;
    }

    throw new Error('AudioContext is unavailable to decode compressed audio format.');
  }

  /**
   * Loads an `AudioBufferSnapshot` into the main transport player.
   */
  loadBuffer(buf: AudioBufferSnapshot | null): void {
    const wasPlaying = this.isPlaying;
    this.stopSourceNode();
    this.isPlaying = false;
    this.snapshot = buf;
    this.audioBuffer = null;

    if (!buf) {
      this.pausePositionSec = 0;
      return;
    }

    this.pausePositionSec = clamp(this.pausePositionSec, 0, buf.duration);
    if (wasPlaying && this.ctx) {
      this.audioBuffer = audioBufferFromSnapshot(this.ctx, buf);
    }
  }

  private getEffectiveLoopBounds(): { start: number; end: number } {
    const duration = this.snapshot?.duration ?? 0;
    if (
      this.loopRegion &&
      this.loopRegion.endSec - this.loopRegion.startSec > 0.002
    ) {
      const start = clamp(this.loopRegion.startSec, 0, duration);
      const end = clamp(this.loopRegion.endSec, start + 0.002, duration);
      return { start, end };
    }
    return { start: 0, end: duration };
  }

  private stopSourceNode(): void {
    this.playbackSeq += 1;
    if (this.sourceNode) {
      this.sourceNode.onended = null;
      try {
        this.sourceNode.stop();
      } catch {
        // Ignore if already stopped
      }
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.sourceNode = null;
    }
  }

  /**
   * Starts or resumes main sample playback, optionally from `startSec` with `loopRegion`.
   */
  play(startSec?: number, loopRegion?: { startSec: number; endSec: number } | null): void {
    if (!this.snapshot || this.snapshot.length === 0 || this.snapshot.duration <= 0) {
      return;
    }

    if (this.stemsPlaying) {
      this.stopStems();
    }

    const ctx = this.ensureContext();
    const graph = this.ensureMonitorGraph();

    if (loopRegion !== undefined) {
      this.loopRegion = loopRegion;
    }

    this.stopSourceNode();

    if (!this.audioBuffer) {
      this.audioBuffer = audioBufferFromSnapshot(ctx, this.snapshot);
    }

    const duration = this.snapshot.duration;
    let offset = startSec !== undefined ? clamp(startSec, 0, duration) : this.pausePositionSec;

    const bounds = this.getEffectiveLoopBounds();
    if (this.isLooping) {
      if (offset >= bounds.end || offset < 0) {
        offset = bounds.start;
      }
    } else if (offset >= duration - 0.001) {
      offset = 0;
    }

    const src = ctx.createBufferSource();
    src.buffer = this.audioBuffer;
    src.loop = this.isLooping;
    if (this.isLooping) {
      src.loopStart = bounds.start;
      src.loopEnd = bounds.end;
    }
    src.connect(graph.input);

    const seq = ++this.playbackSeq;
    src.onended = () => {
      if (seq !== this.playbackSeq) return;
      if (!this.isLooping) {
        this.isPlaying = false;
        this.pausePositionSec = 0;
        this.sourceNode = null;
      }
    };

    this.sourceNode = src;
    this.playStartCtxTime = ctx.currentTime;
    this.playStartOffsetSec = offset;
    this.isPlaying = true;

    src.start(0, offset);
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.pausePositionSec = this.getPlayheadSec();
    this.stopSourceNode();
    this.isPlaying = false;
  }

  stop(): void {
    this.stopSourceNode();
    this.isPlaying = false;
    this.pausePositionSec = 0;
  }

  seek(sec: number): void {
    const duration = this.snapshot?.duration ?? 0;
    const clamped = clamp(sec, 0, duration);
    this.pausePositionSec = clamped;
    if (this.isPlaying) {
      this.play(clamped);
    }
  }

  getPlayheadSec(): number {
    if (!this.snapshot || this.snapshot.duration <= 0) {
      return 0;
    }
    if (!this.isPlaying || !this.ctx) {
      return clamp(this.pausePositionSec, 0, this.snapshot.duration);
    }

    const elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
    const rawPos = this.playStartOffsetSec + elapsed;

    if (!this.isLooping) {
      return clamp(rawPos, 0, this.snapshot.duration);
    }

    const { start, end } = this.getEffectiveLoopBounds();
    const loopLen = end - start;
    if (loopLen <= 0.0001) {
      return clamp(rawPos, 0, this.snapshot.duration);
    }

    if (rawPos < end) {
      return rawPos;
    }

    return start + ((rawPos - start) % loopLen);
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  setLoop(enabled: boolean, loopRegion?: { startSec: number; endSec: number } | null): void {
    const currentPos = this.getPlayheadSec();
    this.isLooping = enabled;
    if (loopRegion !== undefined) {
      this.loopRegion = loopRegion;
    }

    if (this.isPlaying && this.sourceNode && this.ctx) {
      const bounds = this.getEffectiveLoopBounds();
      if (enabled && currentPos >= bounds.end) {
        this.play(bounds.start);
        return;
      }
      this.playStartOffsetSec = currentPos;
      this.playStartCtxTime = this.ctx.currentTime;
      this.sourceNode.loop = enabled;
      if (enabled) {
        this.sourceNode.loopStart = bounds.start;
        this.sourceNode.loopEnd = bounds.end;
      }
    }
  }

  /**
   * Updates real-time C4 4-band monitor insert parameters.
   */
  setC4Params(params: MultibandC4Params): void {
    this.c4Params = {
      ...params,
      crossovers: [...params.crossovers] as [number, number, number],
      masterOffsets: { ...params.masterOffsets },
      bands: {
        low: { ...params.bands.low },
        lmid: { ...params.bands.lmid },
        hmid: { ...params.bands.hmid },
        high: { ...params.bands.high },
      },
    };
    this.applyC4ParamsToGraph();
  }

  /**
   * Reads live C4 monitor telemetry: FFT spectrum bins, L/R output peaks, and per-band GR/levels.
   */
  getTelemetry(): C4MeterTelemetry {
    if (!this.c4Graph || !this.ctx) {
      return {
        bandGrDb: { low: 0, lmid: 0, hmid: 0, high: 0 },
        bandLevelDb: { low: -60, lmid: -60, hmid: -60, high: -60 },
        outputPeakL: 0,
        outputPeakR: 0,
        fftBins: null,
      };
    }

    const g = this.c4Graph;
    const bandGrDb: Record<C4BandId, number> = { low: 0, lmid: 0, hmid: 0, high: 0 };
    const bandLevelDb: Record<C4BandId, number> = { low: -60, lmid: -60, hmid: -60, high: -60 };

    for (const id of BAND_IDS) {
      const nodes = g.bands[id];
      const bandParam = this.c4Params.bands[id];
      bandGrDb[id] =
        this.c4Params.bypass || bandParam.bypass || !this.isPlaying
          ? 0
          : Math.min(0, Number.isFinite(nodes.compressor.reduction) ? nodes.compressor.reduction : 0);

      if (!this.isPlaying) {
        bandLevelDb[id] = -60;
      } else {
        nodes.analyser.getFloatTimeDomainData(nodes.timeBuffer);
        let sumSq = 0;
        for (let i = 0; i < nodes.timeBuffer.length; i++) {
          const s = nodes.timeBuffer[i];
          sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, nodes.timeBuffer.length));
        bandLevelDb[id] = clamp(20 * Math.log10(Math.max(1e-3, rms)), -60, 6);
      }
    }

    let outputPeakL = 0;
    let outputPeakR = 0;
    let fftBins: Float32Array | null = null;

    if (this.isPlaying) {
      g.analyserL.getFloatTimeDomainData(g.peakTimeBufferL);
      g.analyserR.getFloatTimeDomainData(g.peakTimeBufferR);
      for (let i = 0; i < g.peakTimeBufferL.length; i++) {
        const aL = Math.abs(g.peakTimeBufferL[i]);
        const aR = Math.abs(g.peakTimeBufferR[i]);
        if (aL > outputPeakL) outputPeakL = aL;
        if (aR > outputPeakR) outputPeakR = aR;
      }
      outputPeakL = clamp(outputPeakL, 0, 1.2);
      outputPeakR = clamp(outputPeakR, 0, 1.2);

      g.outputAnalyser.getFloatFrequencyData(g.fftBuffer);
      fftBins = new Float32Array(g.fftBuffer);
    }

    return {
      bandGrDb,
      bandLevelDb,
      outputPeakL,
      outputPeakR,
      fftBins,
    };
  }

  /**
   * Starts synchronized 4-stem mixer playback with live Solo/Mute/Volume and stereo metering.
   */
  playStems(
    stems: Record<StemType, StemTrack>,
    startSec: number = 0,
    loop: boolean = true
  ): void {
    if (this.isPlaying) {
      this.stop();
    }
    this.stopStems();

    const ctx = this.ensureContext();
    if (!this.stemMasterGain) {
      this.stemMasterGain = ctx.createGain();
      this.stemMasterGain.channelCount = 2;
      this.stemMasterGain.channelCountMode = 'explicit';
      this.stemMasterGain.connect(ctx.destination);
    }

    this.lastStemsConfig = stems;
    const anySolo = STEM_IDS.some((id) => stems[id]?.solo);
    const seq = ++this.stemsSeq;
    const startAt = ctx.currentTime + 0.01;

    let longestId: StemType | null = null;
    let maxDur = 0;

    for (const id of STEM_IDS) {
      const track = stems[id];
      if (!track?.buffer || track.buffer.length === 0) continue;
      if (track.buffer.duration > maxDur) {
        maxDur = track.buffer.duration;
        longestId = id;
      }
    }

    if (!longestId) {
      this.stemsPlaying = false;
      return;
    }

    for (const id of STEM_IDS) {
      const track = stems[id];
      if (!track?.buffer || track.buffer.length === 0) continue;

      const source = ctx.createBufferSource();
      source.buffer = audioBufferFromSnapshot(ctx, track.buffer);
      source.loop = loop;
      if (loop) {
        source.loopStart = 0;
        source.loopEnd = track.buffer.duration;
      }

      const gain = ctx.createGain();
      gain.channelCount = 2;
      gain.channelCountMode = 'explicit';
      const active = !track.mute && (!anySolo || track.solo);
      gain.gain.value = active ? clamp(track.volume, 0, 2) : 0;

      const splitter = ctx.createChannelSplitter(2);
      const analyserL = ctx.createAnalyser();
      analyserL.fftSize = 512;
      const analyserR = ctx.createAnalyser();
      analyserR.fftSize = 512;

      source.connect(gain);
      gain.connect(this.stemMasterGain);
      gain.connect(splitter);
      splitter.connect(analyserL, 0);
      splitter.connect(analyserR, 1);

      if (id === longestId && !loop) {
        source.onended = () => {
          if (seq === this.stemsSeq) {
            this.stopStems();
          }
        };
      }

      const offset = clamp(startSec, 0, Math.max(0, track.buffer.duration - 0.001));
      source.start(startAt, offset);

      this.stemChains[id] = {
        source,
        gain,
        splitter,
        analyserL,
        analyserR,
        bufL: new Float32Array(analyserL.fftSize),
        bufR: new Float32Array(analyserR.fftSize),
      };
    }

    this.stemsPlaying = true;
  }

  stopStems(): void {
    this.stemsSeq += 1;
    this.stemsPlaying = false;
    for (const id of STEM_IDS) {
      const chain = this.stemChains[id];
      if (!chain) continue;
      chain.source.onended = null;
      try {
        chain.source.stop();
      } catch {
        // Ignore
      }
      try {
        chain.source.disconnect();
        chain.gain.disconnect();
        chain.splitter.disconnect();
      } catch {
        // Ignore
      }
      delete this.stemChains[id];
    }
  }

  updateStemMix(stems: Record<StemType, StemTrack>): void {
    this.lastStemsConfig = stems;
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const anySolo = STEM_IDS.some((id) => stems[id]?.solo);

    for (const id of STEM_IDS) {
      const chain = this.stemChains[id];
      const track = stems[id];
      if (!chain || !track) continue;

      const active = !track.mute && (!anySolo || track.solo);
      const targetGain = active ? clamp(track.volume, 0, 2) : 0;
      chain.gain.gain.setTargetAtTime(targetGain, now, 0.015);
    }
  }

  getStemLevels(): Record<StemType, { levelL: number; levelR: number }> {
    const empty: Record<StemType, { levelL: number; levelR: number }> = {
      drums: { levelL: 0, levelR: 0 },
      bass: { levelL: 0, levelR: 0 },
      vocals: { levelL: 0, levelR: 0 },
      other: { levelL: 0, levelR: 0 },
    };

    if (!this.stemsPlaying || !this.ctx) {
      return empty;
    }

    const anySolo = STEM_IDS.some((id) => this.lastStemsConfig?.[id]?.solo);

    for (const id of STEM_IDS) {
      const chain = this.stemChains[id];
      const track = this.lastStemsConfig?.[id];
      if (!chain) continue;

      if (track && (track.mute || (anySolo && !track.solo))) {
        empty[id] = { levelL: 0, levelR: 0 };
        continue;
      }

      chain.analyserL.getFloatTimeDomainData(chain.bufL);
      chain.analyserR.getFloatTimeDomainData(chain.bufR);

      let peakL = 0;
      let peakR = 0;
      for (let i = 0; i < chain.bufL.length; i++) {
        const aL = Math.abs(chain.bufL[i]);
        const aR = Math.abs(chain.bufR[i]);
        if (aL > peakL) peakL = aL;
        if (aR > peakR) peakR = aR;
      }

      empty[id] = {
        levelL: clamp(peakL, 0, 1),
        levelR: clamp(peakR, 0, 1),
      };
    }

    return empty;
  }
}

export const audioEngine = new AudioEngine();
