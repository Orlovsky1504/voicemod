// Мост к Windows-оболочке (Tauri). В браузере всё это недоступно — функции вернут безопасные значения по умолчанию.
// Используется тот же вызов, что и в @tauri-apps/api (`__TAURI_INTERNALS__.invoke`), чтобы не тянуть лишнюю зависимость.

export interface VbCableInfo {
  /** Встроенный пакет VB-CABLE можно установить из приложения (Windows-сборка). */
  available: boolean;
  version: string;
  packageBytes: number;
}

export interface VbCableOutcome {
  finished: boolean;
  rebootRecommended: boolean;
}

export interface AppMode {
  portable: boolean;
  dataDir: string | null;
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export function getInvoke(): Invoke | null {
  if (typeof window === "undefined") return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" ? internals.invoke.bind(internals) : null;
}

/** Запущено как Windows-приложение (а не в браузере). */
export const isDesktop = (): boolean => getInvoke() !== null;

/** Текст ошибки из чего угодно (Tauri отдаёт строку из `Err(String)`). */
export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

export async function getVbCableInfo(): Promise<VbCableInfo | null> {
  const invoke = getInvoke();
  if (!invoke) return null;
  try {
    const r = (await invoke("vbcable_info")) as Partial<VbCableInfo> | null;
    if (!r || typeof r !== "object") return null;
    return { available: r.available === true, version: String(r.version ?? ""), packageBytes: Number(r.packageBytes) || 0 };
  } catch {
    return null;
  }
}

/** Распаковывает встроенный VB-CABLE и запускает его установщик (UAC). Возвращается, когда установщик закрыт. */
export async function installVbCable(): Promise<VbCableOutcome> {
  const invoke = getInvoke();
  if (!invoke) throw new Error("Установка доступна только в Windows-приложении.");
  const r = (await invoke("vbcable_install")) as Partial<VbCableOutcome> | null;
  return { finished: r?.finished !== false, rebootRecommended: r?.rebootRecommended !== false };
}

export async function getAppMode(): Promise<AppMode> {
  const invoke = getInvoke();
  if (!invoke) return { portable: false, dataDir: null };
  try {
    const r = (await invoke("app_mode")) as Partial<AppMode> | null;
    return { portable: r?.portable === true, dataDir: typeof r?.dataDir === "string" ? r.dataDir : null };
  } catch {
    return { portable: false, dataDir: null };
  }
}

// --- Трей и автозапуск ---------------------------------------------------------------------------------------------
// VB-CABLE только передаёт звук, который в него кладёт приложение, — голос идёт, пока приложение запущено. Поэтому
// программа умеет сворачиваться в трей (крестик не обрывает голос) и стартовать вместе с Windows.

export interface ShellInfo {
  /** Автозапуск с Windows включён. */
  autostart: boolean;
  autostartSupported: boolean;
  /** Путь другой копии программы, которую на самом деле запускает автозапуск (нет поля — запускается эта). */
  autostartOther?: string;
  /** Крестик прячет окно в трей. */
  closeToTray: boolean;
  trayAvailable: boolean;
  /** Программа запущена из автозагрузки (окно скрыто). */
  minimizedLaunch: boolean;
  /** Окно открыто заново после выгрузки из памяти (голос уже настроен — заново не запускать). */
  reopened?: boolean;
}

export type TrayAction = "toggle-voice";

export async function getShellInfo(): Promise<ShellInfo | null> {
  const invoke = getInvoke();
  if (!invoke) return null;
  try {
    const r = (await invoke("shell_info")) as Partial<ShellInfo> | null;
    if (!r || typeof r !== "object") return null;
    return {
      autostart: r.autostart === true,
      autostartSupported: r.autostartSupported === true,
      ...(typeof r.autostartOther === "string" && r.autostartOther ? { autostartOther: r.autostartOther } : {}),
      closeToTray: r.closeToTray === true,
      trayAvailable: r.trayAvailable === true,
      minimizedLaunch: r.minimizedLaunch === true,
      ...(r.reopened === true ? { reopened: true } : {}),
    };
  } catch {
    return null;
  }
}

/** Просили ли «Запустить голос» из меню значка, пока окна не было (ответ «да» выдаётся один раз). */
export async function takeStartRequest(): Promise<boolean> {
  const invoke = getInvoke();
  if (!invoke) return false;
  try {
    return (await invoke("shell_take_start_request")) === true;
  } catch {
    return false;
  }
}

/** Включает / выключает автозапуск с Windows. Возвращает фактическое состояние; при ошибке бросает исключение. */
export async function setAutostart(enabled: boolean): Promise<boolean> {
  const invoke = getInvoke();
  if (!invoke) throw new Error("Автозапуск доступен только в Windows-приложении.");
  return (await invoke("shell_set_autostart", { enabled })) === true;
}

/** Сообщает оболочке, прятать ли окно в трей при закрытии. Возвращает действующее значение (без трея — всегда false). */
export async function setCloseToTray(enabled: boolean): Promise<boolean> {
  const invoke = getInvoke();
  if (!invoke) return false;
  try {
    return (await invoke("shell_set_close_to_tray", { enabled })) === true;
  } catch {
    return false;
  }
}

export async function hideToTray(): Promise<boolean> {
  const invoke = getInvoke();
  if (!invoke) return false;
  try {
    return (await invoke("shell_hide_to_tray")) === true;
  } catch {
    return false;
  }
}

/** Показывает окно из трея (например, если голос не запустился по команде из меню значка). */
export async function showWindow(): Promise<void> {
  const invoke = getInvoke();
  if (!invoke) return;
  try {
    await invoke("shell_show");
  } catch {
    /* ignore */
  }
}

/** Полный выход из программы (голос останавливается). */
export async function quitApp(): Promise<void> {
  const invoke = getInvoke();
  if (!invoke) return;
  try {
    await invoke("shell_quit");
  } catch {
    /* ignore */
  }
}

/** Подсказка и пункт меню значка в трее показывают, работает ли голос. */
export async function setTrayRunning(running: boolean, note = ""): Promise<void> {
  const invoke = getInvoke();
  if (!invoke) return;
  try {
    await invoke("shell_set_running", { running, note });
  } catch {
    /* ignore */
  }
}

/** События меню значка в трее (оболочка шлёт `vm-tray` с фиксированной строкой). Возвращает функцию отписки. */
export function onTrayAction(cb: (action: TrayAction) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => {
    const d = (e as CustomEvent<unknown>).detail;
    if (d === "toggle-voice") cb(d);
  };
  window.addEventListener("vm-tray", handler);
  return () => window.removeEventListener("vm-tray", handler);
}

/** Можно ли выгрузить окно из памяти, пока оно в трее (звук не идёт через него). */
export async function setUnloadable(unloadable: boolean): Promise<void> {
  const invoke = getInvoke();
  if (!invoke) return;
  try {
    await invoke("shell_set_unloadable", { unloadable });
  } catch {
    /* старая оболочка */
  }
}

/** Подпись внизу окна в портативном режиме. Без папки данных (носитель только для чтения) настройки лежат в профиле. */
export function portableNote(dataDir: string | null): string {
  return dataDir
    ? `Портативный режим · настройки хранятся рядом с программой: ${dataDir}`
    : "Портативный режим · папку рядом с программой создать не удалось — настройки хранятся в профиле пользователя";
}
