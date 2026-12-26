import { describe, expect, it } from "vitest";
import { LostDevice, stepLost } from "./lostDevice";

const mic = { deviceId: "m", label: "Microphone (USB)" };
const lost: LostDevice = { kind: "mic", label: "Microphone (USB)", message: "x", gone: false };

describe("вернувшееся устройство", () => {
  it("старый список, где устройство ещё значится, не считается возвращением", () => {
    expect(stepLost(lost, [mic], [])).toBe("wait");
  });
  it("сначала пропало, потом вернулось", () => {
    expect(stepLost(lost, [], [])).toBe("gone");
    expect(stepLost({ ...lost, gone: true }, [], [])).toBe("wait");
    expect(stepLost({ ...lost, gone: true }, [mic], [])).toBe("back");
  });
  it("алиас «Default - …» и чужой кабель не подменяют пропавшее", () => {
    const cable: LostDevice = { kind: "cable", label: "CABLE Input (VB-Audio Virtual Cable)", message: "x", gone: true };
    const outputs = [
      { deviceId: "default", label: "Default - CABLE Input (VB-Audio Virtual Cable)" },
      { deviceId: "vm", label: "VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)" },
    ];
    expect(stepLost(cable, [], outputs)).toBe("wait");
  });
  it("без названий устройств вывод не делается", () => {
    expect(stepLost(lost, [{ deviceId: "a", label: "" }], [])).toBe("wait");
  });
});
