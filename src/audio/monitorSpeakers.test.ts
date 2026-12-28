import { describe, expect, it } from "vitest";
import { monitorSpeakerHint } from "./virtualMic";

const out = (deviceId: string, label: string) => ({ deviceId, label });

describe("прослушивание в колонки", () => {
  it("предупреждает о динамиках — выбранных и по умолчанию", () => {
    const list = [out("default", "Default - Динамики (Realtek)"), out("spk", "Speakers (USB Audio Device)")];
    expect(monitorSpeakerHint(list, "")).toContain("«Динамики (Realtek)»");
    expect(monitorSpeakerHint(list, "default")).toContain("«Динамики (Realtek)»");
    expect(monitorSpeakerHint(list, "spk")).toContain("Speakers (USB Audio Device)");
  });

  it("молчит о наушниках и гарнитурах, даже если в названии есть «динамики»", () => {
    for (const label of ["Наушники (Realtek)", "Динамики (USB Gaming Headset)", "Speakers (WH-1000XM4 Headphones)", "Динамики (Гарнитура Logitech)"]) {
      expect(monitorSpeakerHint([out("x", label)], "x")).toBe("");
    }
  });

  it("молчит, когда устройство неизвестно или это виртуальный кабель", () => {
    expect(monitorSpeakerHint([], "")).toBe("");
    expect(monitorSpeakerHint([out("x", "")], "x")).toBe("");
    expect(monitorSpeakerHint([out("spk", "Динамики")], "gone")).toBe("");
    expect(monitorSpeakerHint([out("c", "Speakers (VB-Audio Virtual Cable)")], "c")).toBe("");
  });
});
