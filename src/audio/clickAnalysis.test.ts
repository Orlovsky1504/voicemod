import { describe, expect, it } from "vitest";
import { analyzeClicks, type ClickEvent } from "./clickProfile";
import { SR, addAt, keyClick, rng } from "./clickGate.testutil";

/** Нажатия с задержкой микрофона `lagMs`; отпускания через `upMs` беззвучны (мягкие клавиши). */
function tapsWithSilentReleases(count: number, lagMs: number, upMs: number) {
  const x = new Float32Array(SR * (count * 0.6 + 1));
  const r = rng(11);
  for (let i = 0; i < x.length; i++) x[i] = r() * 0.0002;
  const events: ClickEvent[] = [];
  for (let n = 0; n < count; n++) {
    const down = Math.round((0.5 + n * 0.6) * SR);
    addAt(x, keyClick(20 + n), down + Math.round((lagMs / 1000) * SR));
    events.push({ kind: "key", index: down }, { kind: "key", index: down + Math.round((upMs / 1000) * SR) });
  }
  return { x, events };
}

describe("анализ записи: один звук на два события", () => {
  it("тихое отпускание не выбрасывает слышное нажатие", () => {
    const { x, events } = tapsWithSilentReleases(10, 120, 90);
    const a = analyzeClicks(x, SR, events);
    expect(a.accepted.key).toBe(10);
    expect(a.profiles.key?.count).toBe(10);
    expect(a.rejected.overlap).toBe(0);
    expect(a.rejected.quiet).toBe(10); // отпускания без своего звука
  });
});

describe("анализ записи: звуки не от нажатий", () => {
  /** Одинаковые щелчки раз в 0,5 с, а «клавиши» нажимают в своём ритме. */
  function unrelated() {
    const x = new Float32Array(SR * 9);
    const r = rng(5);
    for (let i = 0; i < x.length; i++) x[i] = r() * 0.0002;
    for (let t = 0.4; t < 8.5; t += 0.5) addAt(x, keyClick(3), Math.round(t * SR));
    const events: ClickEvent[] = Array.from({ length: 20 }, (_, n) => ({ kind: "key" as const, index: Math.round((0.5 + n * 0.37) * SR) }));
    return { x, events };
  }

  it("периодический посторонний звук не становится «образцом клавиатуры»", () => {
    const { x, events } = unrelated();
    const a = analyzeClicks(x, SR, events);
    expect(a.accepted.key).toBeGreaterThanOrEqual(5);
    expect(a.offBeat.key).toBe(true);
    expect(a.profiles.key).toBeNull();
  });

  it("постоянная задержка микрофона — это всё ещё нажатия", () => {
    for (const lag of [0, 60, 200]) {
      const { x, events } = tapsWithSilentReleases(10, lag, 90);
      const a = analyzeClicks(x, SR, events);
      expect(a.offBeat.key).toBe(false);
      expect(a.profiles.key?.count).toBe(10);
    }
  });
});

describe("анализ записи: быстрый набор с задержкой микрофона", () => {
  it("беззвучное отпускание, «нашедшее» следующее нажатие, не делает запись посторонней", () => {
    const x = new Float32Array(SR * 8);
    const r = rng(9);
    for (let i = 0; i < x.length; i++) x[i] = r() * 0.0002;
    const events: ClickEvent[] = [];
    let t = 0.4;
    for (let n = 0; n < 16; n++) {
      const hold = 0.07 + r() * 0.05;
      addAt(x, keyClick(40 + n), Math.round((t + 0.04) * SR));
      events.push({ kind: "key", index: Math.round(t * SR) }, { kind: "key", index: Math.round((t + hold) * SR) });
      t += hold + 0.05 + r() * 0.12;
    }
    const a = analyzeClicks(x, SR, events);
    expect(a.offBeat.key).toBe(false);
    expect(a.profiles.key).not.toBeNull();
  });
});
