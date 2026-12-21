// Код AudioWorklet-процессора. Загружается через Blob URL, поэтому сборка остаётся одним HTML-файлом.
// Алгоритм: питч-шифтер на двух плавающих линиях задержки с окном Ханна (time-domain granular).

export const WORKLET_NAME = "voicemod-pitch-shifter";
/** Источник звука, который приходит не из getUserMedia, а из Windows-оболочки (см. utils/nativeMic.ts). */
export const NATIVE_FEED_NAME = "voicemod-native-feed";
/**
 * Минимальный запас звука перед воспроизведением (мс). Приёмник сам увеличивает его (до NATIVE_FEED_MAX_PREBUFFER_MS),
 * если очередь опустела (окно подтормозило), и медленно возвращает обратно, пока всё стабильно.
 */
export const NATIVE_FEED_PREBUFFER_MS = 10;
/** Верхняя граница адаптивного запаса (мс). */
export const NATIVE_FEED_MAX_PREBUFFER_MS = 60;

/** Окно питч-шифтера (с). Средняя задержка шифтера ≈ половина окна. Для сильного занижения тона окно длиннее. */
export function pitchWindowSec(pitchSemitones: number): number {
  return pitchSemitones < -5 ? 0.04 : 0.025;
}
/** Средняя задержка питч-шифтера (мс) при данном сдвиге тона. */
export function pitchLatencyMs(pitchSemitones: number): number {
  return (pitchWindowSec(pitchSemitones) * 1000) / 2;
}

export const WORKLET_SOURCE = /* js */ `
class PitchShifter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "ratio", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" },
      { name: "window", defaultValue: 0.025, minValue: 0.02, maxValue: 0.12, automationRate: "k-rate" },
    ];
  }
  constructor() {
    super();
    this.size = 1 << 15;
    this.mask = this.size - 1;
    this.buf = new Float32Array(this.size);
    this.w = 0;
    this.phase = 0;
    // доля «прямого» сигнала: 1 — звук идёт напрямую без задержки (нулевой сдвиг тона), 0 — через питч-шифтер
    this.dry = 1;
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
    // при нулевом сдвиге тон не меняется — шифтер не нужен, а его линия задержки добавляла бы ~25 мс на ровном месте
    const target = Math.abs(ratio - 1) < 0.001 ? 1 : 0;
    const dStep = 1 / Math.max(1, sampleRate * 0.02); // плавный переход 20 мс, без щелчков
    for (let i = 0; i < o.length; i++) {
      const x = inp ? inp[i] : 0;
      this.buf[this.w] = x;
      if (this.dry < target) this.dry = Math.min(target, this.dry + dStep);
      else if (this.dry > target) this.dry = Math.max(target, this.dry - dStep);
      if (this.dry >= 1) {
        o[i] = x;
        this.w = (this.w + 1) & this.mask;
        continue;
      }
      let p1 = this.phase;
      let p2 = p1 + 0.5;
      if (p2 >= 1) p2 -= 1;
      const g1 = 0.5 - 0.5 * Math.cos(TWO_PI * p1);
      const g2 = 0.5 - 0.5 * Math.cos(TWO_PI * p2);
      const s1 = this.read(this.w - (p1 * win + 2));
      const s2 = this.read(this.w - (p2 * win + 2));
      const wet = s1 * g1 + s2 * g2;
      o[i] = this.dry > 0 ? x * this.dry + wet * (1 - this.dry) : wet;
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
// Приёмник звука из оболочки: блоки сэмплов приходят через port.postMessage(Float32Array), здесь они ставятся в очередь,
// пересчитываются в частоту AudioContext (линейная интерполяция) и играют с небольшим запасом (prebuffer).
// Скорость чтения чуть подстраивается под наполнение очереди, чтобы часы микрофона и звуковой карты не «расходились».
class NativeFeed extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.srcRate = o.sourceRate > 0 ? o.sourceRate : sampleRate;
    this.base = this.srcRate / sampleRate;
    this.minTarget = Math.round(this.srcRate * (o.prebufferMs > 0 ? o.prebufferMs : ${NATIVE_FEED_PREBUFFER_MS}) / 1000);
    this.maxTarget = Math.max(this.minTarget, Math.round(this.srcRate * ${NATIVE_FEED_MAX_PREBUFFER_MS} / 1000));
    this.target = this.minTarget; // адаптивный запас: растёт при обрывах, медленно снижается при стабильной работе
    this.stable = 0;
    this.size = 1 << 17;
    this.buf = new Float32Array(this.size);
    this.w = 0;
    this.r = 0;
    this.ready = false;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (!d || typeof d.length !== "number") return;
      for (let i = 0; i < d.length; i++) {
        this.buf[this.w % this.size] = d[i];
        this.w++;
      }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const o = out[0];
    for (let i = 0; i < o.length; i++) {
      let avail = this.w - this.r;
      if (!this.ready) {
        if (avail < this.target) {
          o[i] = 0;
          continue;
        }
        this.ready = true;
      }
      if (avail < 2) {
        // очередь опустела — ждём, пока снова накопится запас, и на будущее делаем запас больше (+10 мс)
        this.ready = false;
        this.stable = 0;
        this.target = Math.min(this.maxTarget, this.target + Math.round(this.srcRate * 0.01));
        o[i] = 0;
        continue;
      }
      if (avail > this.srcRate * 0.12) {
        // окно «зависло» и прислало много звука разом — не копим задержку (порог 120 мс: больше максимального запаса 60 мс с двукратным резервом)
        this.r = this.w - this.target;
        avail = this.target;
      }
      // каждые ~5 с без обрывов запас уменьшается на 2.5 мс — до минимального
      if (++this.stable >= sampleRate * 5) {
        this.stable = 0;
        this.target = Math.max(this.minTarget, this.target - Math.round(this.srcRate * 0.0025));
      }
      const dev = (avail - this.target) / this.srcRate;
      const adj = 1 + Math.max(-0.005, Math.min(0.005, dev * 0.1));
      const i0 = Math.floor(this.r);
      const f = this.r - i0;
      const a = this.buf[i0 % this.size];
      const b = this.buf[(i0 + 1) % this.size];
      o[i] = a + (b - a) * f;
      this.r += this.base * adj;
    }
    for (let c = 1; c < out.length; c++) out[c].set(o);
    return true;
  }
}
registerProcessor("${NATIVE_FEED_NAME}", NativeFeed);
`;
