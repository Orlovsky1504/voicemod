import { describe, expect, it } from "vitest";
import { DEFAULT_PARAMS, PRESETS, matchPreset } from "./presets";

describe("отметка пресета соответствует ползункам", () => {
  it("каждый пресет узнаётся, громкость на это не влияет", () => {
    for (const p of PRESETS) expect(matchPreset({ ...DEFAULT_PARAMS, ...p.params, outGain: -6 }, p.id)).toBe(p.id);
  });
  it("вернули ползунок как было — это снова «Оригинал», а не «свои настройки»", () => {
    expect(matchPreset({ ...DEFAULT_PARAMS })).toBe("original");
  });
  it("изменённые значения — свои настройки", () => {
    expect(matchPreset({ ...DEFAULT_PARAMS, pitch: 0.5 }, "original")).toBeNull();
  });
});

describe("неслышимые настройки не делают пресет «своими настройками»", () => {
  it("подвинули задержку эха при нулевом миксе — это всё ещё «Оригинал»", () => {
    expect(matchPreset({ ...DEFAULT_PARAMS, echoTime: 0.6, echoFeedback: 0.8, robotFreq: 200, reverbSize: 3 })).toBe("original");
  });
  it("при поднятом миксе те же значения слышны", () => {
    expect(matchPreset({ ...DEFAULT_PARAMS, echoTime: 0.6, echoMix: 0.1 })).toBeNull();
  });
});
