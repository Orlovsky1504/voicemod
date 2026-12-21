import { describe, expect, it } from "vitest";
import { sanitizeParams, sanitizeSaved } from "./sanitize";
import { DEFAULT_PARAMS } from "./presets";

describe("Валидация localStorage", () => {
  it("params: NaN/строки/выход за диапазон", () => {
    const p = sanitizeParams({ pitch: "abc", robot: 5, echoTime: -1, echoFeedback: Infinity, reverbSize: null, outGain: "7" });
    expect(p.pitch).toBe(DEFAULT_PARAMS.pitch);
    expect(p.robot).toBe(1);
    expect(p.echoTime).toBe(0.05);
    expect(p.echoFeedback).toBe(DEFAULT_PARAMS.echoFeedback);
    expect(p.reverbSize).toBe(DEFAULT_PARAMS.reverbSize);
    expect(p.outGain).toBe(7);
  });

  it("saved: полный мусор → значения по умолчанию", () => {
    const s = sanitizeSaved({ presetId: "nope", inputGain: 1e9, external: "x", __proto__: { x: 1 } });
    expect(s.presetId).toBeNull();
    expect(s.inputGain).toBe(24);
    expect(s.external).toEqual([]);
    expect(sanitizeSaved(undefined).presetId).toBe("original");
    expect(sanitizeSaved(42).virtualOnly).toBe(true);
  });

  it("saved: настройки «после обработки» валидируются", () => {
    const s = sanitizeSaved({ postCaptureOn: "yes", postCaptureId: 42, monitorPost: 1 });
    expect(s.postCaptureOn).toBe(false);
    expect(s.postCaptureId).toBe("");
    expect(s.monitorPost).toBe(false);
  });

  it("saved: подавитель щелчков — мусор отбрасывается, корректный профиль сохраняется", () => {
    expect(sanitizeSaved({ clickGate: "x" }).clickGate.enabled).toBe(false);
    expect(sanitizeSaved({}).clickGate.profiles).toEqual({ key: null, mouse: null });
    const bands = Array.from({ length: 64 }, (_, i) => (i > 5 && i < 30 ? 1 : 0));
    const s = sanitizeSaved({ clickGate: { enabled: true, strength: 0.3, sensitivity: 2, profiles: { key: { bands, decayMs: 25, count: 12, consistency: 0.9 }, mouse: { bands: [1] } } } });
    expect(s.clickGate.enabled).toBe(true);
    expect(s.clickGate.strength).toBe(0.3);
    expect(s.clickGate.sensitivity).toBe(1);
    expect(s.clickGate.profiles.key?.count).toBe(12);
    expect(s.clickGate.profiles.mouse).toBeNull();
  });

  it("не осталось полей профиля APO", () => {
    const s = sanitizeSaved({ eq: { bands: [] }, apoDevice: "x" }) as unknown as Record<string, unknown>;
    expect(s.eq).toBeUndefined();
    expect(s.apoDevice).toBeUndefined();
  });
});

describe("пресет SCP-049 по рации", () => {
  it("есть в списке, параметры радио в допустимых пределах", async () => {
    const { PRESETS } = await import("./presets");
    const p = PRESETS.find((x) => x.id === "scp049");
    expect(p).toBeDefined();
    const s = sanitizeParams({ ...DEFAULT_PARAMS, ...p!.params });
    expect(s.radio).toBe(1);
    expect(s.radioNoise).toBeGreaterThan(0);
    expect(s.pitch).toBeLessThan(0);
  });
  it("старые сохранения без радио получают 0, мусор отбрасывается", () => {
    expect(sanitizeParams({ pitch: 2 }).radio).toBe(0);
    expect(sanitizeParams({ radio: 9, radioNoise: "x" })).toMatchObject({ radio: 1, radioNoise: 0 });
  });
});
