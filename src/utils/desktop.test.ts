import { afterEach, describe, expect, it, vi } from "vitest";
import { errorText, getAppMode, getVbCableInfo, installVbCable, isDesktop } from "./desktop";

const g = globalThis as unknown as { window?: unknown };
const withTauri = (invoke: (cmd: string) => Promise<unknown>) => {
  g.window = { __TAURI_INTERNALS__: { invoke } };
};

afterEach(() => {
  delete g.window;
});

describe("мост к Windows-оболочке", () => {
  it("в браузере: не desktop, безопасные значения, установка отклоняется", async () => {
    expect(isDesktop()).toBe(false);
    expect(await getVbCableInfo()).toBeNull();
    expect(await getAppMode()).toEqual({ portable: false, dataDir: null });
    await expect(installVbCable()).rejects.toThrow(/только в Windows/);
  });

  it("в приложении: читает сведения о VB-CABLE и портативном режиме", async () => {
    const invoke = vi.fn(async (cmd: string) =>
      cmd === "vbcable_info"
        ? { available: true, version: "4.6", packageBytes: 1324680 }
        : cmd === "app_mode"
          ? { portable: true, dataDir: "D:\\Voicemod\\Voicemod-Studio-Data" }
          : { finished: true, rebootRecommended: true }
    );
    withTauri(invoke);
    expect(isDesktop()).toBe(true);
    expect(await getVbCableInfo()).toEqual({ available: true, version: "4.6", packageBytes: 1324680 });
    expect(await getAppMode()).toEqual({ portable: true, dataDir: "D:\\Voicemod\\Voicemod-Studio-Data" });
    expect(await installVbCable()).toEqual({ finished: true, rebootRecommended: true });
    expect(invoke).toHaveBeenCalledWith("vbcable_install");
  });

  it("мусор или сбой IPC не ломают приложение; ошибка установки остаётся ошибкой", async () => {
    withTauri(async () => "garbage");
    expect(await getVbCableInfo()).toBeNull();
    expect(await getAppMode()).toEqual({ portable: false, dataDir: null });
    withTauri(async () => {
      throw "Установка отменена";
    });
    expect(await getVbCableInfo()).toBeNull();
    await expect(installVbCable()).rejects.toBe("Установка отменена");
  });

  it("errorText понимает строки и Error", () => {
    expect(errorText("текст")).toBe("текст");
    expect(errorText(new Error("сбой"))).toBe("сбой");
  });
});
