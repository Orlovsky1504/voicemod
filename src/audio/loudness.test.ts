import { describe, expect, it } from "vitest";
import { LOUDNESS_REF, distortionMakeup, ringMakeup } from "./loudness";
import { makeDistortionCurve } from "./engine";

/** Как WaveShaper: линейная интерполяция по кривой на −1…+1. */
function shape(curve: Float32Array, x: number) {
  const pos = ((x + 1) / 2) * (curve.length - 1);
  const i = Math.floor(pos);
  return curve[i] + (curve[Math.min(i + 1, curve.length - 1)] - curve[i]) * (pos - i);
}
const quietGainDb = (a: number) => 20 * Math.log10(shape(makeDistortionCurve(a), 0.01) / 0.01);

describe("громкость эффектов", () => {
  it("искажение не меняет громкость на уровне голоса", () => {
    for (const a of [0.12, 0.25, 0.45, 1]) {
      expect(shape(makeDistortionCurve(a), LOUDNESS_REF)).toBeCloseTo(LOUDNESS_REF, 3);
    }
  });

  it("тихий фон растёт намного меньше прежнего (было 19 дБ у «Монстра» и 32 дБ на максимуме)", () => {
    expect(quietGainDb(0.45)).toBeLessThan(9);
    expect(quietGainDb(1)).toBeLessThan(16.5);
  });

  it("кольцевая модуляция сохраняет среднюю мощность", () => {
    for (const r of [0, 0.25, 0.9, 1]) {
      let inP = 0;
      let outP = 0;
      for (let i = 0; i < 48000; i++) {
        const x = Math.sin((2 * Math.PI * 220 * i) / 48000);
        const y = (x * (1 - r) + x * Math.sin((2 * Math.PI * 55 * i) / 48000) * r) * ringMakeup(r);
        inP += x * x;
        outP += y * y;
      }
      expect(10 * Math.log10(outP / inP)).toBeCloseTo(0, 1);
    }
  });

  it("без эффектов множители равны единице", () => {
    expect(distortionMakeup(0)).toBe(1);
    expect(ringMakeup(0)).toBe(1);
  });
});
