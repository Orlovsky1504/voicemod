import { describe, expect, it } from "vitest";
import { makeLimiterCurve } from "./engine";

/** Применяет кривую WaveShaper к входу x (−1…+1) с линейной интерполяцией, как браузер. */
function shape(c: Float32Array, x: number) {
  const v = ((Math.max(-1, Math.min(1, x)) + 1) / 2) * (c.length - 1);
  const i = Math.min(c.length - 2, Math.floor(v));
  return c[i] + (c[i + 1] - c[i]) * (v - i);
}

describe("мягкий ограничитель без задержки", () => {
  const c = makeLimiterCurve();
  it("ниже порога (−2 дБ) сигнал не меняется", () => {
    for (const x of [0, 0.1, -0.3, 0.5, -0.7, 0.79]) expect(shape(c, x)).toBeCloseTo(x, 3);
  });
  it("выше порога прижимается, но не превышает 1.0", () => {
    for (const x of [0.85, 0.95, 1, -0.95, -1]) {
      const y = shape(c, x);
      expect(Math.abs(y)).toBeLessThanOrEqual(1);
      expect(Math.abs(y)).toBeLessThanOrEqual(Math.abs(x) + 1e-6);
    }
  });
  it("монотонна и симметрична", () => {
    for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThanOrEqual(c[i - 1]);
    for (let i = 0; i < c.length; i++) expect(c[i]).toBeCloseTo(-c[c.length - 1 - i], 6);
  });
});
