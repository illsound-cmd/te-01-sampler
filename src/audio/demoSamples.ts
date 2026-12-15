import type { AudioBufferSnapshot, Marker, SelectionRegion } from '../types/audio';

export interface DemoSampleDefinition {
  id: string;
  fileName: string;
  label: string;
  bpm: number;
  durationSec: number;
  bitDepth: 16 | 24;
  sampleRate: number;
}

export const DEMO_SAMPLES: DemoSampleDefinition[] = [
  {
    id: 'lomka-100',
    fileName: 'LOMKA_BREAK_100BPM.WAV',
    label: 'LOMKA BREAK 100BPM',
    bpm: 100.0,
    durationSec: 12.45,
    bitDepth: 24,
    sampleRate: 44100,
  },
  {
    id: 'boombap-90',
    fileName: 'BOOMBAP_LOOP_90BPM.WAV',
    label: 'BOOMBAP 90BPM',
    bpm: 90.0,
    durationSec: 10.667,
    bitDepth: 24,
    sampleRate: 44100,
  },
  {
    id: 'acid-125',
    fileName: 'ACID_SYNTH_125BPM.WAV',
    label: 'ACID SYNTH 125BPM',
    bpm: 125.0,
    durationSec: 7.68,
    bitDepth: 24,
    sampleRate: 44100,
  },
];

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function softClip(x: number): number {
  return Math.tanh(x);
}

/**
 * Generates realistic multi-layered stereo music loops (kick, snare, hihats, sub bass,
 * electric chords, and harmonic lead) so beat detection, BPM detection, C4 multiband
 * compression, saturator, pitch shifting, and stem separation all have rich musical content.
 */
