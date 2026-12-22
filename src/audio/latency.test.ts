import { describe, expect, it } from "vitest";
import { BROWSER_CAPTURE_FALLBACK_MS, LatencyInfo, NATIVE_CAPTURE_BLOCK_MS, computeLatency, describeLatency, shaperLatencyMs, shaperOversample } from "./latency";

const base = { baseMs: 10, outputMs: 0, captureMode: "native" as const, queueMs: null, trackMs: 0, pitchMs: 0, gateMs: 0, shaperMs: 0, queueFallbackMs: 10 };

describe("шейпер искажения: скрытая задержка передискретизации", () => {
  it("Chromium даёт 4 мс на 4x и 2,67 мс на 2x при 48 кГц, 0 без передискретизации (измерено в OfflineAudioContext)", () => {
    expect(shaperLatencyMs("none", 48000)).toBe(0);
    expect(shaperLatencyMs("2x", 48000)).toBeCloseTo(2.667, 2);
    expect(shaperLatencyMs("4x", 48000)).toBeCloseTo(4, 5);
    expect(shaperLatencyMs("4x", 0)).toBe(0);
  });
  it("без искажения — «none» (0 мс), с искажением — «4x»", () => {
    expect(shaperOversample(0)).toBe("none");
    expect(shaperOversample(0.0005)).toBe("none");
    expect(shaperOversample(0.12)).toBe("4x");
    expect(shaperOversample(1)).toBe("4x");
  });
});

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

  it("скрытая задержка шейпера и остальные части складываются в итог", () => {
    const l = computeLatency({ ...base, queueMs: 7, pitchMs: 10, gateMs: 10.7, shaperMs: 4, outputMs: 12 });
    expect(l.total).toBe(Math.round(5 + 7 + 10 + 10.7 + 4 + 10 + 12));
  });

  it("подсказка перечисляет части и предупреждает об обрывах и о неизвестном выводе", () => {
    const l: LatencyInfo = { ...computeLatency({ ...base, queueMs: 7, shaperMs: 4 }), underruns: 3 };
    const t = describeLatency(l);
    expect(t).toContain("очередь приёмника: 7 мс");
    expect(t).toContain("искажение (передискретизация): 4 мс");
    expect(t).toContain("обрывов очереди с запуска: 3");
    expect(t).toContain("вывода системой не сообщена");
    expect(t).not.toContain("смена тона");
  });
});
