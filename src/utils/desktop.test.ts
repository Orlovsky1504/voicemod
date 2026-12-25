import { afterEach, describe, expect, it, vi } from "vitest";
import {
  errorText, getAppMode, getShellInfo, getVbCableInfo, hideToTray, installVbCable, isDesktop, onTrayAction, quitApp, setAutostart,
  setCloseToTray, setTrayRunning,
} from "./desktop";
import { defaultSaved, sanitizeSaved } from "@/audio/sanitize";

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

describe("трей и автозапуск", () => {
  it("в браузере: безопасные значения, автозапуск отклоняется", async () => {
    expect(await getShellInfo()).toBeNull();
    expect(await setCloseToTray(true)).toBe(false);
    expect(await hideToTray()).toBe(false);
    await expect(setAutostart(true)).rejects.toThrow(/только в Windows/);
    await expect(setTrayRunning(true)).resolves.toBeUndefined();
    await expect(quitApp()).resolves.toBeUndefined();
  });

  it("в приложении: читает состояние и передаёт команды оболочке", async () => {
    const calls: [string, unknown][] = [];
    withTauri(async (cmd: string, args?: unknown) => {
      calls.push([cmd, args]);
      if (cmd === "shell_info") return { autostart: true, autostartSupported: true, closeToTray: true, trayAvailable: true, minimizedLaunch: false };
      if (cmd === "shell_set_autostart") return (args as { enabled: boolean }).enabled;
      if (cmd === "shell_set_close_to_tray") return (args as { enabled: boolean }).enabled;
      if (cmd === "shell_hide_to_tray") return true;
      return undefined;
    });
    expect(await getShellInfo()).toEqual({ autostart: true, autostartSupported: true, closeToTray: true, trayAvailable: true, minimizedLaunch: false });
    expect(await setAutostart(false)).toBe(false);
    expect(await setCloseToTray(true)).toBe(true);
    expect(await hideToTray()).toBe(true);
    await setTrayRunning(true);
    expect(calls).toContainEqual(["shell_set_autostart", { enabled: false }]);
    expect(calls).toContainEqual(["shell_set_running", { running: true, note: "" }]);
  });

  it("мусор от оболочки не ломает приложение; ошибка автозапуска пробрасывается", async () => {
    withTauri(async () => "garbage");
    expect(await getShellInfo()).toBeNull();
    withTauri(async () => {
      throw "Доступ запрещён";
    });
    expect(await getShellInfo()).toBeNull();
    expect(await setCloseToTray(true)).toBe(false);
    await expect(setAutostart(true)).rejects.toBe("Доступ запрещён");
    await expect(setTrayRunning(false)).resolves.toBeUndefined();
  });

  it("события трея: только известное действие и отписка", () => {
    const listeners = new Map<string, (e: Event) => void>();
    g.window = {
      addEventListener: (n: string, h: (e: Event) => void) => listeners.set(n, h),
      removeEventListener: (n: string) => listeners.delete(n),
    };
    const got: string[] = [];
    const off = onTrayAction((a) => got.push(a));
    const fire = (detail: unknown) => listeners.get("vm-tray")?.({ detail } as unknown as Event);
    fire("toggle-voice");
    fire("rm -rf");
    fire(undefined);
    expect(got).toEqual(["toggle-voice"]);
    off();
    expect(listeners.has("vm-tray")).toBe(false);
  });

  it("настройки: по умолчанию крестик — в трей, автозапуск голоса выключен; мусор игнорируется", () => {
    expect(defaultSaved()).toMatchObject({ autoStartVoice: false, closeToTray: true });
    expect(sanitizeSaved({})).toMatchObject({ autoStartVoice: false, closeToTray: true });
    expect(sanitizeSaved({ autoStartVoice: true, closeToTray: false })).toMatchObject({ autoStartVoice: true, closeToTray: false });
    expect(sanitizeSaved({ autoStartVoice: "yes", closeToTray: 0 })).toMatchObject({ autoStartVoice: false, closeToTray: true });
  });
});
