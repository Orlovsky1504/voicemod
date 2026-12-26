import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceEngine } from "./engine";
import { routeKindOf } from "./routeKind";
import { monitorHitsVirtualMic, monitorLeaksToCable, sinkRef } from "./virtualMic";

const d = (deviceId: string, label: string, groupId = deviceId) => ({ deviceId, label, groupId, kind: "audiooutput" }) as unknown as MediaDeviceInfo;

/** Системный выход по умолчанию — сам кабель (так часто делает установщик VB-CABLE). */
const CABLE_IS_DEFAULT = [
  d("default", "Default - CABLE Input (VB-Audio Virtual Cable)", "g-cable"),
  d("cable", "CABLE Input (VB-Audio Virtual Cable)", "g-cable"),
  d("hp", "Наушники (Realtek Audio)"),
];

afterEach(() => vi.unstubAllGlobals());

describe("кабель как системный выход по умолчанию", () => {
  it("не называется динамиками", () => {
    expect(routeKindOf({ running: true, preview: false, virtualOnly: false, sinkId: "", sinkLabel: "CABLE Input (VB-Audio Virtual Cable)" })).toBe("virtual");
  });

  it("прослушивание в него — петля, в наушники — нет", () => {
    const ref = sinkRef("", "CABLE Input (VB-Audio Virtual Cable)");
    expect(ref).toBe("default");
    expect(monitorHitsVirtualMic("", ref, CABLE_IS_DEFAULT)).toBe(true);
    expect(monitorHitsVirtualMic("cable", ref, CABLE_IS_DEFAULT)).toBe(true);
    expect(monitorHitsVirtualMic("hp", ref, CABLE_IS_DEFAULT)).toBe(false);
  });

  it("в тесте и при выводе в динамики прослушивание не уходит в кабель", () => {
    expect(monitorLeaksToCable("", "", CABLE_IS_DEFAULT)).toBe(true);
    expect(monitorLeaksToCable("cable", "Динамики", CABLE_IS_DEFAULT)).toBe(true);
    expect(monitorLeaksToCable("hp", "", CABLE_IS_DEFAULT)).toBe(false);
    // голос и так идёт в кабель — этим занимается проверка петли
    expect(monitorLeaksToCable("cable", "CABLE Input", CABLE_IS_DEFAULT)).toBe(false);
  });

  it("движок блокирует такое прослушивание", async () => {
    vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices: async () => CABLE_IS_DEFAULT } });
    const engine = new VoiceEngine();
    const inner = engine as unknown as { routeMonitor: (id: string) => Promise<void> };
    engine.preview = true;
    await inner.routeMonitor("");
    expect(engine.monitorError).toContain("виртуальный кабель");
  });

  it("смена системного выхода обновляет название", () => {
    const engine = new VoiceEngine();
    engine.running = true;
    engine.virtualMicLabel = "Динамики";
    expect(engine.refreshDefaultSink(CABLE_IS_DEFAULT)).toBe(true);
    expect(engine.virtualMicLabel).toBe("CABLE Input (VB-Audio Virtual Cable)");
    expect(engine.refreshDefaultSink(CABLE_IS_DEFAULT)).toBe(false);
  });
});
