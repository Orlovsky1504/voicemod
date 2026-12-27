import { useEffect, useState } from "react";
import { createSilenceWatch } from "./silentMic";

/**
 * `true` — с микрофона давно приходит полная тишина.
 *
 * Живёт в App, а не в боковой панели: значок в трее нужен именно тогда, когда окно скрыто и панели нет. Раньше слежение
 * сбрасывалось при скрытии окна, и значок менял «тишина с микрофона» на «голос работает», хотя в кабель шла тишина.
 * Уровни движка читаются и в скрытом окне: AudioContext продолжает работать, прямой тракт опрашивается раз в секунду.
 */
export function useSilentMic(getIn: () => number, active: boolean): boolean {
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    setSilent(false);
    if (!active) return;
    const watch = createSilenceWatch();
    const id = setInterval(() => setSilent(watch.push(getIn(), performance.now())), 500);
    return () => clearInterval(id);
  }, [getIn, active]);
  return silent;
}
