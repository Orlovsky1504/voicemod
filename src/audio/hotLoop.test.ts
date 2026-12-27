import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceEngine } from "./engine";
import { portableNote } from "@/utils/desktop";

const d = (deviceId: string, label: string) => ({ deviceId, label, groupId: deviceId, kind: "audiooutput" }) as unknown as MediaDeviceInfo;
const OUTPUTS = [
  d("default", "Default - VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)"),
  d("vm", "VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)"),
  d("cable", "CABLE Input (VB-Audio Virtual Cable)"),
  d("spk", "Speakers"),
];

function running(micLabel: string) {
  vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices: async () => OUTPUTS } });
  const engine = new VoiceEngine();
  const setSinkId = vi.fn(async () => undefined);
  Object.assign(engine, { running: true, micLabel, virtualMicId: "cable", ctx: { setSinkId } });
  return { engine, setSinkId };
}

afterEach(() => vi.unstubAllGlobals());

describe("смена выхода на лету не создаёт петлю", () => {
  const mic = "VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)";

  it.each(["vm", ""])("выход той же программы («%s») не открывается", async (id) => {
    const { engine, setSinkId } = running(mic);
    await expect(engine.setOutputDevice(id)).rejects.toMatchObject({ name: "VirtualMicError", problem: "loop" });
    expect(setSinkId).not.toHaveBeenCalled();
    expect(engine.virtualMicId).toBe("cable");
  });

  it("другое устройство переключается как раньше", async () => {
    const { engine, setSinkId } = running(mic);
    await engine.setOutputDevice("spk");
    expect(setSinkId).toHaveBeenCalledWith("spk");
  });

  it("обычный микрофон может идти в VoiceMeeter", async () => {
    const { engine, setSinkId } = running("Microphone (USB Audio)");
    await engine.setOutputDevice("vm");
    expect(setSinkId).toHaveBeenCalledWith("vm");
  });
});

describe("подпись портативного режима", () => {
  it("не говорит «рядом с программой», когда папку создать не удалось", () => {
    expect(portableNote(null)).not.toMatch(/хранятся рядом/);
    expect(portableNote("E:\\vm\\Data")).toMatch(/рядом с программой: E:/);
  });
});
