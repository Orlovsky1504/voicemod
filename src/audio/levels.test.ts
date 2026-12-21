import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceEngine } from "./engine";

/** Анализатор-заглушка: считает, сколько раз из него читали окно, и отдаёт постоянный сигнал. */
function fakeAnalyser(value: number) {
  const a = {
    fftSize: 2048,
    reads: 0,
    getFloatTimeDomainData(buf: Float32Array) {
      a.reads++;
      buf.fill(value);
    },
  };
  return a;
}

function engineWith(input: number, output: number) {
  const e = new VoiceEngine();
  const inA = fakeAnalyser(input);
  const outA = fakeAnalyser(output);
  const priv = e as unknown as Record<string, unknown>;
  priv.running = true;
  priv.inAnalyser = inA;
  priv.outAnalyser = outA;
  return { e, inA, outA };
}

describe("VoiceEngine.getLevels", () => {
  afterEach(() => vi.useRealTimers());

  it("считает RMS входа и выхода", () => {
    const { e } = engineWith(0.5, 0.25);
    const l = e.getLevels();
    expect(l.input).toBeCloseTo(0.5, 5);
    expect(l.output).toBeCloseTo(0.25, 5);
    expect(l.post).toBe(0);
  });

  it("несколько индикаторов в одном кадре читают анализаторы один раз", () => {
    const { e, inA, outA } = engineWith(0.1, 0.1);
    // три индикатора за кадр (вход, выход, панель «после кабеля»), как в интерфейсе
    const a = e.getLevels();
    const b = e.getLevels();
    const c = e.getLevels();
    expect(inA.reads).toBe(1);
    expect(outA.reads).toBe(1);
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it("в следующем кадре значения обновляются", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const { e, inA } = engineWith(0.1, 0.1);
    e.getLevels();
    vi.setSystemTime(1033);
    vi.spyOn(performance, "now").mockReturnValue(1033);
    e.getLevels();
    expect(inA.reads).toBe(2);
  });

  it("у остановленного движка нули, а после запуска срез не «залипает» от прошлого сеанса", () => {
    const { e, inA } = engineWith(0.3, 0.3);
    e.getLevels();
    (e as unknown as { running: boolean }).running = false;
    expect(e.getLevels()).toEqual({ input: 0, output: 0, post: 0 });
    (e as unknown as { running: boolean }).running = true;
    e.getLevels();
    expect(inA.reads).toBe(2);
  });
});
