import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClickRecording } from "./clickRecorder";
import type { VoiceEngine } from "./engine";

type Handler = (e: unknown) => void;

/** Минимальный «window»: хранит обработчики, чтобы вручную посылать события. */
function fakeWindow() {
  const handlers = new Map<string, Set<Handler>>();
  return {
    addEventListener: (t: string, h: Handler) => {
      if (!handlers.has(t)) handlers.set(t, new Set());
      handlers.get(t)!.add(h);
    },
    removeEventListener: (t: string, h: Handler) => void handlers.get(t)?.delete(h),
    fire(type: string, props: Record<string, unknown> = {}) {
      const ev = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...props };
      handlers.get(type)?.forEach((h) => h(ev));
      return ev;
    },
    count: (t: string) => handlers.get(t)?.size ?? 0,
  };
}

const engine = { running: true, openTap: async () => ({ sampleRate: 48000, close: () => undefined }) } as unknown as VoiceEngine;
const g = globalThis as unknown as { window?: unknown };
let win: ReturnType<typeof fakeWindow>;
let prev: unknown;

beforeEach(() => {
  prev = g.window;
  win = fakeWindow();
  g.window = win;
});
afterEach(() => {
  g.window = prev;
});

describe("запись кликов: события", () => {
  it("keyup без своего keydown (Enter на кнопке «Записать») не считается ударом", async () => {
    let events = 0;
    const rec = await ClickRecording.start({ kind: "key", engine, inputId: "", onStatus: (s) => (events = s.events) });
    win.fire("keyup", { key: "Enter", code: "Enter" });
    expect(events).toBe(0);
    win.fire("keydown", { key: "a", code: "KeyA", repeat: false });
    win.fire("keydown", { key: "a", code: "KeyA", repeat: true }); // автоповтор — не удар
    win.fire("keyup", { key: "a", code: "KeyA" });
    expect(events).toBe(2); // нажатие и отпускание — два звука
    win.fire("keyup", { key: "a", code: "KeyA" }); // повторное отпускание — не считается
    expect(events).toBe(2);
    rec.cancel();
  });

  it("mouseup без своего mousedown и клики по кнопкам интерфейса не считаются", async () => {
    let events = 0;
    const rec = await ClickRecording.start({ kind: "mouse", engine, inputId: "", onStatus: (s) => (events = s.events) });
    win.fire("mouseup", { button: 0, target: null });
    expect(events).toBe(0);
    const ignored = { closest: (sel: string) => (sel === "[data-click-ignore]" ? {} : null) };
    win.fire("mousedown", { button: 0, target: ignored });
    win.fire("mouseup", { button: 0, target: null }); // курсор уехал с кнопки «Готово»
    expect(events).toBe(0);
    win.fire("mousedown", { button: 0, target: null });
    win.fire("mouseup", { button: 0, target: null });
    expect(events).toBe(2);
    rec.cancel();
  });

  it("запись мыши гасит контекстное меню и автопрокрутку; запись клавиатуры — нет", async () => {
    const m = await ClickRecording.start({ kind: "mouse", engine, inputId: "", onStatus: () => undefined });
    expect(win.fire("contextmenu", { target: null }).defaultPrevented).toBe(true);
    expect(win.fire("mousedown", { button: 1, target: null }).defaultPrevented).toBe(true);
    expect(win.fire("mousedown", { button: 0, target: null }).defaultPrevented).toBe(true); // ползунки и списки реагируют уже на нажатие
    m.cancel();
    expect(win.count("contextmenu")).toBe(0);
    const k = await ClickRecording.start({ kind: "key", engine, inputId: "", onStatus: () => undefined });
    expect(win.fire("contextmenu", { target: null }).defaultPrevented).toBe(false);
    k.cancel();
  });

  it("после отмены обработчики сняты", async () => {
    const rec = await ClickRecording.start({ kind: "key", engine, inputId: "", onStatus: () => undefined });
    rec.cancel();
    for (const t of ["keydown", "keyup", "mousedown", "mouseup", "contextmenu"]) expect(win.count(t)).toBe(0);
  });
});

describe("запись образцов: обрыв звука", () => {
  it("пока блоки приходят — запись не «застывшая»; перестали приходить — stalledMs растёт", async () => {
    let onChunk: ((c: Float32Array) => void) | null = null;
    const eng = { running: true, openTap: async (cb: (c: Float32Array) => void) => { onChunk = cb; return { sampleRate: 48000, close: () => undefined }; } } as unknown as VoiceEngine;
    const rec = await ClickRecording.start({ kind: "key", engine: eng, inputId: "", onStatus: () => undefined });
    onChunk!(new Float32Array(1024));
    expect(rec.stalledMs()).toBeLessThan(200);
    await new Promise((r) => setTimeout(r, 60));
    expect(rec.stalledMs()).toBeGreaterThanOrEqual(50);
    onChunk!(new Float32Array(1024));
    expect(rec.stalledMs()).toBeLessThan(50);
    rec.discard();
    expect(rec.stalledMs()).toBe(0);
  });
});

describe("запись образцов: чем и с какого момента записано", () => {
  const engineWith = (missingMicId: string, delayMs = 0) =>
    ({
      running: true,
      missingMicId,
      captureMode: "browser",
      openTap: async () => {
        await new Promise((r) => setTimeout(r, delayMs));
        return { sampleRate: 48000, close: () => undefined };
      },
    }) as unknown as VoiceEngine;

  it("голос идёт с запасного микрофона — запись это помнит", async () => {
    const other = await ClickRecording.start({ kind: "key", engine: engineWith("usb-mic"), inputId: "usb-mic", onStatus: () => undefined });
    expect(other.otherMic).toBe(true);
    other.discard();
    const own = await ClickRecording.start({ kind: "key", engine: engineWith(""), inputId: "", onStatus: () => undefined });
    expect(own.otherMic).toBe(false);
    own.discard();
  });

  it("ожидание микрофона не входит в длину записи", async () => {
    let seconds = -1;
    const rec = await ClickRecording.start({ kind: "key", engine: engineWith("", 300), inputId: "", onStatus: (s) => (seconds = s.seconds) });
    win.fire("keydown", { key: "a", code: "KeyA", repeat: false });
    expect(seconds).toBeGreaterThanOrEqual(0);
    expect(seconds).toBeLessThan(0.2);
    rec.discard();
  });
});
