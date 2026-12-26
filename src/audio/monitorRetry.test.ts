import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceEngine } from "./engine";

const d = (deviceId: string, label: string) => ({ deviceId, label, groupId: deviceId, kind: "audiooutput" }) as unknown as MediaDeviceInfo;

/** Движок после неудачного открытия наушников: прослушивание заблокировано. */
function failedEngine(outputs: MediaDeviceInfo[], device: string) {
  vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices: async () => outputs } });
  vi.stubGlobal("AudioContext", class { setSinkId() {} });
  const engine = new VoiceEngine();
  const apply = vi.fn(async () => undefined);
  engine.running = true;
  Object.assign(engine as unknown as Record<string, unknown>, {
    monitorBlocked: true,
    monitorDeviceId: device,
    applyMonitor: apply,
    closeMonitor: async () => undefined,
  });
  engine.monitorError = "Не удалось направить прослушивание";
  return { engine, apply };
}

afterEach(() => vi.unstubAllGlobals());

describe("прослушивание после сбоя", () => {
  it("выключить и включить — новая попытка", async () => {
    const { engine, apply } = failedEngine([d("hp", "Headphones")], "hp");
    await engine.setMonitor(true);
    expect(engine.monitorError).toBe("");
    expect((engine as unknown as { monitorBlocked: boolean }).monitorBlocked).toBe(false);
    expect(apply).toHaveBeenCalled();
  });

  it("петля в кабель остаётся заблокированной", async () => {
    const { engine } = failedEngine([d("cable", "CABLE Input (VB-Audio Virtual Cable)")], "cable");
    engine.virtualMicId = "cable";
    engine.virtualMicLabel = "CABLE Input (VB-Audio Virtual Cable)";
    await engine.setMonitor(true);
    expect((engine as unknown as { monitorBlocked: boolean }).monitorBlocked).toBe(true);
    expect(engine.monitorError).toContain("Discord");
  });
});
