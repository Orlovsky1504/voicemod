import { describe, expect, it } from "vitest";
import { processingVerdict } from "./external";
import { assertVirtualRoute, cableMicName } from "./virtualMic";

const VM = "VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)";
const outputs = [{ deviceId: "s", label: "Колонки" }, { deviceId: "vm", label: VM }];

describe("сообщения называют настоящий кабель", () => {
  it("«не выбран виртуальный микрофон» — с названием найденного устройства", () => {
    expect(() => assertVirtualRoute({ virtualOnly: true, virtualMicId: "s" }, outputs)).toThrow(`«${VM}»`);
  });

  it("пара для записи берётся от выхода, а без кабеля — обычная", () => {
    expect(cableMicName(VM)).toBe("VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)");
    expect(cableMicName("Колонки")).toBe("CABLE Output");
    expect(cableMicName("")).toBe("CABLE Output");
  });

  it("«в кабеле тишина» не отправляет к CABLE Output при VoiceMeeter", () => {
    const { text } = processingVerdict(-20, -100, VM);
    expect(text).toContain("VoiceMeeter Output");
    expect(text).not.toContain("CABLE");
  });
});
