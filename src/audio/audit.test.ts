import { describe, expect, it } from "vitest";
import { findPostCapture } from "./external";
import { isPitchActive, PITCH_BYPASS_EPS } from "./presets";
import { isVirtualLabel, isVirtualOutputId } from "./virtualMic";
import { createSerialQueue } from "@/utils/serial";

const d = (deviceId: string, label: string) => ({ deviceId, label });

describe("распознавание виртуального кабеля: «VAC» только как слово", () => {
  it("находит Virtual Audio Cable и VAC", () => {
    expect(isVirtualLabel("Line 1 (Virtual Audio Cable)")).toBe(true);
    expect(isVirtualLabel("VAC Line 1")).toBe(true);
  });
  it("не принимает за кабель посторонние слова, заканчивающиеся на «vac»", () => {
    expect(isVirtualLabel("Microphone (Evac Pro)")).toBe(false);
    expect(isVirtualLabel("Микрофон (Ocvac)")).toBe(false);
  });
});

describe("прослушивание не должно идти через виртуальный кабель", () => {
  const outs = [
    d("default", "Default - CABLE Input (VB-Audio Virtual Cable)"),
    d("cable", "CABLE Input (VB-Audio Virtual Cable)"),
    d("hp", "Наушники (Realtek Audio)"),
  ];
  it("кабель и алиас «по умолчанию» на кабель — блокируются", () => {
    expect(isVirtualOutputId("cable", outs)).toBe(true);
    expect(isVirtualOutputId("", outs)).toBe(true); // пустой id = системный выход по умолчанию = кабель
    expect(isVirtualOutputId("default", outs)).toBe(true);
  });
  it("реальные наушники — разрешены", () => {
    expect(isVirtualOutputId("hp", outs)).toBe(false);
  });
  it("совпадение с текущим виртуальным микрофоном блокируется, даже если названия ещё не видны", () => {
    expect(isVirtualOutputId("x1", [], "x1")).toBe(true);
    expect(isVirtualOutputId("x2", [], "x1")).toBe(false);
  });
  it("если системный выход по умолчанию — динамики, прослушивание разрешено", () => {
    expect(isVirtualOutputId("", [d("default", "Default - Динамики (Realtek)"), d("cable", "CABLE Input")])).toBe(false);
  });
});

describe("устройство «после обработки»", () => {
  it("предпочитает настоящий CABLE Output алиасу «Default» и не берёт устройства воспроизведения", () => {
    const list = [
      d("default", "Default - CABLE Output (VB-Audio Virtual Cable)"),
      d("mic", "Микрофон (Realtek Audio)"),
      d("co", "CABLE Output (VB-Audio Virtual Cable)"),
    ];
    expect(findPostCapture(list)?.deviceId).toBe("co");
  });
  it("основной кабель лучше дополнительного CABLE-A", () => {
    const list = [d("a", "CABLE-A Output (VB-Audio Cable A)"), d("co", "CABLE Output (VB-Audio Virtual Cable)")];
    expect(findPostCapture(list)?.deviceId).toBe("co");
  });
  it("не выбирает ничего, если подходящих устройств нет", () => {
    expect(findPostCapture([d("mic", "Микрофон"), d("in", "CABLE Input (VB-Audio Virtual Cable)")])).toBeUndefined();
  });
  it("находит выход VoiceMeeter", () => {
    expect(findPostCapture([d("m", "Микрофон"), d("v", "Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)")])?.deviceId).toBe("v");
  });
});

describe("питч-шифтер обходится при нулевом сдвиге", () => {
  it("порог", () => {
    expect(isPitchActive({ pitch: 0 })).toBe(false);
    expect(isPitchActive({ pitch: PITCH_BYPASS_EPS / 2 })).toBe(false);
    expect(isPitchActive({ pitch: 4 })).toBe(true);
    expect(isPitchActive({ pitch: -0.5 })).toBe(true);
  });
});

describe("очередь запуска/остановки", () => {
  it("задачи выполняются строго по порядку, даже если предыдущая упала", async () => {
    const q = createSerialQueue();
    const order: string[] = [];
    const a = q(async () => { await new Promise((r) => setTimeout(r, 20)); order.push("a"); throw new Error("boom"); });
    const b = q(async () => { order.push("b"); });
    await expect(a).rejects.toThrow("boom");
    await b;
    expect(order).toEqual(["a", "b"]);
  });
});
