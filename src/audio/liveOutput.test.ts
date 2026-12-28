import { describe, expect, it } from "vitest";
import { VoiceEngine } from "./engine";
import { describeLatency } from "./latency";

const out = (deviceId: string, label: string) => ({ deviceId, label, kind: "audiooutput", groupId: "" }) as MediaDeviceInfo;

function liveEngine(state: Record<string, unknown>) {
  const e = new VoiceEngine();
  Object.assign(e, { running: true, live: true, preview: false, strictRoute: false, virtualMicId: "", virtualMicLabel: "Динамики", requestedOutputId: "", ...state });
  return e;
}

describe("прямой тракт: устройство вывода без строгого режима", () => {
  const base = [out("default", "Default - Динамики")];

  it("не перезапускается, пока ничего не менялось", () => {
    expect(liveEngine({}).liveOutputOutdated(base)).toBe(false);
    expect(liveEngine({ requestedOutputId: "hp" }).liveOutputOutdated(base)).toBe(false);
  });
  it("возвращается на вернувшееся выбранное устройство", () => {
    expect(liveEngine({ requestedOutputId: "hp" }).liveOutputOutdated([...base, out("hp", "Наушники")])).toBe(true);
  });
  it("следует за сменой системного выхода", () => {
    expect(liveEngine({}).liveOutputOutdated([out("default", "Default - Наушники")])).toBe(true);
  });
  it("строгий режим, тест и явно открытое устройство не трогает", () => {
    const changed = [out("default", "Default - Наушники")];
    expect(liveEngine({ strictRoute: true }).liveOutputOutdated(changed)).toBe(false);
    expect(liveEngine({ preview: true }).liveOutputOutdated(changed)).toBe(false);
    expect(liveEngine({ virtualMicId: "spk" }).liveOutputOutdated(changed)).toBe(false);
  });
});

describe("подсказка задержки", () => {
  const info = { total: 20, parts: { capture: 5, queue: 0, pitch: 0, gate: 0, base: 0, output: 15 }, outputKnown: true, underruns: 0 };
  it("при выводе в динамики не говорит про кабель и Discord", () => {
    expect(describeLatency(info, true)).not.toMatch(/кабел|CABLE|Discord/);
    expect(describeLatency(info)).toMatch(/вывод в кабель/);
  });
});

describe("прямой тракт: выбор «по умолчанию» при пропавшем устройстве запоминается", () => {
  it("вернувшееся прежнее устройство больше не перезапускает голос", async () => {
    const e = liveEngine({ requestedOutputId: "hp" });
    await e.setOutputDevice("");
    expect(e.requestedOutputId).toBe("");
    expect(e.liveOutputOutdated([out("default", "Default - Динамики"), out("hp", "Наушники")])).toBe(false);
  });
});
