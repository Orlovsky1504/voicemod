// Что делает мастер «Создать виртуальный микрофон», когда кабель найден, и что он при этом сообщает о голосе.
// Отдельный модуль без React и Web Audio — чтобы поведение покрывалось тестами.

export interface VoiceState {
  /** Движок запущен (в том числе в тестовом режиме без кабеля). */
  running: boolean;
  /** Запущен тестовый режим: голос слышен только в прослушивании, в кабель не идёт. */
  preview: boolean;
  /** Идёт запуск/остановка. */
  busy: boolean;
}

export type WizardAction = "none" | "start" | "leave-preview";

/**
 * Кабель найден и маршрут настроен — что сделать с голосом:
 *  - не запущен → запустить через виртуальный микрофон;
 *  - идёт тест без кабеля → перезапустить его через кабель (раньше мастер ничего не делал, а голос оставался в тесте);
 *  - уже идёт через кабель или сейчас что-то запускается → ничего.
 */
export function wizardActionOnCableReady(s: VoiceState): WizardAction {
  if (s.busy) return "none";
  if (s.running && s.preview) return "leave-preview";
  if (!s.running) return "start";
  return "none";
}

/** Голос реально идёт в виртуальный микрофон (тест без кабеля — нет): так мастер решает, писать ли «голос идёт в микрофон». */
export function voiceIsLive(s: Pick<VoiceState, "running" | "preview">): boolean {
  return s.running && !s.preview;
}
