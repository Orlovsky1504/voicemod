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
