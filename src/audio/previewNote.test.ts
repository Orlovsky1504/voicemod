import { describe, expect, it } from "vitest";
import { previewNote } from "./previewNote";

const ok = { monitor: true, monitorFailed: false, recovering: false, muted: false, silentMic: false, bypass: false };

describe("баннер тестового режима", () => {
  it("обычный тест: голос слышен в прослушивании", () => {
    expect(previewNote(ok).silent).toBe(false);
    expect(previewNote(ok).lead).toContain("обрабатывается");
  });

  it.each([
    [{ monitor: false }, "прослушивание выключено"],
    [{ monitorFailed: true }, "не открылось"],
    [{ recovering: true }, "восстановление"],
    [{ muted: true }, "микрофон выключен"],
    [{ silentMic: true }, "тишина"],
  ])("%o — не обещает, что голос слышен", (patch, why) => {
    const n = previewNote({ ...ok, ...patch });
    expect(n.silent).toBe(true);
    expect(n.strong).toContain("не слышен нигде");
    expect(n.tail).toContain(why);
  });

  it("эффекты выключены — это не обработанный голос", () => {
    const n = previewNote({ ...ok, bypass: true });
    expect(n.lead).toContain("обычный голос");
    expect(n.lead).not.toContain("обрабатывается");
  });
});
