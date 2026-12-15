import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  applyFade,
  cloneSnapshot,
  cut,
  deleteRegion,
  detectBeats,
  detectBpm,
  exportMp3,
  exportSlicesZip,
  exportWav,
  insertSilence,
  sliceBuffer,
  splitAt,
  TapTempoTracker,
} from '../src/audio/core';
import { generateDemoSample } from '../src/audio/demoSamples';
import {
  bpmToRatio,
  noteToFrequency,
  processPitchShiftOffline,
  ratioToTargetBpm,
  varispeedSemitones,
} from '../src/audio/dsp/pitchShift/PitchShiftProcessor';
import {
  SATURATOR_SHAPES,
  processSaturatorOffline,
} from '../src/audio/dsp/saturator/SaturatorDSP';
import {
  computeStaticCurveDb,
  processMultibandC4Offline,
} from '../src/audio/dsp/multiband/MultibandC4DSP';
import {
  DEFAULT_MULTIBAND_C4,
  DEFAULT_PITCH_SHIFT,
  DEFAULT_SATURATOR,
} from '../src/store/useEditorStore';
import type { AudioBufferSnapshot } from '../src/types/audio';

function makeSineSnapshot(
  freqHz: number,
  durationSec = 1.0,
  sampleRate = 44100,
  amplitude = 0.5
): AudioBufferSnapshot {
  const length = Math.round(durationSec * sampleRate);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const val = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    left[i] = val;
    right[i] = val;
  }
  return { sampleRate, channels: [left, right], length, duration: length / sampleRate };
}

function measureRms(ch: Float32Array, start = 0, end = ch.length): number {
  let sum = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    sum += ch[i] * ch[i];
  }
  return Math.sqrt(sum / count);
}

function estimateDominantFreq(ch: Float32Array, sampleRate: number): number {
  // Zero-crossing + Goertzel refinement around fundamental
  const start = Math.floor(ch.length * 0.15);
  const end = Math.floor(ch.length * 0.85);
  let crossings = 0;
  for (let i = start + 1; i < end; i++) {
    if (ch[i - 1] < 0 && ch[i] >= 0) crossings++;
  }
  return (crossings * sampleRate) / Math.max(1, end - start);
}

function dftMagnitudeAt(ch: Float32Array, sampleRate: number, targetFreq: number): number {
  const N = Math.min(ch.length, 16384);
  const start = Math.floor((ch.length - N) / 2);
  let re = 0;
  let im = 0;
  const w = (2 * Math.PI * targetFreq) / sampleRate;
  for (let i = 0; i < N; i++) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
    const x = ch[start + i] * hann;
    re += x * Math.cos(w * i);
    im -= x * Math.sin(w * i);
  }
  return Math.hypot(re, im) / (N * 0.25);
}

