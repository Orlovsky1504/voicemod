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
import { cleanApoValue } from "@/utils/safe";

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

/**
 * Найти среди устройств записи «возврат» виртуального кабеля — то, что слышат Discord/OBS
 * после Equalizer APO (CABLE Output, Voicemeeter Out и т.п.).
 */
export function findApoReturn<T extends { label: string }>(inputs: T[]): T | undefined {
  return inputs.find((d) => /cable output|voicemeeter.*out|vb-audio/i.test(d.label));
}

/** Тестовый профиль: заметное ослабление сигнала — по нему видно, применяется ли APO вообще. */
export function buildApoTestProfile(device: string, preampDb = -20): string {
  const dev = cleanApoValue(device);
  const db = Number.isFinite(preampDb) ? Math.max(-40, Math.min(0, Math.round(preampDb))) : -20;
  return [
    "# Voicemod Studio — тест Equalizer APO",
    "# Если APO работает, уровень сигнала на устройстве упадёт на ровно столько дБ.",
    "# После проверки удалите этот файл или уберите Include из config.txt.",
    ...(dev ? [`Device: ${dev}`] : []),
    `Preamp: ${db} dB`,
    "",
  ].join("\n");
}

export interface ApoVerdict {
  state: "silent" | "waiting" | "bypassed" | "applied" | "nosignal";
  text: string;
}

/**
 * Оценка по разнице энергий «выход приложения → CABLE Input» и «CABLE Output после APO».
 * outDb / apoDb — долгосрочные уровни в дБFS (или -Infinity, если тишина).
 */
export function apoVerdict(outDb: number, apoDb: number): ApoVerdict {
  if (!Number.isFinite(outDb) || outDb < -55) {
    return { state: "silent", text: "Говорите в микрофон — нужен сигнал для измерения" };
  }
  if (!Number.isFinite(apoDb) || apoDb < -80) {
    return { state: "nosignal", text: "В CABLE Output тишина: выберите «CABLE Input» как выход приложения" };
  }
  const delta = apoDb - outDb;
  if (Math.abs(delta) < 0.7) {
    return { state: "bypassed", text: "APO не меняет сигнал: не включён на этом устройстве или профиль плоский" };
  }
  return { state: "applied", text: `APO применяется: ${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(1)} дБ относительно выхода приложения` };
}
