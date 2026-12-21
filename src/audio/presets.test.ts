import { describe, expect, it } from "vitest";
import { DEFAULT_PARAMS, PRESETS, VoiceParams } from "./presets";
import { PARAM_RANGES, sanitizeParams, sanitizeSaved } from "./sanitize";

describe("Пресеты голоса", () => {
  it("идентификаторы уникальны", () => {
    const ids = PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("каждый параметр каждого пресета известен и укладывается в допустимый диапазон", () => {
    for (const p of PRESETS) {
      for (const [key, value] of Object.entries(p.params)) {
        expect(key in PARAM_RANGES, `${p.id}: неизвестный параметр ${key}`).toBe(true);
        const [min, max] = PARAM_RANGES[key as keyof VoiceParams];
        expect(value, `${p.id}.${key}`).toBeGreaterThanOrEqual(min);
        expect(value, `${p.id}.${key}`).toBeLessThanOrEqual(max);
      }
    }
  });

  it("пресет не меняется при проверке (ничего не обрезается молча)", () => {
    for (const p of PRESETS) {
      const full = { ...DEFAULT_PARAMS, ...p.params };
      expect(sanitizeParams(full), p.id).toEqual(full);
    }
  });

  it("у всех параметров по умолчанию есть диапазон и значение внутри него", () => {
    for (const key of Object.keys(DEFAULT_PARAMS) as (keyof VoiceParams)[]) {
      const [min, max] = PARAM_RANGES[key];
      expect(DEFAULT_PARAMS[key], key).toBeGreaterThanOrEqual(min);
      expect(DEFAULT_PARAMS[key], key).toBeLessThanOrEqual(max);
    }
    expect(Object.keys(PARAM_RANGES).sort()).toEqual(Object.keys(DEFAULT_PARAMS).sort());
  });

  it("SCP-049 по рации: низкий голос, полоса рации и шум эфира", () => {
    const p = PRESETS.find((x) => x.id === "scp049");
    expect(p).toBeDefined();
    expect(p!.params.pitch).toBeLessThan(0);
    expect(p!.params.radioBand).toBe(1);
    expect(p!.params.radioNoise).toBeGreaterThan(0);
  });

  it("остальные пресеты рацию и шум эфира не включают", () => {
    for (const p of PRESETS.filter((x) => x.id !== "scp049")) {
      expect(p.params.radioBand ?? 0, p.id).toBe(0);
      expect(p.params.radioNoise ?? 0, p.id).toBe(0);
    }
  });

  it("сохранение от старой версии (без параметров рации) читается, рация выключена", () => {
    const s = sanitizeSaved({ presetId: "radio", params: { pitch: 2, distortion: 0.25 } });
    expect(s.params.pitch).toBe(2);
    expect(s.params.radioBand).toBe(0);
    expect(s.params.radioNoise).toBe(0);
  });

  it("мусор в параметрах рации заменяется значениями по умолчанию или обрезается", () => {
    const p = sanitizeParams({ radioBand: "x", radioNoise: 9 });
    expect(p.radioBand).toBe(0);
    expect(p.radioNoise).toBe(1);
    expect(sanitizeParams({ radioBand: NaN, radioNoise: -Infinity })).toMatchObject({ radioBand: 0, radioNoise: 0 });
  });

  it("сохранённый пресет scp049 распознаётся", () => {
    expect(sanitizeSaved({ presetId: "scp049" }).presetId).toBe("scp049");
  });
});