describe('Core BufferOps, BeatDetector, BPMDetector, Exporters', () => {
  it('performs immutable split, cut, ripple/non-ripple delete, fades, and insertSilence', () => {
    const orig = makeSineSnapshot(440, 1.0, 44100, 0.8);
    const snapCopy = cloneSnapshot(orig);

    const { markers } = splitAt(orig, [], 0.25);
    expect(markers.length).toBe(1);
    expect(markers[0].label).toBe('SLICE 01');
    expect(markers[0].timeSec).toBeCloseTo(0.25, 4);

    // Cut removes [0.25, 0.50]
    const cutRes = cut(orig, 0.25, 0.5);
    expect(cutRes.clipboard.duration).toBeCloseTo(0.25, 2);
    expect(cutRes.buffer.duration).toBeCloseTo(0.75, 2);
    expect(orig.duration).toBeCloseTo(1.0, 4); // immutable

    // Non-ripple delete zeros [0.2, 0.4] keeping duration intact
    const zeroed = deleteRegion(orig, 0.2, 0.4, false);
    expect(zeroed.length).toBe(orig.length);
    expect(measureRms(zeroed.channels[0], Math.round(0.22 * 44100), Math.round(0.38 * 44100))).toBe(0);

    // Ripple delete shortens buffer
    const rippled = deleteRegion(orig, 0.2, 0.4, true);
    expect(rippled.length).toBe(orig.length - Math.round(0.2 * 44100));

    // Fades (linear, exp, s-curve) touch exact 0 at boundary
    for (const curve of ['linear', 'exp', 's-curve'] as const) {
      const fIn = applyFade(snapCopy, 0, 0.5, 'in', curve);
      expect(Math.abs(fIn.channels[0][0])).toBeLessThan(1e-5);
      expect(Math.abs(fIn.channels[0][Math.round(0.5 * 44100) + 10])).toBeGreaterThan(0.1);

      const fOut = applyFade(snapCopy, 0.5, 1.0, 'out', curve);
      expect(Math.abs(fOut.channels[0][fOut.length - 1])).toBeLessThan(1e-5);
    }

    // Insert silence adds exact frame count
    const padded = insertSilence(orig, 0.5, 0.25);
    expect(padded.length).toBe(orig.length + Math.round(0.25 * 44100));
    expect(measureRms(padded.channels[0], Math.round(0.51 * 44100), Math.round(0.74 * 44100))).toBe(0);
  });

  it('detects beats cleanly and scales slice count with sensitivity', () => {
    const lomka = generateDemoSample('lomka-100');
    const lowSens = detectBeats(lomka.buffer, { sensitivity: 25, minSliceMs: 140 });
    const highSens = detectBeats(lomka.buffer, { sensitivity: 85, minSliceMs: 140 });
    expect(highSens.length).toBeGreaterThanOrEqual(lowSens.length);
    expect(highSens.length).toBeGreaterThanOrEqual(4);
    expect(highSens[0].label).toBe('SLICE 01');
  });

  it('estimates BPM accurately across 90, 100, and 125 BPM demo loops + TapTempoTracker', () => {
    for (const [id, expected] of [
      ['boombap-90', 90],
      ['lomka-100', 100],
      ['acid-125', 125],
    ] as const) {
      const demo = generateDemoSample(id);
      const res = detectBpm(demo.buffer);
      expect(Math.abs(res.bpm - expected)).toBeLessThanOrEqual(2.0);
    }

    const tap = new TapTempoTracker();
    tap.tap(1000);
    tap.tap(1500);
    const r = tap.tap(2000);
    expect(r.bpm).toBeCloseTo(120, 1);
    expect(r.tapCount).toBe(3);
  });

  it('exports valid 16/24-bit WAV, MP3 via @breezystack/lamejs, and multi-slice ZIP', async () => {
    const demo = generateDemoSample('lomka-100');
    const shortClip = sliceBuffer(demo.buffer, 0, 2.0);

    const wav16 = exportWav(shortClip, 16);
    expect(String.fromCharCode(...wav16.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...wav16.slice(8, 12))).toBe('WAVE');
    expect(wav16.length).toBe(44 + shortClip.length * 2 * 2);

    const wav24 = exportWav(shortClip, 24);
    expect(wav24.length).toBe(44 + shortClip.length * 2 * 3);

    const mp3 = exportMp3(shortClip, 192);
    expect(mp3.length).toBeGreaterThan(2000);

    const zipBlob = await exportSlicesZip(demo.buffer, demo.markers, 'wav16', 'LOMKA');
    const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    const fileNames = Object.keys(zip.files);
    expect(fileNames.length).toBeGreaterThanOrEqual(demo.markers.length);
  });
});

describe('PitchShiftProcessor (BPM Sync, WSOLA Time Correction & Varispeed)', () => {
  it('computes BPM sync ratio, varispeed semitones, and reference pitch frequencies accurately', () => {
    expect(bpmToRatio(100, 75)).toBeCloseTo(1.3333, 3);
    expect(ratioToTargetBpm(100, 1.333333)).toBeCloseTo(75.0, 1);
    expect(varispeedSemitones(2.0)).toBeCloseTo(-12.0, 2);
    expect(noteToFrequency('A4', 0)).toBeCloseTo(440.0, 4);
    expect(noteToFrequency('A5', 0)).toBeCloseTo(880.0, 4);
  });

  it('stretches duration independently with Time Correction ON and shifts pitch+time with Time Correction OFF', () => {
    const sine = makeSineSnapshot(440, 0.8, 44100, 0.5);

    // Time Correction ON: 100 -> 75 BPM (ratio 1.3333), pitch stays ~440 Hz
    const stretched = processPitchShiftOffline(sine, {
      ...DEFAULT_PITCH_SHIFT,
      sourceBpm: 100,
      targetBpm: 75,
      ratio: 100 / 75,
      timeCorrection: true,
    });
    expect(stretched.duration).toBeCloseTo(sine.duration * (100 / 75), 1);
    const freqStretched = estimateDominantFreq(stretched.channels[0], 44100);
    expect(Math.abs(freqStretched - 440)).toBeLessThan(25);

    // Time Correction ON + +12 semitones: duration stays ~0.8s, pitch shifts near 880 Hz
    const pitchedUp = processPitchShiftOffline(sine, {
      ...DEFAULT_PITCH_SHIFT,
      coarseSemitones: 12,
      ratio: 1.0,
      timeCorrection: true,
    });
    expect(pitchedUp.duration).toBeCloseTo(sine.duration, 1);
    const freqUp = estimateDominantFreq(pitchedUp.channels[0], 44100);
    expect(Math.abs(freqUp - 880)).toBeLessThan(40);

    // Time Correction OFF (varispeed): ratio = 2.0 doubles duration AND drops pitch to 220 Hz
    const varispeed = processPitchShiftOffline(sine, {
      ...DEFAULT_PITCH_SHIFT,
      ratio: 2.0,
      timeCorrection: false,
    });
    expect(varispeed.duration).toBeCloseTo(sine.duration * 2, 1);
    const freqVarispeed = estimateDominantFreq(varispeed.channels[0], 44100);
    expect(Math.abs(freqVarispeed - 220)).toBeLessThan(20);

    // Gain scales RMS cleanly
    const gained = processPitchShiftOffline(sine, {
      ...DEFAULT_PITCH_SHIFT,
      gainDb: 6.02,
      ratio: 1.0,
    });
    expect(measureRms(gained.channels[0]) / measureRms(sine.channels[0])).toBeCloseTo(2.0, 1);
  });
});

