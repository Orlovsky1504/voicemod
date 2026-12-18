import { describe, expect, it } from "vitest";
import { WORKLET_NAME, WORKLET_SOURCE } from "./worklet";

const SR = 48000;

/** Запускает код AudioWorklet-процессора вне браузера. */
function makeProcessor() {
  let Ctor: any;
  const factory = new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", WORKLET_SOURCE);
  factory(class {}, (name: string, c: unknown) => {
    expect(name).toBe(WORKLET_NAME);
    Ctor = c;
  }, SR);
  const proc = new Ctor();
  return (input: Float32Array, ratio: number) => {
    const out = new Float32Array(input.length);
    proc.process([[input]], [[out]], { ratio: [ratio], window: [0.05] });
    return out;
  };
}

const sine = (f: number, from: number, n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * (from + i)) / SR));

describe("питч-шифтер (worklet)", () => {
  it("нулевой сдвиг: сигнал проходит без задержки и без искажений", () => {
    const run = makeProcessor();
    for (let b = 0; b < 40; b++) {
      const inp = sine(440, b * 128, 128);
      const out = run(inp, 1);
      for (let i = 0; i < 128; i++) expect(out[i]).toBe(inp[i]);
    }
  });

  it("сдвиг вверх: частота выросла, звук идёт", () => {
    const run = makeProcessor();
    const total = 48000;
    const out = new Float32Array(total);
    for (let b = 0; b < total / 128; b++) out.set(run(sine(300, b * 128, 128), 2), b * 128);
    // частота по числу переходов через ноль во второй половине (после переходного режима)
    const zc = (a: Float32Array) => { let n = 0; for (let i = 1; i < a.length; i++) if (a[i - 1] < 0 && a[i] >= 0) n++; return n; };
    const tail = out.slice(24000);
    const hz = zc(tail) / (tail.length / SR);
    expect(hz).toBeGreaterThan(540);
    expect(hz).toBeLessThan(660);
  });

  it("переход «шифтер → без сдвига» плавный и заканчивается прямым сигналом", () => {
    const run = makeProcessor();
    let pos = 0;
    for (let b = 0; b < 200; b++, pos += 128) run(sine(300, pos, 128), 1.5);
    let last = 0, maxJump = 0;
    for (let b = 0; b < 40; b++, pos += 128) {
      const inp = sine(300, pos, 128);
      const out = run(inp, 1);
      for (let i = 0; i < 128; i++) { maxJump = Math.max(maxJump, Math.abs(out[i] - last)); last = out[i]; }
      if (b >= 10) for (let i = 0; i < 128; i++) expect(out[i]).toBe(inp[i]);
    }
    expect(maxJump).toBeLessThan(0.1);
  });
});
