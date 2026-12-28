import { useEffect, useState } from "react";
import { LatencyInfo, describeLatency } from "@/audio/latency";
import { createOverloadWatch } from "@/audio/overload";
import type { RouteKind } from "@/audio/routeKind";
import { hostOs } from "@/utils/platform";
import { Badge, Card, Meter, Notice, Spectrum, StatusDot } from "./ui";

interface Props {
  running: boolean;
  /** Идёт запуск: это уже не «остановлено», но ещё и не эфир. */
  busy?: boolean;
  /** Выбранный микрофон не подключён, голос берётся с другого. */
  backupMic?: boolean;
  /** Устройство пропало, идёт восстановление: голос сейчас никуда не идёт. */
  recovering?: boolean;
  preview?: boolean;
  /** Тест, а прослушивание выключено или не открылось: голос не слышен нигде. */
  previewSilent?: boolean;
  /** Строгий режим, а виртуального кабеля нет: запуск не получится. */
  cableMissing?: boolean;
  /** В системе нет ни одного микрофона — «готово к запуску» было бы неправдой. */
  noMicrophone?: boolean;
  /** Страница не может получить микрофон или звуковой движок — запуск невозможен. */
  unsupported?: boolean;
  /** Куда реально уходит голос (кабель / динамики / тест). */
  routeKind?: RouteKind;
  bypass: boolean;
  muted: boolean;
  getSpectrum: () => Uint8Array | null;
  getIn: () => number;
  getOut: () => number;
  sampleRateKHz: number;
  /** Текущая задержка (измеренная движком); опрашивается раз в полсекунды, чтобы цифра не была «застывшей». */
  getLatency: () => LatencyInfo | null;
  externalCount: number;
  noiseOn: boolean;
  /** Почему прослушивание не работает (пусто — всё в порядке или оно выключено). */
  monitorWarn?: string;
  /** Прослушивание идёт в динамики — см. monitorSpeakerHint. */
  speakerHint?: string;
  /** С микрофона приходит полная тишина (замечает App — см. useSilentMic). */
  silent?: boolean;
  /** Включён «Шум эфира»: при молчащем микрофоне на выходе не тишина, а он. */
  airNoise?: boolean;
  /** Усиление микрофона в приложении, дБ: от него зависит, что советовать при перегрузке. */
  inputGain?: number;
}

/** Микрофон слишком громкий — см. overload.ts. */
function useOverload(getIn: () => number, active: boolean): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    setOver(false);
    if (!active) return;
    const watch = createOverloadWatch();
    const id = setInterval(() => { if (!document.hidden) setOver(watch.push(getIn(), performance.now())); }, 200);
    return () => clearInterval(id);
  }, [getIn, active]);
  return over;
}

