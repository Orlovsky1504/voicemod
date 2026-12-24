import { describe, expect, it } from "vitest";
import { COMPARE_MIN_VOICE_TICKS, createLevelComparer } from "./external";

/** Речеподобный уровень: слоги ~4 Гц, фразы с паузами. */
function speech(ms: number, seed: number) {
  const phrase = (ms + seed * 370) % 4200 < 3000 ? 1 : 0.0005;
  const syllable = 0.35 + 0.65 * Math.abs(Math.sin((Math.PI * ms) / 230 + seed) * Math.sin(ms / 710 + seed * 2));
  return 0.1 * phrase * syllable;
}
/** RMS окна анализатора (≈ 43 мс), заканчивающегося в момент ms. */
function rms(ms: number, seed: number, gain = 1) {
  let e = 0;
  for (let k = 0; k < 43; k++) {
    const t = ms - k;
    const v = t < 0 ? 0 : speech(t, seed) * gain;
    e += v * v;
  }
  return Math.sqrt(e / 43);
}

describe("сравнение уровней «выход» и «после кабеля»", () => {
  it("без внешней обработки отставание кабеля не выдаётся за разницу уровней", () => {
    for (const lag of [20, 80, 150, 250]) {
      for (let seed = 0; seed < 12; seed++) {
        const c = createLevelComparer();
        for (let i = 1; i <= 300; i++) {
          c.push(rms(i * 100, seed), rms(i * 100 - lag, seed));
          if (i % 5 === 0) expect(c.verdict().state, `lag ${lag}, seed ${seed}, tick ${i}: ${c.verdict().deltaDb}`).not.toBe("level");
        }
      }
    }
  });

  it("настоящее изменение уровня видно", () => {
    const c = createLevelComparer();
    for (let i = 1; i <= 120; i++) c.push(rms(i * 100, 1), rms(i * 100 - 150, 1, 0.5));
    const v = c.verdict();
    expect(v.state).toBe("level");
    expect(v.deltaDb).toBeGreaterThan(-7);
    expect(v.deltaDb).toBeLessThan(-5);
  });

  it("пока голоса мало — вывода нет", () => {
    const c = createLevelComparer();
    for (let i = 0; i < COMPARE_MIN_VOICE_TICKS - 1; i++) c.push(0.1, i < 2 ? 0 : 0.1);
    expect(c.verdict().state).toBe("waiting");
  });

  it("тишина, пустой кабель и сброс", () => {
    const c = createLevelComparer();
    expect(c.verdict().state).toBe("silent");
    for (let i = 0; i < 40; i++) c.push(0.1, 0);
    expect(c.verdict().state).toBe("nosignal");
    c.reset();
    expect(c.verdict().state).toBe("silent");
  });
});
