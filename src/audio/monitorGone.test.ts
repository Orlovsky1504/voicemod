import { afterEach, describe, expect, it, vi } from "vitest";
import { MONITOR_GONE_MESSAGE, VoiceEngine } from "./engine";

const d = (deviceId: string, label: string) => ({ deviceId, label, groupId: deviceId, kind: "audiooutput" }) as unknown as MediaDeviceInfo;
const SPEAKERS = [d("default", "Default - Speakers"), d("spk", "Speakers")];

function engineWith(monitorOn: boolean) {
  vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices: async () => SPEAKERS } });
  const engine = new VoiceEngine();
  const close = vi.fn(async () => undefined);
  // открытый тракт наушников: setSinkId с прежним id браузер подтверждает без проверки
  const setSinkId = vi.fn(async () => undefined);
  Object.assign(engine as unknown as Record<string, unknown>, { monitorOn, monitorCtx: { setSinkId }, closeMonitor: close });
  return { engine, close, route: (id: string) => (engine as unknown as { routeMonitor: (id: string) => Promise<void> }).routeMonitor(id) };
}

afterEach(() => vi.unstubAllGlobals());

describe("наушники для прослушивания отключили", () => {
  it("об этом говорится, а старый тракт закрывается", async () => {
    const { engine, close, route } = engineWith(true);
    await route("hp");
    expect(engine.monitorError).toBe(MONITOR_GONE_MESSAGE);
    expect(close).toHaveBeenCalled();
  });
  it("при выключенном прослушивании предупреждения нет", async () => {
    const { engine, route } = engineWith(false);
    await route("hp");
    expect(engine.monitorError).toBe("");
  });
  it("подключённое устройство работает как раньше", async () => {
    const { engine, close, route } = engineWith(true);
    await route("spk");
    expect(engine.monitorError).toBe("");
    expect(close).not.toHaveBeenCalled();
  });
});
