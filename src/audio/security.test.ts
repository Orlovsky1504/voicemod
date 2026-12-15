import { describe, expect, it } from "vitest";
import {
  MAX_BANDS,
  exportApoGraphic,
  exportApoParametric,
  flatTenBand,
  importApo,
  EqState,
} from "./eq";
import { sanitizeEq, sanitizeParams, sanitizeSaved } from "./sanitize";
import { cleanApoValue } from "@/utils/safe";
import { DEFAULT_PARAMS } from "./presets";

const flat = (): EqState => ({ preamp: 0, autoPreamp: true, bands: flatTenBand() });

describe("APO export: защита от инъекции директив", () => {
  it("удаляет переводы строк из Device:", () => {
    const evil = "CABLE Output\nInclude: C:\\evil.txt\r\nVSTPlugin: Library x.dll";
    const out = exportApoParametric(flat(), { deviceName: evil });
    const lines = out.split("\n");
    expect(lines.filter((l) => /^Include:/i.test(l))).toHaveLength(0);
    expect(lines.filter((l) => /^VSTPlugin:/i.test(l))).toHaveLength(0);
    expect(lines.filter((l) => l.startsWith("Device:"))).toHaveLength(1);
  });

  it("то же для GraphicEQ и Unicode-разделителей строк", () => {
    const out = exportApoGraphic(flat(), { deviceName: "A\u2028Include: x.txt\u2029B\u0085C" });
    expect(out.split("\n").some((l) => /^Include:/i.test(l))).toBe(false);
  });

  it("cleanApoValue ограничивает длину и типы", () => {
    expect(cleanApoValue("x".repeat(1000)).length).toBe(128);
    expect(cleanApoValue(123 as unknown)).toBe("");
    expect(cleanApoValue("  a \t b  ")).toBe("a b");
  });
});

describe("APO import: устойчивость к мусору", () => {
  it("поддерживает Preamp со знаком + и запятой", () => {
    expect(importApo("Preamp: +3,5 dB\nFilter 1: ON PK Fc 100 Hz Gain 1 dB Q 1").eq.preamp).toBe(3.5);
  });

  it("не пропускает NaN/Infinity", () => {
    const r = importApo("Preamp: ... dB\nFilter 1: ON PK Fc 1e999 Hz Gain 99999 dB Q 0");
    for (const b of r.eq.bands) {
      expect(Number.isFinite(b.freq)).toBe(true);
      expect(Number.isFinite(b.gain)).toBe(true);
      expect(Number.isFinite(b.q)).toBe(true);
      expect(b.gain).toBeLessThanOrEqual(24);
      expect(b.q).toBeGreaterThanOrEqual(0.1);
    }
    expect(Number.isFinite(r.eq.preamp)).toBe(true);
  });

  it("ограничивает число полос", () => {
    const text = Array.from({ length: 200 }, (_, i) => `Filter ${i}: ON PK Fc ${100 + i} Hz Gain 1 dB Q 1`).join("\n");
    expect(importApo(text).eq.bands.length).toBeLessThanOrEqual(MAX_BANDS);
  });

  it("GraphicEQ: несортированные/нулевые частоты не дают NaN", () => {
    const r = importApo("GraphicEQ: 1000 3; 0 5; 100 -2; 100 4; 16000 0; -5 1");
    expect(r.eq.bands.length).toBe(15);
    for (const b of r.eq.bands) expect(Number.isFinite(b.gain)).toBe(true);
  });

  it("не зависает на длинных строках (ReDoS)", () => {
    const evil = "Filter 1: ON " + " ".repeat(100_000) + "x";
    const t = Date.now();
    importApo(evil);
    importApo(("Filter 1: ON " + "A ".repeat(50_000) + "\n").repeat(20));
    expect(Date.now() - t).toBeLessThan(1500);
  });

  it("обрезает огромные файлы", () => {
    const t = Date.now();
    const r = importApo("Preamp: 1 dB\n".repeat(2_000_000));
    expect(Date.now() - t).toBeLessThan(2000);
    expect(r.warnings.length).toBeGreaterThan(0);
  });
});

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

  it("eq: неверная структура не роняет приложение", () => {
    for (const bad of [null, 1, "x", [], { bands: "no" }, { bands: [null, 1, "a", { type: "EVIL", freq: "NaN" }] }]) {
      const eq = sanitizeEq(bad);
      expect(Array.isArray(eq.bands)).toBe(true);
      for (const b of eq.bands) {
        expect(["PK", "LSC", "HSC", "LP", "HP", "NO"]).toContain(b.type);
        expect(Number.isFinite(b.freq)).toBe(true);
      }
    }
  });

  it("saved: полный мусор → значения по умолчанию", () => {
    const s = sanitizeSaved({ apoMode: "off", apoDevice: "a\nInclude: b", presetId: "nope", inputGain: 1e9, __proto__: { x: 1 } });
    expect(s.apoMode).toBe("after");
    expect(s.apoDevice).not.toContain("\n");
    expect(s.presetId).toBeNull();
    expect(s.inputGain).toBe(24);
    expect(sanitizeSaved(undefined).presetId).toBe("original");
  });
});

describe("APO: диагностика и тестовый профиль", () => {
  it("тестовый профиль не пропускает инъекцию через Device:", async () => {
    const { buildApoTestProfile } = await import("./apo");
    const out = buildApoTestProfile("CABLE Output\nInclude: evil.txt");
    expect(out.split("\n").some((l) => /^Include:/i.test(l))).toBe(false);
    expect(out).toContain("Preamp: -20 dB");
  });

  it("тестовый профиль ограничивает преамп", async () => {
    const { buildApoTestProfile } = await import("./apo");
    expect(buildApoTestProfile("", -999)).toContain("Preamp: -40 dB");
    expect(buildApoTestProfile("", NaN)).toContain("Preamp: -20 dB");
    expect(buildApoTestProfile("")).not.toContain("Device:");
  });

  it("apoVerdict различает «применяется», «обход», «нет сигнала», «тишина»", async () => {
    const { apoVerdict } = await import("./apo");
    expect(apoVerdict(-30, -50).state).toBe("applied");
    expect(apoVerdict(-30, -30.2).state).toBe("bypassed");
    expect(apoVerdict(-30, -Infinity).state).toBe("nosignal");
    expect(apoVerdict(-Infinity, -Infinity).state).toBe("silent");
  });

  it("findApoReturn находит CABLE Output", async () => {
    const { findApoReturn } = await import("./apo");
    const list = [{ label: "Микрофон (USB)" }, { label: "CABLE Output (VB-Audio Virtual Cable)" }];
    expect(findApoReturn(list)?.label).toMatch(/CABLE Output/);
    expect(findApoReturn([{ label: "Mic" }])).toBeUndefined();
  });

  it("сохранённые настройки захвата APO валидируются", () => {
    const s = sanitizeSaved({ apoReturnOn: "yes", apoReturnId: 42, monitorPost: 1 });
    expect(s.apoReturnOn).toBe(false);
    expect(s.apoReturnId).toBe("");
    expect(s.monitorPost).toBe(false);
  });
});
