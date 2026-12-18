// Системные псевдо-устройства Chromium: «Default - …», «Communications - …».
// Отдельный файл без зависимостей — его используют и external.ts, и virtualMic.ts (иначе получился бы цикл импортов).

export const ALIAS_PREFIX_RE = /^\s*(default|communications|по умолчанию|связь|стандартное устройство)\s*[-–—:]\s*/i;

/** Это алиас («Default - …» / «Communications - …»), а не реальное устройство. */
export function isAliasLike(d: { deviceId?: string; label?: string }): boolean {
  return d.deviceId === "default" || d.deviceId === "communications" || ALIAS_PREFIX_RE.test(d.label ?? "");
}
