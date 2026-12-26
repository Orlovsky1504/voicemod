// Голос остановился из-за пропавшего устройства: баннер «подключите…» не должен висеть, когда оно уже вернулось.

import { cleanLabel, isAliasDevice, type DeviceLike } from "./virtualMic";

export interface LostDevice {
  kind: "mic" | "cable";
  /** Название пропавшего устройства (как в `cleanLabel`). */
  label: string;
  /** Текст ошибки, показанной при остановке: если на экране уже другой, следить незачем. */
  message: string;
  /** Отсутствие устройства действительно видели в списке. */
  gone: boolean;
}

/**
 * Что изменилось по новому списку устройств: `gone` — теперь видно, что устройства нет; `back` — оно вернулось;
 * `wait` — ничего. «Вернулось» возможно только после увиденного отсутствия: событие обрыва дорожки приходит раньше,
 * чем обновляется список, и в старом списке пропавшее устройство ещё значится.
 */
export function stepLost(lost: LostDevice, inputs: readonly DeviceLike[], outputs: readonly DeviceLike[]): "gone" | "back" | "wait" {
  const list = lost.kind === "mic" ? inputs : outputs;
  // без названий (нет разрешения) судить не о чем
  if (!lost.label || (list.length > 0 && !list.some((d) => d.label))) return "wait";
  const present = list.some((d) => !isAliasDevice(d) && cleanLabel(d.label) === lost.label);
  if (!present) return lost.gone ? "wait" : "gone";
  return lost.gone ? "back" : "wait";
}