describe('SaturatorDSP (7 Shapes, 4x Oversampling, EQ & Limiter)', () => {
  it('adds harmonics across all 7 shapes, asymmetric generates even harmonics, and bypass/mix=0 stay dry', () => {
    const sine = makeSineSnapshot(220, 0.5, 44100, 0.5);

    for (const shape of SATURATOR_SHAPES) {
      const res = processSaturatorOffline(sine, {
        ...DEFAULT_SATURATOR,
        shape,
        saturation: 80,
        lowEnabled: false,
        highEnabled: false,
        outputStage: 'OFF',
      });
      const thirdHarmonic = dftMagnitudeAt(res.output.channels[0], 44100, 660);
      const secondHarmonic = dftMagnitudeAt(res.output.channels[0], 44100, 440);
      expect(thirdHarmonic + secondHarmonic).toBeGreaterThan(0.01);
      if (shape === 'Asymmetric') {
        expect(secondHarmonic).toBeGreaterThan(0.015);
      }
    }

    const dryBypass = processSaturatorOffline(sine, {
      ...DEFAULT_SATURATOR,
      bypass: true,
      saturation: 95,
    });
    expect(dryBypass.output.channels[0][500]).toBeCloseTo(sine.channels[0][500], 5);

    const mixZero = processSaturatorOffline(sine, {
      ...DEFAULT_SATURATOR,
      mixPercent: 0,
      saturation: 95,
      outputStage: 'OFF',
      outputDb: 0,
    });
    expect(mixZero.output.channels[0][1000]).toBeCloseTo(sine.channels[0][1000], 4);

    // Limiter keeps peak <= 1.0 even with hot +12 dB input/output boost
    const limited = processSaturatorOffline(sine, {
      ...DEFAULT_SATURATOR,
      inputDb: 12,
      outputDb: 12,
      saturation: 90,
      outputStage: 'LIM',
    });
    let maxPeak = 0;
    for (let i = 0; i < limited.output.length; i++) {
      maxPeak = Math.max(maxPeak, Math.abs(limited.output.channels[0][i]));
    }
    expect(maxPeak).toBeLessThanOrEqual(1.0);
  });
});

describe('MultibandC4DSP (LR24 Phase-Aligned Crossover & Bounded Dynamics)', () => {
  it('sums flat at neutral settings, compresses Low without affecting High, and supports Solo/Bypass', () => {
    const neutral = structuredClone(DEFAULT_MULTIBAND_C4);
    for (const id of ['low', 'lmid', 'hmid', 'high'] as const) {
      neutral.bands[id].gainDb = 0;
      neutral.bands[id].rangeDb = 0;
      neutral.bands[id].thresholdDb = 0;
    }

    for (const freq of [40, 80, 400, 3268, 8000, 11396]) {
      const curve = computeStaticCurveDb(freq, neutral);
      expect(Math.abs(curve.totalDb)).toBeLessThan(0.05);
    }

    // Two-tone test: 50 Hz (Low) + 6000 Hz (H-Mid)
    const length = 44100;
    const ch = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      ch[i] =
        0.45 * Math.sin((2 * Math.PI * 50 * i) / 44100) +
        0.25 * Math.sin((2 * Math.PI * 6000 * i) / 44100);
    }
    const twoTone: AudioBufferSnapshot = {
      sampleRate: 44100,
      channels: [ch, new Float32Array(ch)],
      length,
      duration: 1.0,
    };

    const lowThreshParams = structuredClone(neutral);
    lowThreshParams.bands.low.thresholdDb = -28;
    lowThreshParams.bands.low.rangeDb = -12;

    const processed = processMultibandC4Offline(twoTone, lowThreshParams);
    expect(processed.bandGrDb.low).toBeLessThan(-1.0);
    const lowMagBefore = dftMagnitudeAt(twoTone.channels[0], 44100, 50);
    const lowMagAfter = dftMagnitudeAt(processed.output.channels[0], 44100, 50);
    const highMagBefore = dftMagnitudeAt(twoTone.channels[0], 44100, 6000);
    const highMagAfter = dftMagnitudeAt(processed.output.channels[0], 44100, 6000);

    expect(lowMagAfter).toBeLessThan(lowMagBefore * 0.65);
    expect(highMagAfter / highMagBefore).toBeGreaterThan(0.9);

    // Solo isolates Low band
    const soloLow = structuredClone(neutral);
    soloLow.bands.low.solo = true;
    const soloOut = processMultibandC4Offline(twoTone, soloLow);
    expect(dftMagnitudeAt(soloOut.output.channels[0], 44100, 6000)).toBeLessThan(
      highMagBefore * 0.05
    );
  });
});
