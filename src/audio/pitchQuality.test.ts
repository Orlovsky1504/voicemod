import { describe, expect, it } from "vitest";
import { pitchWindowSec } from "./worklet";
import { WORKLET_SOURCE, WORKLET_NAME } from "./worklet";
const SR = 48000;
function load() {
  const reg: Record<string, any> = {};
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", WORKLET_SOURCE)(class { port: any = {}; }, (n: string, c: unknown) => { reg[n] = c; }, SR);
  return reg;
}
function voice(f0: number, secs: number, seed: number) {
  const n = Math.floor(SR * secs); const x = new Float32Array(n);
  let ph = 0; let r = seed;
  const rnd = () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 2 ** 32; };
  const jit = 0.01 * (rnd() - 0.5);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = f0 * (1 + 0.012 * Math.sin(2 * Math.PI * 5 * t + seed) + 0.004 * Math.sin(2 * Math.PI * 1.3 * t) + jit);
    ph += 2 * Math.PI * f / SR;
    let s = 0;
    for (let k = 1; k * f0 < 4000; k++) s += Math.sin(k * ph) / k;
    x[i] = 0.1 * s;
  }
  return x;
}
function shift(x: Float32Array, semis: number, win: number) {
  const P = new (load()[WORKLET_NAME])();
  const ratio = 2 ** (semis / 12); const out = new Float32Array(x.length);
  for (let b = 0; b + 128 <= x.length; b += 128) { const o = new Float32Array(128); P.process([[x.subarray(b, b + 128)]], [[o]], { ratio: [ratio], window: [win] }); out.set(o, b); }
  return out;
}
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) { const a = -2 * Math.PI / len; for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) { const c = Math.cos(a * k), s = Math.sin(a * k); const ur = re[i + k], ui = im[i + k]; const vr = re[i + k + len / 2] * c - im[i + k + len / 2] * s, vi = re[i + k + len / 2] * s + im[i + k + len / 2] * c; re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi; } }
}
function spec(x: Float32Array, from: number, n = 1 << 16) {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = (x[from + i] ?? 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
  fft(re, im); const p = new Float64Array(n / 2); for (let i = 0; i < n / 2; i++) p[i] = re[i] * re[i] + im[i] * im[i]; return p;
}
// «правильные гармоники»: энергия в ±(1.5% f0, но не меньше 6 Гц) вокруг k·f0·ratio относительно всей энергии 80–4500 Гц
function harmFrac(p: Float64Array, f0: number, ratio: number) {
  const n = p.length * 2; const hz = (i: number) => i * SR / n;
  let tot = 0, good = 0;
  for (let i = Math.ceil(80 / (SR / n)); i < 4500 / (SR / n); i++) {
    tot += p[i]; const f = hz(i); const k = Math.round(f / (f0 * ratio));
    if (k >= 1 && Math.abs(f - k * f0 * ratio) < Math.max(6, 0.02 * f0 * ratio)) good += p[i];
  }
  return good / tot;
}

/**
 * Регрессия v1.14.0: окно шифтера 8 мс на малых сдвигах («Диктор −1,5», «SCP-049 −2») давало ≈ 40 % энергии на правильных
 * гармониках против ≈ 88 % у окна 20 мс (синтетический голос с вибрато; метрика — доля энергии в ±2 % F0 вокруг k·F0·ratio).
 * Тест проверяет то, что реально выбирает `pitchWindowSec`, а не константы.
 */
describe("чистота смены тона на малых сдвигах", () => {
  it.each([-1.5, -2])("сдвиг %d полутона: на правильных гармониках не меньше 75 % энергии", (semis) => {
    const ratio = 2 ** (semis / 12);
    let sum = 0;
    const f0s = [110, 170];
    for (const f0 of f0s) {
      const y = shift(voice(f0, 2.5, f0), semis, pitchWindowSec(semis));
      sum += harmFrac(spec(y, 48000), f0, ratio);
    }
    expect(sum / f0s.length).toBeGreaterThan(0.75);
  });

  it("и это не случайность метрики: короткое окно 8 мс заметно хуже", () => {
    const semis = -1.5;
    const ratio = 2 ** (semis / 12);
    const f0 = 130;
    const good = harmFrac(spec(shift(voice(f0, 2.5, f0), semis, 0.02), 48000), f0, ratio);
    const bad = harmFrac(spec(shift(voice(f0, 2.5, f0), semis, 0.008), 48000), f0, ratio);
    expect(good).toBeGreaterThan(bad + 0.2);
  });
});
