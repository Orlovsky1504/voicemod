import { afterEach, describe, expect, it, vi } from "vitest";
import { ClickRecording } from "./clickRecorder";
import type { VoiceEngine } from "./engine";

/** Запись щелчков на «окне»-заглушке: проверяем, что клики во время записи мыши не доходят до кнопок интерфейса. */
async function record(kind: "key" | "mouse") {
  const win = new EventTarget();
  vi.stubGlobal("window", win);
  const engine = { running: true, captureMode: "native", openTap: async () => ({ sampleRate: 48000, close: () => undefined }) };
  const rec = await ClickRecording.start({ kind, engine: engine as unknown as VoiceEngine, inputId: "", onStatus: () => undefined });
  /** Отправляет событие с целью внутри или вне кнопок записи; true — действие по умолчанию отменено. */
  const fire = (type: string, ignored = false) => {
    const e = new Event(type, { cancelable: true });
    Object.defineProperty(e, "button", { value: 0 });
    const stop = vi.spyOn(e, "stopPropagation");
    Object.defineProperty(win, "closest", { value: () => (ignored ? {} : null), configurable: true });
    win.dispatchEvent(e);
    return { prevented: e.defaultPrevented, stopped: stop.mock.calls.length > 0 };
  };
  return { rec, fire };
}

afterEach(() => vi.unstubAllGlobals());

describe("запись щелчков мыши не нажимает интерфейс", () => {
  it("клик вне кнопок записи гасится целиком", async () => {
    const { rec, fire } = await record("mouse");
    expect(fire("mousedown").prevented).toBe(true);
    for (const type of ["click", "dblclick", "auxclick"]) expect(fire(type)).toEqual({ prevented: true, stopped: true });
    rec.discard();
  });

  it("«Готово» и «Отмена» работают", async () => {
    const { rec, fire } = await record("mouse");
    expect(fire("click", true)).toEqual({ prevented: false, stopped: false });
    rec.discard();
  });

  it("после записи и при записи клавиатуры клики обычные", async () => {
    const mouse = await record("mouse");
    mouse.rec.discard();
    expect(mouse.fire("click")).toEqual({ prevented: false, stopped: false });
    const key = await record("key");
    expect(key.fire("click")).toEqual({ prevented: false, stopped: false });
    key.rec.discard();
  });
});
