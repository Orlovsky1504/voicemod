import { describe, expect, it } from "vitest";
import { findVirtualSink, isUnsuitableMicLabel, isVirtualLabel } from "./virtualMic";

const d = (label: string) => ({ deviceId: label, label });

describe("«Virtual Audio» — ещё не кабель", () => {
  const fake = [
    "Speakers (NVIDIA Virtual Audio Device (Wave Extensible) (WDM))",
    "Динамики (Oculus Virtual Audio Device)",
    "SteelSeries Sonar - Gaming (SteelSeries Sonar Virtual Audio Device)",
    "Line (Voicemod Virtual Audio Device (WDM))",
  ];

  it("без VB-CABLE такие выходы не выдаются за виртуальный микрофон", () => {
    expect(findVirtualSink(fake.map(d))).toBeUndefined();
    for (const l of fake) expect(isVirtualLabel(l)).toBe(false);
  });

  it("настоящий кабель по-прежнему находится", () => {
    const cable = "CABLE Input (VB-Audio Virtual Cable)";
    expect(findVirtualSink([...fake, cable].map(d))?.label).toBe(cable);
    expect(isVirtualLabel("Line 1 (Virtual Audio Cable)")).toBe(true);
  });

  it("микрофон шлема Oculus можно выбрать, «микрофон» официального Voicemod — по-прежнему нет", () => {
    expect(isUnsuitableMicLabel("Микрофон (Oculus Virtual Audio Device)")).toBe(false);
    expect(isUnsuitableMicLabel("Microphone (Voicemod Virtual Audio Device (WDM))")).toBe(true);
  });
});
