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

function getInvoke(): Invoke | null {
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
