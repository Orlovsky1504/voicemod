import { describe, expect, it } from "vitest";
import { OVERLOAD_WINDOW_MS, createOverloadWatch } from "./overload";

describe("перегрузка микрофона", () => {
  it("одиночный хлопок и обычная речь — не перегрузка", () => {
    const w = createOverloadWatch();
    expect(w.push(0.9, 0)).toBe(false);
    for (let t = 200; t < 4000; t += 200) expect(w.push(0.1, t)).toBe(false);
  });

  it("постоянно громкий сигнал замечается, а после затихания предупреждение уходит", () => {
    const w = createOverloadWatch();
    w.push(0.5, 0);
    w.push(0.5, 200);
    expect(w.push(0.5, 400)).toBe(true);
    expect(w.push(0.05, 2000)).toBe(true);
    expect(w.push(0.05, 400 + OVERLOAD_WINDOW_MS)).toBe(false);
  });
});
