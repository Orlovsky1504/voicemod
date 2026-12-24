import { describe, expect, it } from "vitest";
import { nativeMicAvailable, startNativeMic, stopNativeMic, toSamples } from "./nativeMic";

describe("мост захвата микрофона через Windows", () => {
  it("toSamples: ArrayBuffer, типизированный массив и обычный массив байтов", () => {
    const src = new Float32Array([0.5, -0.25, 1]);
    expect(Array.from(toSamples(src.buffer)!)).toEqual([0.5, -0.25, 1]);
    expect(Array.from(toSamples(src)!)).toEqual([0.5, -0.25, 1]);
    expect(Array.from(toSamples(Array.from(new Uint8Array(src.buffer)))!)).toEqual([0.5, -0.25, 1]);
  });

  it("toSamples: уважает смещение view и отбрасывает хвост, не кратный 4", () => {
    const f = new Float32Array([9, 0.5, -0.5]);
    const view = new Uint8Array(f.buffer, 4, 8);
    expect(Array.from(toSamples(view)!)).toEqual([0.5, -0.5]);
    expect(toSamples(new Uint8Array(6).buffer)!.length).toBe(1);
  });

  it("toSamples: мусор и пустые данные дают null", () => {
    expect(toSamples(null)).toBeNull();
    expect(toSamples("abc")).toBeNull();
    expect(toSamples(new ArrayBuffer(2))).toBeNull();
  });

  it("в браузере (без оболочки) захвата нет, остановка безопасна", async () => {
    expect(await nativeMicAvailable()).toBe(false);
    await expect(startNativeMic("Microphone", () => undefined)).rejects.toThrow(/Windows/);
    await expect(stopNativeMic()).resolves.toBeUndefined();
  });
});

describe("захват микрофона в Windows-приложении: утечка колбэка канала", () => {
  it("колбэк канала снимается с window при остановке и при ошибке запуска", async () => {
    const registered = new Map<number, unknown>();
    let next = 1;
    let failStart = false;
    const w = {
      __TAURI_INTERNALS__: {
        transformCallback: (cb: unknown) => {
          const id = next++;
          registered.set(id, cb);
          return id;
        },
        unregisterCallback: (id: number) => void registered.delete(id),
        invoke: async (cmd: string) => {
          if (cmd === "native_mic_start") {
            if (failStart) throw "нет микрофона";
            return { device: "Mic", sampleRate: 48000, channels: 1 };
          }
          return true;
        },
      },
    };
    (globalThis as unknown as { window: unknown }).window = w;
    try {
      // обычный цикл: запуск → остановка
      await startNativeMic("Mic", () => undefined);
      expect(registered.size).toBe(1);
      await stopNativeMic();
      expect(registered.size).toBe(0);

      // перезапуск без явной остановки не копит колбэки
      await startNativeMic("Mic", () => undefined);
      await startNativeMic("Mic", () => undefined);
      await startNativeMic("Mic", () => undefined);
      expect(registered.size).toBe(1);
      await stopNativeMic();
      expect(registered.size).toBe(0);

      // неудачный запуск тоже не оставляет колбэк
      failStart = true;
      await expect(startNativeMic("Mic", () => undefined)).rejects.toThrow(/нет микрофона/);
      expect(registered.size).toBe(0);
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  });
});

describe("захват микрофона: чей захват останавливается", () => {
  it("остановка со старым номером не трогает новый захват; пустой блок сообщает о потере микрофона", async () => {
    const registered = new Map<number, (m: unknown) => void>();
    const stopped: unknown[] = [];
    let next = 1;
    let session = 0;
    (globalThis as unknown as { window: unknown }).window = {
      __TAURI_INTERNALS__: {
        transformCallback: (cb: (m: unknown) => void) => {
          const id = next++;
          registered.set(id, cb);
          return id;
        },
        unregisterCallback: (id: number) => void registered.delete(id),
        invoke: async (cmd: string, args: { session?: number | null }) => {
          if (cmd === "native_mic_start") return { device: "Mic", sampleRate: 48000, channels: 1, session: ++session, periodFrames: 128, lowLatency: true };
          stopped.push(args.session);
          return null;
        },
      },
    };
    try {
      let lost = 0;
      const first = await startNativeMic("Mic", () => undefined);
      const second = await startNativeMic("Mic", () => undefined, { onLost: () => lost++ });
      expect(second.periodFrames).toBe(128);
      await stopNativeMic(first.session); // например, закрылась запись образцов щелчков
      expect(stopped).toEqual([first.session]);
      expect(registered.size).toBe(1); // канал нового захвата жив
      [...registered.values()][0]({ index: 0, message: new ArrayBuffer(0) });
      expect(lost).toBe(1);
      await stopNativeMic(second.session);
      expect(registered.size).toBe(0);
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  });
});
