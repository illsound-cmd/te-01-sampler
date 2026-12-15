import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const samplesDir = path.join(projectRoot, 'samples');

function createPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function generateWavSample(id, fileName, bpm, durationSec, sampleRate = 44100) {
  const length = Math.round(durationSec * sampleRate);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const rng = createPrng(id === 'boombap' ? 9090 : id === 'acid' ? 125125 : 100100);

  const beatDur = 60 / bpm;
  const sixteenthDur = beatDur / 4;
  const bassNotes =
    id === 'acid'
      ? [55.0, 55.0, 65.41, 73.42]
      : id === 'boombap'
        ? [49.0, 58.27, 65.41, 43.65]
        : [55.0, 65.41, 48.99, 61.74];

  const noise = new Float32Array(sampleRate);
  for (let i = 0; i < noise.length; i++) noise[i] = rng() * 2 - 1;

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

    const isKick = id === 'acid' ? step16 % 4 === 0 : step16 === 0 || step16 === 6 || step16 === 10;
    const isSnare = step16 === 4 || step16 === 12;
    const isClosedHat = step16 % 2 === 0;

    let drumL = 0;
    let drumR = 0;
    if (isKick && tIn16 < 0.22) {
      const freq = 46 + 135 * Math.exp(-tIn16 * 36);
      const env = Math.exp(-tIn16 * 11) * (1 - Math.exp(-tIn16 * 800));
      const k = Math.sin(2 * Math.PI * freq * tIn16) * env * 0.72 + Math.exp(-tIn16 * 140) * 0.25;
      drumL += k;
      drumR += k;
    }
    if (isSnare && tIn16 < 0.18) {
      const nRaw = noise[i % noise.length];
      hpNoiseOut = nRaw - hpNoisePrev + 0.85 * hpNoiseOut;
      hpNoisePrev = nRaw;
      const body = Math.sin(2 * Math.PI * 190 * tIn16) * Math.exp(-tIn16 * 22);
      const snap = hpNoiseOut * Math.exp(-tIn16 * 18);
      drumL += body * 0.34 + snap * 0.25;
      drumR += body * 0.34 + noise[(i + 7919) % noise.length] * Math.exp(-tIn16 * 18) * 0.24;
    }
    if (isClosedHat && tIn16 < 0.1) {
      const nVal = noise[(i * 3) % noise.length];
      lpHihat = lpHihat * 0.45 + nVal * 0.55;
      const hpHat = nVal - lpHihat;
      const hEnv = Math.exp(-tIn16 * 50) * 0.18;
      drumL += hpHat * hEnv * 0.85;
      drumR += hpHat * hEnv * 1.15;
    }

    const rootHz = bassNotes[barIdx % bassNotes.length];
    const bassEnv = Math.exp(-tInBeat * 3.2) * (1 - Math.exp(-tInBeat * 120));
    const bass =
      (Math.sin(2 * Math.PI * rootHz * t) * 0.42 + Math.sin(4 * Math.PI * rootHz * t) * 0.14) *
      (0.35 + 0.65 * bassEnv);

    let vocalL = 0;
    let vocalR = 0;
    if (beatInBar >= 0.5 && beatInBar < 3.5) {
      const vFreq = rootHz * (beatInBar < 1.5 ? 8 : beatInBar < 2.5 ? 10 : 12);
      const vEnv = Math.sin(Math.PI * ((beatInBar - 0.5) / 3.0)) * 0.22;
      const vSig =
        (Math.sin(2 * Math.PI * vFreq * t) * 0.55 + Math.sin(4 * Math.PI * vFreq * t) * 0.32) * vEnv;
      vocalL = vSig;
      vocalR = vSig;
    }

    const chordEnv = Math.exp(-(beatInBar % 2) * 2.1) * (1 - Math.exp(-(beatInBar % 2) * 80));
    const padL = Math.sin(2 * Math.PI * rootHz * 4 * t) * chordEnv * 0.18;
    const padR = Math.sin(2 * Math.PI * rootHz * 4.015 * t) * chordEnv * 0.18;

    const edge = Math.min(1, i / 128, (length - 1 - i) / 128);
    left[i] = Math.tanh((drumL + bass + vocalL + padL) * 0.9) * edge;
    right[i] = Math.tanh((drumR + bass + vocalR + padR) * 0.9) * edge;
  }

  const numChannels = 2;
  const dataBytes = length * numChannels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * 2, 28);
  buf.writeUInt16LE(numChannels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  let off = 44;
  for (let i = 0; i < length; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(l < 0 ? Math.round(l * 32768) : Math.round(l * 32767), off);
    buf.writeInt16LE(r < 0 ? Math.round(r * 32768) : Math.round(r * 32767), off + 2);
    off += 4;
  }

  fs.mkdirSync(samplesDir, { recursive: true });
  const outPath = path.join(samplesDir, fileName);
  fs.writeFileSync(outPath, buf);
  console.log(`Generated ${outPath} (${(buf.length / 1024).toFixed(1)} KB)`);
}

generateWavSample('lomka', 'LOMKA_BREAK_100BPM.wav', 100.0, 12.45);
generateWavSample('boombap', 'BOOMBAP_LOOP_90BPM.wav', 90.0, 10.667);
generateWavSample('acid', 'ACID_SYNTH_125BPM.wav', 125.0, 7.68);
