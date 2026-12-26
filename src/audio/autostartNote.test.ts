import { describe, expect, it } from "vitest";
import { autostartVoiceNote } from "./autostartNote";

const base = { autoStartVoice: true, virtualOnly: true, cableFound: false, cableMissing: false };

describe("баннер автозапуска", () => {
  it("не говорит про VB-CABLE как про установленный, когда кабеля нет", () => {
    const note = autostartVoiceNote({ ...base, cableMissing: true });
    expect(note).toContain("не найден");
    expect(note).not.toContain("не молчал");
  });
  it("упоминает VB-CABLE, только когда кабель найден и голос идёт в него", () => {
    expect(autostartVoiceNote({ ...base, cableFound: true })).toContain("VB-CABLE не молчал");
    expect(autostartVoiceNote({ ...base, cableFound: true, virtualOnly: false })).toBe(" и сама включит голос.");
    expect(autostartVoiceNote(base)).toBe(" и сама включит голос.");
  });
  it("честно говорит, когда голос сам не включится", () => {
    expect(autostartVoiceNote({ ...base, autoStartVoice: false, cableFound: true })).toContain("не включит");
  });
});
