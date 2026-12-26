import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceEngine } from "./engine";

const stream = () => ({ getTracks: () => [], getAudioTracks: () => [{ label: "Микрофон (Realtek)", getSettings: () => ({ deviceId: "builtin" }) }] });

/** Сохранённого микрофона «usb» в системе нет: запрос по точному id отклоняется, без id — отдаётся встроенный. */
function stubMic() {
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async ({ audio }: { audio: { deviceId?: { exact: string } } }) => {
        if (audio.deviceId?.exact === "usb") throw Object.assign(new Error("нет"), { name: "OverconstrainedError" });
        return stream();
      },
      enumerateDevices: async () => [],
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("голос на запасном микрофоне", () => {
  const open = (e: VoiceEngine, inputId: string) =>
    (e as unknown as { openPhysicalMic: (o: object) => Promise<unknown> }).openPhysicalMic({ inputId, noiseSuppression: false });

  it("движок запоминает, какого микрофона не оказалось", async () => {
    stubMic();
    const e = new VoiceEngine();
    await open(e, "usb");
    expect(e.missingMicId).toBe("usb");
  });

  it("обычный запуск отметку не ставит и снимает прежнюю", async () => {
    stubMic();
    const e = new VoiceEngine();
    await open(e, "usb");
    await open(e, "builtin");
    expect(e.missingMicId).toBe("");
    await open(e, "");
    expect(e.missingMicId).toBe("");
  });
});
