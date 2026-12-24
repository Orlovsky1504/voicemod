import { isVirtualLabel } from "./virtualMic";

/**
 * Куда на самом деле уходит голос прямо сейчас:
 *  - «virtual» — в виртуальный кабель (Discord / OBS / игры его слышат);
 *  - «speakers» — в обычное устройство вывода (динамики, наушники): другие программы голос НЕ получают;
 *  - «preview» — тестовый режим: основной выход заглушён, голос слышен только в прослушивании;
 *  - null — голос не запущен.
 * Раньше интерфейс при любом запуске писал «голос идёт в кабель» — в том числе в тесте и при выводе в динамики.
 */
export type RouteKind = "virtual" | "speakers" | "preview" | null;

export function routeKindOf(s: { running: boolean; preview: boolean; virtualOnly: boolean; sinkId: string; sinkLabel: string }): RouteKind {
  if (!s.running) return null;
  if (s.preview) return "preview";
  if (isVirtualLabel(s.sinkLabel)) return "virtual";
  // название устройства не получено (нет меток), но строгий режим гарантирует именно кабель
  // название известно и это не кабель (даже в строгом режиме): голос идёт в обычное устройство — так и говорим
  if (s.sinkLabel.trim()) return "speakers";
  if (s.virtualOnly && s.sinkId) return "virtual";
  return "speakers";
}
