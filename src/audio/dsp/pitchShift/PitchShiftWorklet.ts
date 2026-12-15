export const PITCH_SHIFT_WORKLET_NAME = 'te01-pitch-shift-processor';

/**
 * Self-contained AudioWorkletProcessor script implementing a dual-tap
 * Hann-windowed ring-buffer granular pitch shifter with smooth gain and
 * click-free bypass/mono controls.
 */
export const PITCH_SHIFT_WORKLET_CODE = `
class TE01PitchShiftProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'pitchFactor', defaultValue: 1.0, minValue: 0.25, maxValue: 4.0, automationRate: 'k-rate' },
      { name: 'gainLinear', defaultValue: 1.0, minValue: 0.0, maxValue: 16.0, automationRate: 'k-rate' },
      { name: 'crossfadeMs', defaultValue: 22.0, minValue: 1.0, maxValue: 100.0, automationRate: 'k-rate' },
      { name: 'minPitchHz', defaultValue: 60.0, minValue: 20.0, maxValue: 500.0, automationRate: 'k-rate' },
      { name: 'accuracy', defaultValue: 0.0, minValue: -50.0, maxValue: 50.0, automationRate: 'k-rate' },
      { name: 'bypass', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0, automationRate: 'k-rate' },
      { name: 'mono', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0, automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    this.bufSize = 16384;
    this.bufMask = this.bufSize - 1;
    this.rings = [new Float32Array(this.bufSize), new Float32Array(this.bufSize)];
    this.writeIdx = 0;
    this.phase = 0;
    this.smoothedGain = 1.0;
    this.smoothedBypass = 0.0;
    this.smoothedPitchMix = 0.0;

    this.port.onmessage = (event) => {
      if (event && event.data && event.data.type === 'reset') {
        for (let ch = 0; ch < this.rings.length; ch++) {
          this.rings[ch].fill(0);
        }
        this.writeIdx = 0;
        this.phase = 0;
      }
    };
  }

  ensureChannels(count) {
    while (this.rings.length < count) {
      this.rings.push(new Float32Array(this.bufSize));
    }
  }

  readCubic(ring, readPos) {
    let pos = readPos % this.bufSize;
    if (pos < 0) pos += this.bufSize;
    const i1 = pos | 0;
    const t = pos - i1;
    const mask = this.bufMask;
    const y0 = ring[(i1 - 1) & mask];
    const y1 = ring[i1 & mask];
    const y2 = ring[(i1 + 1) & mask];
    const y3 = ring[(i1 + 2) & mask];

    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const c3 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    return ((c3 * t + c2) * t + c1) * t + c0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const frameCount = output[0].length;
    if (!input || input.length === 0) {
      for (let ch = 0; ch < output.length; ch++) {
        output[ch].fill(0);
      }
      return true;
    }

    const inChCount = input.length;
    const outChCount = output.length;
    const processCh = Math.min(Math.max(inChCount, outChCount), 2);
    this.ensureChannels(processCh);

    const pitchFactor = parameters.pitchFactor[0];
    const gainLinear = parameters.gainLinear[0];
    const crossfadeMs = parameters.crossfadeMs[0];
    const minPitchHz = parameters.minPitchHz[0];
    const accuracy = parameters.accuracy[0];
    const bypassTarget = parameters.bypass[0] >= 0.5 ? 1.0 : 0.0;
    const isMono = parameters.mono[0] >= 0.5;

    const normAcc = Math.max(0, Math.min(1, (accuracy + 50.0) / 100.0));
    const minPeriodSamples = Math.round(sampleRate / Math.max(20.0, Math.min(500.0, minPitchHz)));
    const targetMs = Math.max(16.0, crossfadeMs * 2.2) * (1.35 - 0.65 * normAcc);
    const rawGrain = Math.max(minPeriodSamples * 2, Math.round((targetMs / 1000.0) * sampleRate));
    const grainSamples = Math.max(256, Math.min(8192, rawGrain));

    const pitchActive = Math.abs(pitchFactor - 1.0) > 0.0005 ? 1.0 : 0.0;
    const dp = (1.0 - pitchFactor) / grainSamples;
    const minDelay = 4.0;

    const in0 = input[0];
    const in1 = inChCount > 1 ? input[1] : input[0];
    const ring0 = this.rings[0];
    const ring1 = this.rings[1];
    const out0 = output[0];
    const out1 = outChCount > 1 ? output[1] : null;

    for (let i = 0; i < frameCount; i++) {
      const s0 = in0 ? in0[i] : 0.0;
      const s1 = in1 ? in1[i] : s0;

      const wIdx = this.writeIdx;
      ring0[wIdx] = s0;
      ring1[wIdx] = s1;

      this.smoothedGain += 0.008 * (gainLinear - this.smoothedGain);
      this.smoothedBypass += 0.015 * (bypassTarget - this.smoothedBypass);
      this.smoothedPitchMix += 0.01 * (pitchActive - this.smoothedPitchMix);

      let p1 = this.phase + dp;
      p1 = p1 - Math.floor(p1);
      this.phase = p1;

      let wet0 = s0;
      let wet1 = s1;

      if (this.smoothedPitchMix > 0.0001) {
        const p2 = p1 >= 0.5 ? p1 - 0.5 : p1 + 0.5;
        const delay1 = minDelay + p1 * grainSamples;
        const delay2 = minDelay + p2 * grainSamples;

        const sinP = Math.sin(Math.PI * p1);
        const w1 = sinP * sinP;
        const w2 = 1.0 - w1;

        const pos1 = wIdx - delay1;
        const pos2 = wIdx - delay2;

        const gran0 = this.readCubic(ring0, pos1) * w1 + this.readCubic(ring0, pos2) * w2;
        const gran1 = this.readCubic(ring1, pos1) * w1 + this.readCubic(ring1, pos2) * w2;

        wet0 = s0 + this.smoothedPitchMix * (gran0 - s0);
        wet1 = s1 + this.smoothedPitchMix * (gran1 - s1);
      }

      if (isMono) {
        const m = 0.5 * (wet0 + wet1);
        wet0 = m;
        wet1 = m;
      }

      wet0 *= this.smoothedGain;
      wet1 *= this.smoothedGain;

      const byp = this.smoothedBypass;
      out0[i] = wet0 + byp * (s0 - wet0);
      if (out1) {
        out1[i] = wet1 + byp * (s1 - wet1);
      }

      this.writeIdx = (wIdx + 1) & this.bufMask;
    }

    return true;
  }
}

registerProcessor('${PITCH_SHIFT_WORKLET_NAME}', TE01PitchShiftProcessor);
`;

const registeredContexts = new WeakMap<BaseAudioContext, Promise<boolean>>();

/**
 * Registers the Pitch Shift AudioWorkletProcessor onto an AudioContext using an
 * inline Blob URL so it works cleanly on localhost and GitHub Pages subpaths.
 * Gracefully returns false if AudioWorklet is unavailable.
 */
export async function registerPitchShiftWorklet(ctx: BaseAudioContext): Promise<boolean> {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !('audioWorklet' in ctx) ||
    !ctx.audioWorklet ||
    typeof ctx.audioWorklet.addModule !== 'function' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }

  const existing = registeredContexts.get(ctx);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    let url: string | null = null;
    try {
      const blob = new Blob([PITCH_SHIFT_WORKLET_CODE], { type: 'application/javascript' });
      url = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(url);
      return true;
    } catch {
      return false;
    } finally {
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures
        }
      }
    }
  })();

  registeredContexts.set(ctx, promise);
  return promise;
}
