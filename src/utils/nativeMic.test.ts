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
