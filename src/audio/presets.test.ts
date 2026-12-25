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

  it("SCP-049 — голос персонажа: ниже тоном, лёгкая хрипота, без шума эфира и без полной рации", () => {
    const p = PRESETS.find((x) => x.id === "scp049");
    expect(p).toBeDefined();
    expect(p!.params.pitch).toBeLessThan(0);
    expect(p!.params.distortion ?? 0).toBeGreaterThan(0);
    expect(p!.params.radioNoise ?? 0).toBe(0);
    expect(p!.params.radioBand ?? 0).toBeLessThan(0.5);
  });

  it("мем «415 база, ответьте» — отдельный пресет: низкий голос, полная рация и шум эфира", () => {
    const p = PRESETS.find((x) => x.id === "meme415");
    expect(p).toBeDefined();
    expect(p!.params.pitch).toBeLessThan(0);
    expect(p!.params.radioBand).toBe(1);
    expect(p!.params.radioNoise).toBeGreaterThan(0);
    expect(PRESETS.find((x) => x.id === "scp049")!.params).not.toEqual(p!.params);
  });

  it("пресет «Рация» действительно включает фильтр рации и лёгкий шум эфира (а не только искажение)", () => {
    const p = PRESETS.find((x) => x.id === "radio");
    expect(p).toBeDefined();
    expect(p!.params.radioBand).toBe(1);
    expect(p!.params.radioNoise ?? 0).toBeGreaterThan(0);
    expect(p!.params.radioNoise ?? 0).toBeLessThan(PRESETS.find((x) => x.id === "meme415")!.params.radioNoise!);
  });

  it("остальные пресеты шум эфира и полную рацию не включают", () => {
    for (const p of PRESETS.filter((x) => !["meme415", "scp049", "radio"].includes(x.id))) {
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

  it("сохранённые пресеты scp049 и meme415 распознаются", () => {
    expect(sanitizeSaved({ presetId: "scp049" }).presetId).toBe("scp049");
    expect(sanitizeSaved({ presetId: "meme415" }).presetId).toBe("meme415");
  });

  it("миграция с v1.12.0: прежний «SCP-049 по рации» (полная рация) становится мемом 415", () => {
    const old = { pitch: -3.5, distortion: 0.3, radioBand: 1, radioNoise: 0.5, reverbMix: 0.1, reverbSize: 0.5 };
    const s = sanitizeSaved({ presetId: "scp049", params: old });
    expect(s.presetId).toBe("meme415");
    expect(s.params).toMatchObject(old); // звук не меняется
    // новый SCP-049 с его параметрами остаётся собой
    const fresh = PRESETS.find((x) => x.id === "scp049")!.params;
    expect(sanitizeSaved({ presetId: "scp049", params: fresh }).presetId).toBe("scp049");
  });
});

describe("подпись пресета после загрузки настроек", () => {
  it("прежние значения под старым названием пресета не выдаются за него (звук не меняется)", () => {
    const s = sanitizeSaved({ presetId: "scp049", params: { pitch: -3, distortion: 0.3 } });
    expect(s.presetId).toBeNull();
    expect(s.params.pitch).toBe(-3);
  });

  it("громкость в пресет не входит", () => {
    const deep = PRESETS.find((p) => p.id === "deep")!.params;
    expect(sanitizeSaved({ presetId: "deep", params: { ...DEFAULT_PARAMS, ...deep, outGain: -6 } }).presetId).toBe("deep");
  });
});
