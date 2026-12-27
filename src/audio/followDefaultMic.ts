// «Микрофон по умолчанию» должен переезжать за Windows, как это уже делают вывод и прослушивание.
// Открытый поток микрофона сам на новое устройство не переходит: воткнули гарнитуру — голос продолжал браться с прежнего.

import { isAliasLike } from "./deviceAlias";
import { cleanLabel, isUnsuitableMicLabel, type DeviceLike } from "./virtualMic";

/** Название микрофона, который система сейчас считает устройством по умолчанию («» — неизвестно). */
export function defaultMicOf(inputs: readonly DeviceLike[]): string {
  return cleanLabel(inputs.find((d) => d.deviceId === "default")?.label ?? "");
}

export interface DefaultMicState {
  /** Сохранённый выбор пользователя («» или "default" — по умолчанию). */
  inputId: string;
  /** Что было микрофоном по умолчанию при запуске голоса. */
  startedWith: string;
  inputs: readonly DeviceLike[];
  /** Прямой тракт: после обрыва он сам открывает новый «по умолчанию», и страница обязана это учесть. */
  live: boolean;
}

/** Название нового микрофона по умолчанию, на который пора перейти, или «». */
export function movedDefaultMic({ inputId, startedWith, inputs, live }: DefaultMicState): string {
  if (inputId && inputId !== "default") return "";
  const def = inputs.find((d) => d.deviceId === "default");
  const now = defaultMicOf(inputs);
  if (!def || !now || !startedWith || now === startedWith) return "";
  // кабель или «Стерео микшер» по умолчанию — переходить на них нельзя (петля, звук колонок)
  if (isUnsuitableMicLabel(def.label)) return "";
  // веб-движок: прежний микрофон отключили — это обрыв, о нём сообщает сам движок; молча менять микрофон не нужно
  if (!live && !isUnsuitableMicLabel(startedWith) && !inputs.some((d) => !isAliasLike(d) && cleanLabel(d.label) === startedWith)) return "";
  return now;
}