export function generateDemoSample(sampleId: string): {
  meta: DemoSampleDefinition;
  buffer: AudioBufferSnapshot;
  markers: Marker[];
  selection: SelectionRegion;
} {
  const meta = DEMO_SAMPLES.find((s) => s.id === sampleId) ?? DEMO_SAMPLES[0];
  const sampleRate = meta.sampleRate;
  const length = Math.round(meta.durationSec * sampleRate);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const rng = createPrng(sampleId === 'boombap-90' ? 9090 : sampleId === 'acid-125' ? 125125 : 100100);

  const beatDur = 60 / meta.bpm;
  const sixteenthDur = beatDur / 4;

  // Musical bass root progression (Hz)
  const bassNotes =
    sampleId === 'acid-125'
      ? [55.0, 55.0, 65.41, 73.42] // A1, A1, C2, D2
      : sampleId === 'boombap-90'
        ? [49.0, 58.27, 65.41, 43.65] // G1, Bb1, C2, F1
        : [55.0, 65.41, 48.99, 61.74]; // A1, C2, G1, B1

  // Precompute noise buffer for snares & hi-hats
  const noise = new Float32Array(sampleRate);
  for (let i = 0; i < noise.length; i++) {
    noise[i] = rng() * 2 - 1;
  }

  let lpHihat = 0;
  let hpNoisePrev = 0;
  let hpNoiseOut = 0;

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const totalBeats = t / beatDur;
    const barIdx = Math.floor(totalBeats / 4);
    const beatInBar = totalBeats % 4;
    const step16 = Math.floor(t / sixteenthDur) % 16;
    const tIn16 = t % sixteenthDur;
    const tInBeat = t % beatDur;

    // Subtle swing on odd 16ths for breakbeat groove
    const isKick =
      sampleId === 'acid-125'
        ? step16 % 4 === 0
        : step16 === 0 || step16 === 6 || step16 === 10 || (barIdx % 2 === 1 && step16 === 14);
    const isSnare =
      sampleId === 'acid-125'
        ? step16 === 4 || step16 === 12
        : step16 === 4 || step16 === 12 || (barIdx % 2 === 1 && step16 === 15);
    const isClosedHat = step16 % 2 === 0 || (sampleId === 'lomka-100' && step16 === 11);
    const isOpenHat = step16 === 2 || step16 === 10;

    let drumL = 0;
    let drumR = 0;

    // 1. Kick drum (pitch-swept sine + punch transient)
    const kickTime = isKick ? tIn16 : step16 === 1 || step16 === 7 || step16 === 11 ? tIn16 + sixteenthDur : 99;
    if (kickTime < 0.24) {
      const freq = 46 + 135 * Math.exp(-kickTime * 36);
      const env = Math.exp(-kickTime * 11) * (1 - Math.exp(-kickTime * 800));
      const click = Math.exp(-kickTime * 140) * 0.28;
      const k = Math.sin(2 * Math.PI * freq * kickTime) * env * 0.72 + click;
      drumL += k;
      drumR += k;
    }

    // 2. Snare drum (body 185Hz + crisp stereo noise burst)
    const snareTime = isSnare ? tIn16 : step16 === 5 || step16 === 13 ? tIn16 + sixteenthDur : 99;
    if (snareTime < 0.19) {
      const nRaw = noise[i % noise.length];
      hpNoiseOut = nRaw - hpNoisePrev + 0.85 * hpNoiseOut;
      hpNoisePrev = nRaw;
      const body = Math.sin(2 * Math.PI * (185 + 60 * Math.exp(-snareTime * 40)) * snareTime) * Math.exp(-snareTime * 22);
      const snap = hpNoiseOut * Math.exp(-snareTime * 18);
      drumL += body * 0.34 + snap * 0.26;
      drumR += body * 0.34 + noise[(i + 7919) % noise.length] * Math.exp(-snareTime * 18) * 0.25;
    }

    // 3. Hi-hats (crispy high-passed noise with stereo width)
    if (isClosedHat || isOpenHat) {
      const hatDecay = isOpenHat ? 22 : 58;
      if (tIn16 < 0.12) {
        const nVal = noise[(i * 3) % noise.length];
        lpHihat = lpHihat * 0.45 + nVal * 0.55;
        const hpHat = nVal - lpHihat;
        const hEnv = Math.exp(-tIn16 * hatDecay) * 0.19;
        drumL += hpHat * hEnv * 0.85;
        drumR += hpHat * hEnv * 1.15;
      }
    }

    // 4. Center Sub/Bassline (warm fundamental + 2nd harmonic)
    const rootHz = bassNotes[barIdx % bassNotes.length];
    const bassFreq = sampleId === 'acid-125' && step16 % 4 === 2 ? rootHz * 2 : rootHz;
    const bassEnv = Math.exp(-tInBeat * 3.2) * (1 - Math.exp(-tInBeat * 120));
    const bass =
      (Math.sin(2 * Math.PI * bassFreq * t) * 0.42 +
        Math.sin(4 * Math.PI * bassFreq * t) * 0.14 +
        Math.sin(6 * Math.PI * bassFreq * t) * 0.05) *
      (0.35 + 0.65 * bassEnv);

    // 5. Center Vocal-like Formant Lead (1kHz-3.2kHz focus for Vocal stem & H-Mid C4)
    let vocalL = 0;
    let vocalR = 0;
    const phrasePos = beatInBar;
    if (phrasePos >= 0.5 && phrasePos < 3.5) {
      const vNote = rootHz * (phrasePos < 1.5 ? 8 : phrasePos < 2.5 ? 10 : 12);
      const vibrato = 1 + 0.008 * Math.sin(2 * Math.PI * 5.2 * t);
      const vFreq = vNote * vibrato;
      const vEnv = Math.sin(Math.PI * ((phrasePos - 0.5) / 3.0)) * 0.22;
      const formant1 = Math.sin(2 * Math.PI * vFreq * t) * 0.55;
      const formant2 = Math.sin(2 * Math.PI * vFreq * 2 * t) * 0.32;
      const formant3 = Math.sin(2 * Math.PI * vFreq * 3 * t) * 0.16;
      const vSig = (formant1 + formant2 + formant3) * vEnv;
      vocalL = vSig;
      vocalR = vSig;
    }

    // 6. Wide Stereo Dusty Synth Chords / Samples (Left-Right detuned stereo width)
    const chordEnv = Math.exp(-(beatInBar % 2) * 2.1) * (1 - Math.exp(-(beatInBar % 2) * 80));
    const c1 = Math.sin(2 * Math.PI * rootHz * 4 * t);
    const c2 = Math.sin(2 * Math.PI * rootHz * 4.76 * t); // minor third
    const c3 = Math.sin(2 * Math.PI * rootHz * 6 * t); // fifth
    const padL = (c1 * 0.4 + c2 * 0.35 + c3 * 0.25) * chordEnv * 0.22;
    const padR =
      (Math.sin(2 * Math.PI * (rootHz * 4 * 1.004) * t) * 0.4 -
        Math.sin(2 * Math.PI * (rootHz * 4.76 * 0.996) * t) * 0.35 +
        Math.sin(2 * Math.PI * (rootHz * 6 * 1.003) * t) * 0.25) *
      chordEnv *
      0.22;

    // Gentle fade-in/out on loop endpoints (3 ms) to avoid zero-crossing clicks
    const edgeFade = Math.min(1, i / 128, (length - 1 - i) / 128);

    left[i] = softClip((drumL + bass + vocalL + padL) * 0.92) * edgeFade;
    right[i] = softClip((drumR + bass + vocalR + padR) * 0.92) * edgeFade;
  }

  // Exact slice markers spaced across bars/transients (matching reference SLICE 01..06)
  const sliceOffsets =
    sampleId === 'lomka-100'
      ? [1.5, 3.0, 4.55, 7.6, 9.1, 10.65]
      : [0, 1, 2, 3, 4, 5].map((idx) =>
          Number((((idx + 0.5) * meta.durationSec) / 6.2).toFixed(3))
        );

  const markers: Marker[] = sliceOffsets.map((sec, idx) => ({
    id: `slice-init-${idx + 1}`,
    timeSec: Math.min(meta.durationSec - 0.1, sec),
    label: `SLICE ${String(idx + 1).padStart(2, '0')}`,
  }));

  const selection: SelectionRegion = {
    startSec: markers[2].timeSec,
    endSec: markers[4].timeSec,
    fadeInSec: 0,
    fadeOutSec: 0,
    fadeInCurve: 'linear',
    fadeOutCurve: 'linear',
  };

  return {
    meta,
    buffer: {
      sampleRate,
      channels: [left, right],
      length,
      duration: length / sampleRate,
    },
    markers,
    selection,
  };
}

export function encodeWavPcm16(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Uint8Array {
  const numChannels = 2;
  const numFrames = Math.min(left.length, right.length);
  const dataBytes = numFrames * numChannels * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, l < 0 ? Math.round(l * 32768) : Math.round(l * 32767), true);
    view.setInt16(offset + 2, r < 0 ? Math.round(r * 32768) : Math.round(r * 32767), true);
    offset += 4;
  }

  return new Uint8Array(buffer);
}
