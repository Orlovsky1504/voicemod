// Небольшие утилиты для безопасной работы с недоверенными данными
// (localStorage, импортируемые конфиги APO, имена устройств).

/** Ограничить число диапазоном; нечисловые/конечные значения заменяются на fallback. */
export function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Очистить значение, которое попадёт в строку конфига Equalizer APO (например, Device:).
 * Удаляются все управляющие символы и переводы строк (в т.ч. Unicode U+2028/2029/0085),
 * иначе можно «вклеить» в профиль лишние директивы — Include:, VSTPlugin:, Convolution: и т.д.
 */
export function cleanApoValue(v: unknown, maxLen = 128): string {
  if (typeof v !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/** Безопасное чтение JSON из localStorage. */
export function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Запись в localStorage без исключений (квота, режим приватности и т.п.). */
export function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
