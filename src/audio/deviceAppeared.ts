// Автозапуск голоса и устройства, которые вернулись поздно. Отдельный модуль без React — чтобы покрывалось тестами.

interface Device {
  deviceId: string;
  kind: string;
}

/** Ключи устройств списка. Без id (до доступа к микрофону) устройства неразличимы — их не считаем. */
export function deviceKeys(list: { inputs: readonly Device[]; outputs: readonly Device[] }): Set<string> {
  return new Set([...list.inputs, ...list.outputs].filter((d) => d.deviceId).map((d) => `${d.kind}:${d.deviceId}`));
}

/**
 * Появилось ли устройство, которого в прошлом списке не было. Повторы автозапуска идут ограниченное время (пара минут):
 * кабель или микрофон, вернувшийся позже, раньше оставлял голос выключенным, хотя «Включать голос автоматически» включено.
 */
export function deviceAppeared(before: ReadonlySet<string>, now: ReadonlySet<string>): boolean {
  return [...now].some((key) => !before.has(key));
}
