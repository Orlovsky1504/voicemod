import { useMemo } from "react";
import { Card, Select, Toggle } from "./ui";
import { cn } from "@/utils/cn";
import { cleanLabel, findVirtualSink, isAliasDevice, isVirtualLabel, pairedMicName } from "@/audio/virtualMic";

interface Props {
  running: boolean;
  bypass: boolean;
  outputs: MediaDeviceInfo[];
  outputId: string;
  setOutputId: (v: string) => void;
  virtualOnly: boolean;
  setVirtualOnly: (v: boolean) => void;
  /** Название физического микрофона, который реально захвачен (после запуска). */
  micLabel: string;
  /** Название устройства виртуального микрофона, в которое реально идёт голос (после запуска). */
  sinkLabel: string;
}

const Node = ({ icon, title, sub, on }: { icon: string; title: string; sub: string; on?: boolean }) => (
  <div className={cn("min-w-0 flex-1 rounded-xl border px-2 py-2 text-center", on ? "border-emerald-400/40 bg-emerald-500/10" : "border-white/10 bg-black/20")}>
    <div className="text-lg leading-none">{icon}</div>
    <div className="mt-1 truncate text-[11px] font-medium text-zinc-200" title={title}>{title}</div>
    <div className="truncate text-[10px] text-zinc-500" title={sub}>{sub}</div>
  </div>
);

const Arrow = ({ on }: { on: boolean }) => <span className={cn("shrink-0 text-sm", on ? "text-emerald-300" : "text-zinc-600")}>→</span>;

export function VirtualMicCard({ running, bypass, outputs, outputId, setOutputId, virtualOnly, setVirtualOnly, micLabel, sinkLabel }: Props) {
  const sinks = useMemo(() => outputs.filter((d) => !isAliasDevice(d)), [outputs]);
  const virtual = useMemo(() => sinks.filter((d) => isVirtualLabel(d.label)), [sinks]);
  const others = useMemo(() => sinks.filter((d) => !isVirtualLabel(d.label)), [sinks]);
  const found = findVirtualSink(outputs);
  const selected = outputs.find((d) => d.deviceId === outputId);
  const selectedLabel = selected ? cleanLabel(selected.label) : "";
  const shown = running && sinkLabel ? sinkLabel : selectedLabel || (found ? cleanLabel(found.label) : "");
  const micForApps = pairedMicName(shown);
  const looksVirtual = !selected || isVirtualLabel(selected.label);

  return (
    <Card
      title="Виртуальный микрофон"
      right={
        <span className={cn("flex items-center gap-1.5 text-xs", running ? "text-emerald-300" : found ? "text-zinc-400" : "text-amber-300")}>
          <span className={cn("h-2 w-2 rounded-full", running ? "animate-pulse bg-emerald-400" : found ? "bg-zinc-500" : "bg-amber-400")} />
          {running ? "голос идёт в кабель" : found ? "кабель найден" : "кабель не найден"}
        </span>
      }
    >
      <div className="flex items-stretch gap-1">
        <Node icon="🎙" title={micLabel || "Микрофон"} sub="захват" on={running} />
        <Arrow on={running} />
        <Node icon="🎛️" title="Voicemod Studio" sub={bypass ? "без эффектов" : "эффекты"} on={running} />
        <Arrow on={running} />
        <Node icon="🔌" title={micForApps || "CABLE Output"} sub="виртуальный микрофон" on={running} />
      </div>
      <p className="mt-2 text-xs leading-relaxed text-zinc-400">
        Весь звук основного микрофона — и с эффектами, и «чистый» — идёт через отдельное виртуальное устройство. В Discord / OBS / игре выберите микрофоном{" "}
        <b className="text-fuchsia-200">{micForApps || "CABLE Output"}</b>, а не физический микрофон.
      </p>

      <div className="mt-3 space-y-3">
        <div>
          <div className="mb-1 text-xs text-zinc-400">Куда отдавать голос (воспроизведение виртуального кабеля)</div>
          <Select value={outputId} onChange={setOutputId}>
            {!virtualOnly && <option value="">Системный выход по умолчанию</option>}
            {virtualOnly && !selected && <option value="">{found ? "Выберите устройство…" : "Кабель не найден"}</option>}
            {virtual.length > 0 && (
              <optgroup label="Виртуальные кабели">
                {virtual.map((d, i) => (
                  <option key={d.deviceId + i} value={d.deviceId}>{cleanLabel(d.label) || `Кабель ${i + 1}`}</option>
                ))}
              </optgroup>
            )}
            {others.length > 0 && (
              <optgroup label="Другие устройства (не виртуальный микрофон)">
                {others.map((d, i) => (
                  <option key={d.deviceId + i} value={d.deviceId}>{cleanLabel(d.label) || `Выход ${i + 1}`}</option>
                ))}
              </optgroup>
            )}
          </Select>
          {found && outputId !== found.deviceId && (
            <button onClick={() => setOutputId(found.deviceId)} className="mt-1 text-xs text-fuchsia-300 hover:underline">
              Найден «{cleanLabel(found.label)}» — выбрать
            </button>
          )}
          {!looksVirtual && (
            <p className="mt-1 text-[11px] text-amber-300">Это не похоже на виртуальный кабель — другие приложения не смогут «услышать» этот выход как микрофон.</p>
          )}
        </div>

        <Toggle
          checked={virtualOnly}
          onChange={setVirtualOnly}
          label="Только через виртуальный микрофон"
          hint="Голос никогда не играет в динамики по умолчанию; без кабеля запуск не начнётся"
        />

        {!found && (
          <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-100">
            Виртуальное устройство в системе не найдено. Приложение не может создать его само (нужен драйвер), поэтому установите бесплатный
            <b> VB-CABLE</b> (vb-audio.com/Cable), перезагрузите компьютер — «CABLE Input» подхватится автоматически.
          </div>
        )}
      </div>
    </Card>
  );
}
