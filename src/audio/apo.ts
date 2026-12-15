/**
 * Режим интеграции с Equalizer APO.
 *
 * По умолчанию приложение считает, что Equalizer APO уже установлен и работает:
 *  - "after"  — APO стоит на CABLE Output (после эффектов). Встроенный EQ принудительно
 *               выключен, чтобы не было двойной обработки; кривая редактируется и
 *               экспортируется в voicemod.txt с Device: CABLE Output.
 *  - "before" — APO стоит на физическом микрофоне (до эффектов). Встроенный EQ можно
 *               использовать для финальной подстройки.
 *  - "off"    — APO не используется, работает только встроенный EQ.
 */
export type ApoMode = "after" | "before" | "off";

export const DEFAULT_APO_MODE: ApoMode = "after";

export const APO_MODES: { id: ApoMode; title: string; hint: string }[] = [
  { id: "after", title: "APO на CABLE Output", hint: "после эффектов · встроенный EQ выключен" },
  { id: "before", title: "APO на микрофоне", hint: "до эффектов · встроенный EQ доступен" },
  { id: "off", title: "Без APO", hint: "только встроенный EQ" },
];

export function isApoMode(v: unknown): v is ApoMode {
  return v === "after" || v === "before" || v === "off";
}

/** Встроенный EQ заблокирован (его роль выполняет APO). */
export function eqLockedByApo(mode: ApoMode) {
  return mode === "after";
}

/** Реально ли встроенный EQ участвует в обработке. */
export function effectiveEqEnabled(mode: ApoMode, userEnabled: boolean) {
  return eqLockedByApo(mode) ? false : userEnabled;
}

/** Устройство для строки Device: в экспортируемом профиле. */
export function defaultApoDevice(mode: ApoMode) {
  return mode === "after" ? "CABLE Output" : "";
}
