import { afterEach, describe, expect, it, vi } from "vitest";
import { addWorkletModule } from "./addWorklet";

const context = (ok: (url: string) => boolean) => {
  const tried: string[] = [];
  const addModule = vi.fn(async (url: string) => {
    tried.push(url.split(":")[0]);
    if (!ok(url)) throw new Error(`refused ${url.split(":")[0]}`);
  });
  return { ctx: { audioWorklet: { addModule } } as unknown as BaseAudioContext, tried };
};

describe("загрузка AudioWorklet из строки", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("по http — через Blob URL", async () => {
    vi.stubGlobal("location", { protocol: "http:" });
    const { ctx, tried } = context(() => true);
    await addWorkletModule(ctx, "a", "b");
    expect(tried).toEqual(["blob"]);
  });

  it("из файла (Chromium не берёт blob:null) — через data:", async () => {
    vi.stubGlobal("location", { protocol: "file:" });
    const { ctx, tried } = context((u) => u.startsWith("data:"));
    await addWorkletModule(ctx, "a");
    expect(tried).toEqual(["data"]);
  });

  it("если не вышло ни так ни так — ошибка основного способа", async () => {
    vi.stubGlobal("location", { protocol: "http:" });
    const { ctx, tried } = context(() => false);
    await expect(addWorkletModule(ctx, "a")).rejects.toThrow("refused blob");
    expect(tried).toEqual(["blob", "data"]);
  });
});
