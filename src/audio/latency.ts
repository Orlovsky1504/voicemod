// Расчёт индикатора «задержка ≈ N мс». Раньше число считалось из констант (запас приёмника «10 мс» независимо от того, какой он
// на самом деле, браузерный захват «10 мс», задержка вывода не учитывалась). Теперь везде, где это возможно, берётся измеренное
// значение: реальная глубина очереди приёмника, `track.getSettings().latency`, `AudioContext.outputLatency`.

import { hostOs, osName } from "@/utils/platform";

/**
 * Средняя ожидаемая задержка от блочного чтения микрофона Windows, мс. WASAPI в общем режиме отдаёт звук блоками по ≈ 10 мс:
 * первый отсчёт блока ждёт 10 мс, последний — 0, в среднем 5. Берётся, когда оболочка не сообщила период захвата.
 */
export const NATIVE_CAPTURE_BLOCK_MS = 5;
/** Если браузер не сообщил задержку захвата (`MediaTrackSettings.latency`), берётся типичный буфер Chromium — 10 мс. */
export const BROWSER_CAPTURE_FALLBACK_MS = 10;

export interface LatencyInput {
  /** `AudioContext.baseLatency` (мс). */
  baseMs: number;
  /** `AudioContext.outputLatency` (мс); 0, если браузер его не сообщает. */
  outputMs: number;
  captureMode: "native" | "browser";
  /** Период захвата Windows (мс); 0 или нет — неизвестен. */
  blockMs?: number;
  /** Измеренная средняя глубина очереди приёмника (мс); null — приёмник ещё не прислал отчёт. */
  queueMs: number | null;
  /** Задержка захвата, о которой сообщил браузер (мс); 0 — не сообщил. */
  trackMs: number;
  pitchMs: number;
  gateMs: number;
  /** Стартовый запас приёмника — на случай, если отчёта ещё нет. */
  queueFallbackMs: number;
}

export interface LatencyParts {
  /** Захват: блок WASAPI (Windows) или буфер браузера. */
  capture: number;
  /** Очередь приёмника микрофона из Windows-оболочки. */
  queue: number;
  pitch: number;
  gate: number;
  /** Буфер AudioContext (baseLatency). */
  base: number;
  /** Вывод в виртуальный кабель (outputLatency). */
  output: number;
}

export interface LatencyInfo {
  total: number;
  parts: LatencyParts;
  /** Известна ли задержка вывода: если нет — итог занижен на неё. */
  outputKnown: boolean;
  /** Сколько обрывов очереди приёмника случилось с запуска (щелчки в голосе). */
  underruns: number;
}

export function computeLatency(i: LatencyInput): Omit<LatencyInfo, "underruns"> {
  const native = i.captureMode === "native";
  const parts: LatencyParts = {
    capture: native ? (i.blockMs ? i.blockMs / 2 : NATIVE_CAPTURE_BLOCK_MS) : i.trackMs > 0 ? i.trackMs : BROWSER_CAPTURE_FALLBACK_MS,
    queue: native ? (i.queueMs ?? i.queueFallbackMs) : 0,
    pitch: i.pitchMs,
    gate: i.gateMs,
    base: i.baseMs,
    output: i.outputMs,
  };
  const total = Math.round(Object.values(parts).reduce((a, b) => a + b, 0));
  return { total, parts, outputKnown: i.outputMs > 0 };
}

/** Подпись для всплывающей подсказки: из чего сложилась задержка. */
export function describeLatency(l: LatencyInfo, speakers = false): string {
  const f = (v: number) => (Math.round(v * 10) / 10).toString().replace(".", ",");
  const rows: [string, number][] = [
    ["захват микрофона", l.parts.capture],
    ["очередь приёмника", l.parts.queue],
    ["смена тона", l.parts.pitch],
    ["подавитель щелчков", l.parts.gate],
    ["буфер аудиодвижка", l.parts.base],
    [speakers ? "вывод в устройство" : "вывод в кабель", l.parts.output],
  ];
  const lines = rows.filter(([, v]) => v > 0.05).map(([n, v]) => `${n}: ${f(v)} мс`);
  lines.push(
    speakers
      ? `не входит: буферы микшера ${osName()} и самого устройства — на слух задержка больше этой цифры`
      : `не входит: буферы самого ${hostOs() === "windows" ? "VB-CABLE" : "виртуального кабеля"} и микшера ${osName()} — полный путь до Discord заметно длиннее этой цифры`,
  );
  if (!l.outputKnown) lines.push("задержка вывода системой не сообщена — в итог не входит");
  if (l.underruns > 0) lines.push(`обрывов очереди с запуска: ${l.underruns}`);
  return lines.join("\n");
}
