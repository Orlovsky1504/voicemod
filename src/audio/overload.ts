/**
 * Слишком громкий микрофон (после усиления): пики упираются в ограничитель, и голос искажается, а приложение писало
 * «В эфире». Обычная речь — около −20 дБFS по среднему уровню; −10 дБFS и выше запаса под пики уже не оставляет.
 */
export const OVERLOAD_RMS = 0.3;
/** Сколько громких замеров нужно за окно, чтобы одиночный хлопок не считался перегрузкой. */
export const OVERLOAD_HITS = 3;
export const OVERLOAD_WINDOW_MS = 5000;

/** `push` возвращает `true`, пока за последние секунды набралось достаточно громких замеров. */
export function createOverloadWatch() {
  let hits: number[] = [];
  return {
    push(rms: number, now: number): boolean {
      hits = hits.filter((t) => now - t < OVERLOAD_WINDOW_MS);
      if (rms >= OVERLOAD_RMS) hits = [...hits.slice(1 - OVERLOAD_HITS), now];
      return hits.length >= OVERLOAD_HITS;
    },
  };
}
