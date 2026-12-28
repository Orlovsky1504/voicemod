import { afterEach, describe, expect, it, vi } from "vitest";
import { openStandaloneTap } from "./clickRecorder";

const DEVICES = [
  { kind: "audioinput", deviceId: "default", label: "Default - CABLE Output (VB-Audio Virtual Cable)" },
  { kind: "audioinput", deviceId: "cable", label: "CABLE Output (VB-Audio Virtual Cable)" },
  { kind: "audioinput", deviceId: "mic", label: "Microphone (USB Headset)" },
];

/** Браузер, у которого «по умолчанию» — кабель (так бывает после установки VB-CABLE). */
function fakeMedia(devices = DEVICES) {
  const opened: string[] = [];
  const stopped: string[] = [];
  vi.stubGlobal("navigator", {
    mediaDevices: {
      enumerateDevices: async () => devices,
      getUserMedia: async (c: { audio: { deviceId?: { exact: string } } }) => {
        const id = c.audio.deviceId?.exact ?? "default";
        const d = devices.find((x) => x.deviceId === id);
        if (!d) throw Object.assign(new Error("нет устройства"), { name: "OverconstrainedError" });
        opened.push(id);
        const track = { label: d.label, stop: () => stopped.push(id), getSettings: () => ({ deviceId: id }) };
        return { getAudioTracks: () => [track], getTracks: () => [track] };
      },
    },
  });
  // дальше захвата не идём: аудиодвижка в тесте нет
  vi.stubGlobal("AudioContext", class {
    constructor() {
      throw new Error("стоп");
    }
  });
  return { opened, stopped };
}

afterEach(() => vi.unstubAllGlobals());

describe("запись щелчков без запущенного голоса: какой микрофон берётся", () => {
  it.each(["", "отключённый"])("кабель «по умолчанию» не записывается — берётся настоящий микрофон (выбран «%s»)", async (inputId) => {
    const { opened, stopped } = fakeMedia();
    await expect(openStandaloneTap(inputId, () => undefined)).rejects.toThrow("стоп");
    expect(opened).toEqual(["default", "mic"]);
    expect(stopped).toContain("default");
  });

  it("настоящего микрофона нет — запись не начинается, поток кабеля закрыт", async () => {
    const { opened, stopped } = fakeMedia(DEVICES.slice(0, 2));
    await expect(openStandaloneTap("", () => undefined)).rejects.toMatchObject({ name: "VirtualMicError", problem: "loop" });
    expect(opened).toEqual(["default"]);
    expect(stopped).toEqual(["default"]);
  });

  it("«Стерео микшер» вместо микрофона — тоже отказ", async () => {
    fakeMedia([{ kind: "audioinput", deviceId: "default", label: "Default - Stereo Mix (Realtek Audio)" }]);
    await expect(openStandaloneTap("", () => undefined)).rejects.toMatchObject({ problem: "speaker" });
  });
});
