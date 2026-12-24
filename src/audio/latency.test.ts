import { describe, expect, it } from "vitest";
import { BROWSER_CAPTURE_FALLBACK_MS, LatencyInfo, NATIVE_CAPTURE_BLOCK_MS, computeLatency, describeLatency } from "./latency";

const base = { baseMs: 10, outputMs: 0, captureMode: "native" as const, queueMs: null, trackMs: 0, pitchMs: 0, gateMs: 0, queueFallbackMs: 10 };

describe("индикатор задержки", () => {
  it("Windows-захват: блок WASAPI (≈5 мс) + ИЗМЕРЕННАЯ очередь приёмника, а не константа", () => {
    const calm = computeLatency({ ...base, queueMs: 7 });
    const loaded = computeLatency({ ...base, queueMs: 25 });
    expect(calm.parts.queue).toBe(7);
    expect(loaded.parts.queue).toBe(25);
    expect(loaded.total - calm.total).toBe(18); // нагруженный ПК теперь виден в индикаторе
    expect(calm.parts.capture).toBe(NATIVE_CAPTURE_BLOCK_MS);
  });

  it("пока приёмник не прислал отчёт — берётся его стартовый запас", () => {
    expect(computeLatency({ ...base, queueMs: null }).parts.queue).toBe(10);
  });

  it("браузерный захват: задержка трека от браузера, иначе 10 мс; очереди приёмника нет", () => {
    const a = computeLatency({ ...base, captureMode: "browser", trackMs: 21 });
    const b = computeLatency({ ...base, captureMode: "browser", trackMs: 0 });
    expect(a.parts.capture).toBe(21);
    expect(a.parts.queue).toBe(0);
    expect(b.parts.capture).toBe(BROWSER_CAPTURE_FALLBACK_MS);
  });

  it("задержка вывода (outputLatency) входит в итог; если не сообщена — это видно", () => {
    const known = computeLatency({ ...base, outputMs: 18 });
    const unknown = computeLatency({ ...base, outputMs: 0 });
    expect(known.total - unknown.total).toBe(18);
    expect(known.outputKnown).toBe(true);
    expect(unknown.outputKnown).toBe(false);
  });

  it("все части складываются в итог; искажение задержки не добавляет", () => {
    const l = computeLatency({ ...base, queueMs: 7, pitchMs: 10, gateMs: 10.7, outputMs: 12 });
    expect(l.total).toBe(Math.round(5 + 7 + 10 + 10.7 + 10 + 12));
    expect(Object.keys(l.parts)).not.toContain("shaper");
  });

  it("при известном периоде захвата берётся половина периода, а не 5 мс", () => {
    expect(computeLatency({ ...base, blockMs: 128 / 48 }).parts.capture).toBeCloseTo(1.333, 2);
    expect(computeLatency({ ...base, blockMs: 0 }).parts.capture).toBe(NATIVE_CAPTURE_BLOCK_MS);
  });

  it("подсказка перечисляет части и предупреждает об обрывах и о неизвестном выводе", () => {
    const l: LatencyInfo = { ...computeLatency({ ...base, queueMs: 7 }), underruns: 3 };
    const t = describeLatency(l);
    expect(t).toContain("очередь приёмника: 7 мс");
    expect(t).toContain("обрывов очереди с запуска: 3");
    expect(t).toContain("вывода системой не сообщена");
    expect(t).not.toContain("смена тона");
  });
});
