/**
 * Интеграция с Equalizer APO.
 *
 * Equalizer APO считается установленным и работающим ВНЕ приложения. Voicemod Studio
 * НЕ обрабатывает звук эквалайзером — весь EQ делает APO на уровне системы.
 * Приложение лишь учитывает APO: готовит профиль (voicemod.txt) для нужного
 * устройства и подсказывает, как правильно расставить сигнал.
 *
 *  - "after"  — APO стоит на CABLE Output (после эффектов) — итоговый голос.
 *  - "before" — APO стоит на физическом микрофоне (до эффектов).
 */
export type ApoMode = "after" | "before";

export const DEFAULT_APO_MODE: ApoMode = "after";

export const APO_MODES: { id: ApoMode; title: string; hint: string }[] = [
  { id: "after", title: "APO на CABLE Output", hint: "после эффектов · итоговый голос" },
  { id: "before", title: "APO на микрофоне", hint: "до эффектов · очистка исходного сигнала" },
];

export function isApoMode(v: unknown): v is ApoMode {
  return v === "after" || v === "before";
}

/** Устройство для строки Device: в экспортируемом профиле. */
export function defaultApoDevice(mode: ApoMode) {
  return mode === "after" ? "CABLE Output" : "";
}