/** Значок «задержка ≈ N мс»: значения живые (очередь приёмника, вывод), поэтому читаются по таймеру, а не при каждой перерисовке. */
function LatencyBadge({ getLatency, active, speakers }: { getLatency: () => LatencyInfo | null; active: boolean; speakers: boolean }) {
  const [info, setInfo] = useState<LatencyInfo | null>(null);
  useEffect(() => {
    if (!active) {
      setInfo(null);
      return;
    }
    // окно спрятано в трей — таймеры не притормаживаются (см. аргументы WebView2), поэтому лишнюю работу пропускаем сами
    const tick = () =>
      document.hidden ? undefined : setInfo((prev) => {
        const next = getLatency();
        // сравнивается вся подсказка: сумма может остаться той же, а слагаемые — поменяться
        if (prev && next && prev.total === next.total && describeLatency(prev) === describeLatency(next)) return prev;
        return next;
      });
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [getLatency, active]);
  if (!info) return null;
  return (
    <Badge title={describeLatency(info, speakers)} tone={info.underruns > 0 ? "warn" : "neutral"}>
      в программе ≈ {info.total} мс{info.outputKnown ? "" : "+"}
    </Badge>
  );
}

/** Подпись шкалы выхода: «В кабель» — только когда кабель есть и голос идёт (или пойдёт) в него. */
export function outputMeterLabel(p: { running: boolean; preview?: boolean; routeKind?: RouteKind; cableMissing?: boolean }): string {
  if (p.preview) return "Результат";
  if (p.routeKind === "speakers") return "В динамики";
  return !p.running && p.cableMissing ? "Выход" : "В кабель";
}

/** Постоянная боковая панель: что происходит со звуком прямо сейчас. */
export function LivePanel(p: Props) {
  const silent = !!p.silent;
  const overload = useOverload(p.getIn, p.running && !p.muted && !p.recovering);
  const state = !p.running ? (p.busy ? "Запуск…" : "Остановлено") : p.recovering ? "Восстанавливаю устройство…" : p.muted ? "Микрофон выключен" : silent ? "Тишина с микрофона" : p.preview ? (p.previewSilent ? "Тест: прослушивание выключено" : p.speakerHint ? "Тест: прослушивание" : "Тест (наушники)") : p.routeKind === "speakers" ? "В динамики (не в кабель)" : p.bypass ? "В эфире без эффектов" : p.backupMic ? "Эфир с запасного микрофона" : "В эфире";
  return (
    <Card
      title="Студия"
      right={
        <span className="flex items-center gap-2 whitespace-nowrap text-xs text-zinc-300">
          <StatusDot on={p.running && !p.muted && !p.recovering && !p.previewSilent && !silent} pulse />
          {state}
        </span>
      }
    >
      <div className="rounded-xl border border-white/[0.06] bg-black/30 p-3">
        <Spectrum getData={p.getSpectrum} active={p.running} className="h-28" />
      </div>
      <div className="mt-4 space-y-2.5">
        <Meter label="Микрофон" getValue={p.getIn} active={p.running} />
        <Meter label={outputMeterLabel(p)} getValue={p.getOut} active={p.running} />
      </div>
      {silent && (
        <Notice tone="warn" className="mt-3">
          С микрофона приходит полная тишина. Проверьте, не выключен ли он в {hostOs() === "windows" ? "Windows" : "системе"} или кнопкой на гарнитуре, и тот ли микрофон выбран. Если работает шумодав и вы сейчас молчите — это нормально.
          {p.airNoise && " Шкала выхода при этом не на нуле: это «Шум эфира» из настроек голоса, а не микрофон."}
        </Notice>
      )}
      {overload && (
        <Notice tone="warn" className="mt-3">
          Сигнал с микрофона очень громкий — голос может искажаться. {(p.inputGain ?? 0) > 0 ? "Убавьте «Усиление микрофона» в разделе «Маршрут»." : `Убавьте громкость микрофона в ${hostOs() === "windows" ? "Windows" : "системе"} или отодвиньте его.`}
        </Notice>
      )}
      {p.running && p.speakerHint && <Notice tone="warn" className="mt-3">{p.speakerHint}</Notice>}
      {p.running && p.monitorWarn && <Notice tone="warn" className="mt-3">{p.monitorWarn}</Notice>}
      <div className="mt-4 flex flex-wrap gap-1.5">
        {p.running ? (
          <>
            <Badge>{String(p.sampleRateKHz).replace(".", ",")} кГц</Badge>
            {/* в тесте выхода в программы нет, а путь до наушников не измеряется — цифре нечего показывать */}
            <LatencyBadge getLatency={p.getLatency} active={p.running && !p.recovering && !p.preview} speakers={p.routeKind === "speakers"} />
          </>
        ) : (
          <Badge tone={p.unsupported || p.noMicrophone || p.cableMissing ? "warn" : "neutral"}>{p.unsupported ? "запуск недоступен" : p.busy ? "запускаю…" : p.noMicrophone ? "микрофон не найден" : p.cableMissing ? "кабель не найден" : "готово к запуску"}</Badge>
        )}
        <Badge tone={p.externalCount ? "info" : "neutral"}>внешняя обработка: {p.externalCount || "не указана"}</Badge>
        <Badge tone={p.noiseOn ? "warn" : "neutral"}>шумодав браузера: {p.noiseOn ? "вкл" : "выкл"}</Badge>
      </div>
    </Card>
  );
}
