import { describe, expect, it } from "vitest";
import { defaultMicOf, movedDefaultMic } from "./followDefaultMic";

const d = (deviceId: string, label: string) => ({ deviceId, label });
const webcam = d("w", "Микрофон (Webcam)");
const headset = d("h", "Микрофон (Headset)");
const cable = d("c", "CABLE Output (VB-Audio Virtual Cable)");
const def = (of: { label: string }) => d("default", `Default - ${of.label}`);
const base = { inputId: "", startedWith: "Микрофон (Webcam)", live: false };

describe("микрофон «по умолчанию» переезжает за системой", () => {
  it("название берётся без префикса алиаса", () => {
    expect(defaultMicOf([def(headset), headset])).toBe("Микрофон (Headset)");
    expect(defaultMicOf([headset])).toBe("");
  });

  it("Windows назначила другой микрофон — переходим", () => {
    expect(movedDefaultMic({ ...base, inputs: [def(headset), headset, webcam] })).toBe("Микрофон (Headset)");
    expect(movedDefaultMic({ ...base, inputId: "default", inputs: [def(headset), headset, webcam] })).toBe("Микрофон (Headset)");
  });

  it("не переходим: тот же микрофон, выбран конкретный, названий нет", () => {
    expect(movedDefaultMic({ ...base, inputs: [def(webcam), webcam] })).toBe("");
    expect(movedDefaultMic({ ...base, inputId: "w", inputs: [def(headset), headset, webcam] })).toBe("");
    expect(movedDefaultMic({ ...base, startedWith: "", inputs: [def(headset), headset] })).toBe("");
    expect(movedDefaultMic({ ...base, inputs: [d("default", ""), d("h", "")] })).toBe("");
  });

  it("кабель по умолчанию микрофоном не становится", () => {
    expect(movedDefaultMic({ ...base, inputs: [def(cable), cable, webcam] })).toBe("");
  });

  it("при запуске по умолчанию стоял кабель, потом назначили настоящий микрофон — переходим на него", () => {
    expect(movedDefaultMic({ ...base, startedWith: cable.label, inputs: [def(headset), headset, webcam] })).toBe("Микрофон (Headset)");
  });

  it("прежний микрофон отключён: веб-движок сообщает об обрыве сам, прямой тракт — переходит", () => {
    const inputs = [def(headset), headset];
    expect(movedDefaultMic({ ...base, inputs })).toBe("");
    expect(movedDefaultMic({ ...base, live: true, inputs })).toBe("Микрофон (Headset)");
  });
});
