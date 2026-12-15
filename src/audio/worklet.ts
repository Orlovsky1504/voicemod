// Код AudioWorklet-процессора. Загружается через Blob URL, поэтому сборка остаётся одним HTML-файлом.
// Алгоритм: питч-шифтер на двух плавающих линиях задержки с окном Ханна (time-domain granular).

export const WORKLET_NAME = "voicemod-pitch-shifter";

export const WORKLET_SOURCE = /* js */ `
class PitchShifter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "ratio", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" },
      { name: "window", defaultValue: 0.05, minValue: 0.02, maxValue: 0.12, automationRate: "k-rate" },
    ];
  }
  constructor() {
    super();
    this.size = 1 << 15;
    this.mask = this.size - 1;
    this.buf = new Float32Array(this.size);
    this.w = 0;
    this.phase = 0;
  }
  read(pos) {
    const i0 = Math.floor(pos);
    const f = pos - i0;
    const a = this.buf[i0 & this.mask];
    const b = this.buf[(i0 + 1) & this.mask];
    return a + (b - a) * f;
  }
  process(inputs, outputs, parameters) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const inp = inputs[0] && inputs[0][0];
    const o = out[0];
    const ratio = parameters.ratio[0];
    const win = Math.min(this.size / 2 - 4, Math.max(256, Math.round(sampleRate * parameters.window[0])));
    const step = (1 - ratio) / win;
    const TWO_PI = Math.PI * 2;
    for (let i = 0; i < o.length; i++) {
      this.buf[this.w] = inp ? inp[i] : 0;
      let p1 = this.phase;
      let p2 = p1 + 0.5;
      if (p2 >= 1) p2 -= 1;
      const g1 = 0.5 - 0.5 * Math.cos(TWO_PI * p1);
      const g2 = 0.5 - 0.5 * Math.cos(TWO_PI * p2);
      const s1 = this.read(this.w - (p1 * win + 2));
      const s2 = this.read(this.w - (p2 * win + 2));
      o[i] = s1 * g1 + s2 * g2;
      this.w = (this.w + 1) & this.mask;
      this.phase += step;
      if (this.phase >= 1) this.phase -= 1;
      else if (this.phase < 0) this.phase += 1;
    }
    for (let c = 1; c < out.length; c++) out[c].set(o);
    return true;
  }
}
registerProcessor("${WORKLET_NAME}", PitchShifter);
`;
