import { useEffect, useState } from "react";
import { LatencyInfo, describeLatency } from "@/audio/latency";
import { createSilenceWatch } from "@/audio/silentMic";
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
  /** Тишину замечает эта панель; остальным местам, пишущим «всё работает», о ней тоже нужно знать. */
  onSilentChange?: (silent: boolean) => void;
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
        if (prev && next && prev.total === next.total && prev.underruns === next.underruns && prev.outputKnown === next.outputKnown) return prev;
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

/** `true` — с микрофона давно приходит полная тишина. */
function useSilentMic(getIn: () => number, active: boolean): boolean {
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    setSilent(false);
    if (!active) return;
    const watch = createSilenceWatch();
    const id = setInterval(() => {
      // в свёрнутом окне уровни не обновляются — не считаем это тишиной
      if (document.hidden) {
        watch.reset();
        return setSilent(false);
      }
      setSilent(watch.push(getIn(), performance.now()));
    }, 500);
    return () => clearInterval(id);
  }, [getIn, active]);
  return silent;
}

/** Постоянная боковая панель: что происходит со звуком прямо сейчас. */
export function LivePanel(p: Props) {
  const silent = useSilentMic(p.getIn, p.running && !p.muted && !p.recovering);
  const { onSilentChange } = p;
  useEffect(() => {
    onSilentChange?.(silent);
    // панель убрали (окно выгружено в трее) — о тишине больше ничего не известно
    return () => onSilentChange?.(false);
  }, [silent, onSilentChange]);
  const state = !p.running ? (p.busy ? "Запуск…" : "Остановлено") : p.recovering ? "Восстанавливаю устройство…" : p.muted ? "Микрофон выключен" : silent ? "Тишина с микрофона" : p.preview ? (p.previewSilent ? "Тест: прослушивание выключено" : "Тест (наушники)") : p.routeKind === "speakers" ? "В динамики (не в кабель)" : p.bypass ? "В эфире без эффектов" : p.backupMic ? "Эфир с запасного микрофона" : "В эфире";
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
        <Meter label={p.preview ? "Результат" : p.routeKind === "speakers" ? "В динамики" : "В кабель"} getValue={p.getOut} active={p.running} />
      </div>
      {silent && (
        <Notice tone="warn" className="mt-3">
          С микрофона приходит полная тишина. Проверьте, не выключен ли он в {hostOs() === "windows" ? "Windows" : "системе"} или кнопкой на гарнитуре, и тот ли микрофон выбран. Если работает шумодав и вы сейчас молчите — это нормально.
        </Notice>
      )}
      {p.running && p.monitorWarn && <Notice tone="warn" className="mt-3">{p.monitorWarn}</Notice>}
      <div className="mt-4 flex flex-wrap gap-1.5">
        {p.running ? (
          <>
            <Badge>{p.sampleRateKHz} кГц</Badge>
            {/* в тесте выхода в программы нет, а путь до наушников не измеряется — цифре нечего показывать */}
            <LatencyBadge getLatency={p.getLatency} active={p.running && !p.recovering && !p.preview} speakers={p.routeKind === "speakers"} />
          </>
        ) : (
          <Badge tone={p.unsupported || p.cableMissing ? "warn" : "neutral"}>{p.unsupported ? "запуск недоступен" : p.busy ? "запускаю…" : p.cableMissing ? "кабель не найден" : "готово к запуску"}</Badge>
        )}
        <Badge tone={p.externalCount ? "info" : "neutral"}>внешняя обработка: {p.externalCount || "нет"}</Badge>
        <Badge tone={p.noiseOn ? "warn" : "neutral"}>шумодав браузера: {p.noiseOn ? "вкл" : "выкл"}</Badge>
      </div>
    </Card>
  );
}
