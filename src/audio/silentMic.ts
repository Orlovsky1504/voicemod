/**
 * «В эфире», а с микрофона приходит цифровой ноль: он выключен в Windows или кнопкой на гарнитуре, драйвер отдаёт
 * пустой поток. У живого микрофона даже в тихой комнате есть собственный шум, намного выше этого порога.
 */
export const SILENCE_RMS = 1e-6;
/** Сколько тишина должна длиться подряд, чтобы о ней сказать. */
export const SILENCE_MS = 8000;

/** Следит за уровнем входа: `push` возвращает `true`, когда полная тишина длится уже `SILENCE_MS`. */
export function createSilenceWatch() {
  let since: number | null = null;
  return {
    push(rms: number, now: number): boolean {
      if (rms > SILENCE_RMS) {
        since = null;
        return false;
      }
      since ??= now;
      return now - since >= SILENCE_MS;
    },
    reset() {
      since = null;
    },
  };
}
