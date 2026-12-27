import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceEngine } from "./engine";

// Пока окно было выгружено в трей, оболочка могла перейти на новое устройство «по умолчанию».
// Открытое заново окно обязано назвать его, а не то, что было при запуске.
const meta = JSON.stringify({ virtualMicLabel: "Динамики", micLabel: "Старый микрофон", defaultMic: "Старый микрофон" });

async function attach(state: Record<string, unknown>) {
  const invoke = async (cmd: string) =>
    cmd === "engine_state" ? { running: true, inputDevice: "Гарнитура", outputDevice: "Наушники", config: { meta }, ...state } : null;
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices: async () => [] } });
  const e = new VoiceEngine();
  await e.attach();
  clearTimeout((e as unknown as { livePoll: ReturnType<typeof setTimeout> }).livePoll);
  return e;
}

afterEach(() => vi.unstubAllGlobals());

describe("подхват голоса после выгрузки окна", () => {
  it("устройства не менялись — названия прежние", async () => {
    const e = await attach({});
    expect(e.micLabel).toBe("Старый микрофон");
    expect(e.virtualMicLabel).toBe("Динамики");
  });

  it("оболочка перешла на новые — называются новые", async () => {
    const e = await attach({ inputFollowed: true, outputFollowed: true });
    expect(e.micLabel).toBe("Гарнитура");
    expect(e.defaultMicLabel).toBe("Гарнитура");
    expect(e.virtualMicLabel).toBe("Наушники");
  });
});
