import { describe, expect, it } from "vitest";
import { LIMITER_RANGE, makeLimiterCurve } from "./engine";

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

describe("ограничитель с запасом по входу (громче 0 дБFS)", () => {
  const c = makeLimiterCurve(0.8, 4097, LIMITER_RANGE);
  /** Как в движке: перед WaveShaper стоит гейн 1/LIMITER_RANGE. */
  const run = (x: number) => shape(c, x / LIMITER_RANGE);

  it("обычный уровень (ниже порога) не меняется", () => {
    for (const x of [0, 0.05, -0.3, 0.5, -0.7, 0.79]) expect(run(x)).toBeCloseTo(x, 3);
  });
  it("перегруз прижимается мягко: чем громче вход, тем чуть громче выход, и никогда не выше 1.0", () => {
    // раньше всё громче 1.0 срезалось на одном и том же уровне 0,952 — выход перестал зависеть от входа
    const ys = [1.0, 1.2, 1.5, 2].map(run); // tanh-колено насыщается к ≈ 2,0 (ещё громче — уже ровно 1.0)
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]);
    for (const y of ys) expect(y).toBeLessThanOrEqual(1);
    expect(run(1.5)).toBeGreaterThan(0.97); // старый жёсткий срез держал 0,952
  });
  it("за краем кривой выход остаётся в пределах ±1", () => {
    for (const x of [4, 8, 100, -4, -100]) expect(Math.abs(run(x))).toBeLessThanOrEqual(1);
  });
  it("монотонна и симметрична", () => {
    for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThanOrEqual(c[i - 1]);
    for (let i = 0; i < c.length; i++) expect(c[i]).toBeCloseTo(-c[c.length - 1 - i], 6);
  });
});
