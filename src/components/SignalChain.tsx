import { ReactNode } from "react";
import { MergedEntry, getProcessor, isDeviceLevelPre } from "@/audio/external";
import type { RouteKind } from "@/audio/routeKind";
import { cableGuide, hostOs } from "@/utils/platform";
import { cn } from "@/utils/cn";

interface Props {
  running: boolean;
  /** Устройство пропало, идёт восстановление: это не «ещё не запущено». */
  recovering?: boolean;
  /** Тестовый режим: голос слышен только в прослушивании, в кабель и приложения не идёт. */
  preview?: boolean;
  bypass: boolean;
  /** Микрофон выключен кнопкой: по тракту идёт тишина. */
  muted?: boolean;
  /** С микрофона приходит полная тишина: тракт собран, но звука по нему нет. */
  silent?: boolean;
  /** Название захваченного (или выбранного) микрофона. */
  micLabel: string;
  /** Это не выбранный микрофон, а запасной (выбранный не подключён). */
  backupMic?: boolean;
  /** В системе нет ни одного микрофона. */
  noMicrophone?: boolean;
  /** Устройства вывода ещё не названы (нет доступа к микрофону): есть ли кабель, неизвестно. */
  unchecked?: boolean;
  /** Что выбирать микрофоном в Discord/OBS (парное устройство кабеля). */
  appMicLabel: string;
  /** Куда голос уходит на самом деле: в кабель, в обычное устройство вывода или только в тест. */
  routeKind?: RouteKind;
  /** Название выбранного устройства вывода (для показа, когда это не кабель). */
  sinkName?: string;
  /** Включён «Шум эфира»: при молчащем микрофоне на выходе не тишина, а он. */
  airNoise?: boolean;
  pre: MergedEntry[];
  post: MergedEntry[];
  /** Подавитель щелчков клавиатуры и мыши включён. */
  clickGate?: boolean;
  /** Выбран «Оригинал»: голос идёт без эффектов. */
  noEffects?: boolean;
  /** Устройства видны (есть метки), но виртуального кабеля среди них нет — схема не должна выдавать «CABLE Output» за существующее. */
  cableMissing?: boolean;
  onOpenExternal: () => void;
  /** Тест без кабеля, а прослушивание выключено или не открылось: голос не слышен нигде. */
  previewSilent?: boolean;
  /** Прослушивание выбрано в динамики — называть этот узел «Наушники» было бы неправдой. */
  previewSpeakers?: boolean;
  /** Микрофон читается в raw-режиме: эффекты на самом устройстве (Equalizer APO, драйвер) могут обходиться. */
  rawCapture?: boolean;
}

function Node({ icon, title, sub, tone = "idle", wide }: { icon: ReactNode; title: string; sub: string; tone?: "idle" | "on" | "ext" | "warn"; wide?: boolean }) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-2.5 rounded-xl border px-3 py-2",
        wide ? "min-w-[150px] max-w-[210px]" : "min-w-[120px] max-w-[190px]",
        tone === "on" && "border-emerald-400/30 bg-emerald-500/[0.08]",
        tone === "ext" && "border-accent/30 bg-accent/[0.08]",
        tone === "warn" && "border-amber-400/40 bg-amber-500/[0.08]",
        tone === "idle" && "border-white/10 bg-white/[0.03]"
      )}
    >
      <span className="text-lg leading-none">{icon}</span>
      <span className="min-w-0">
        <span className="line-clamp-2 break-words text-xs font-medium leading-snug text-zinc-100" title={title}>{title}</span>
        <span className="block text-[11px] leading-tight text-zinc-500">{sub}</span>
      </span>
    </div>
  );
}

const Arrow = ({ on }: { on: boolean }) => (
  <svg className={cn("h-4 w-4 shrink-0", on ? "text-emerald-400" : "text-zinc-700")} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

/** Схема тракта: откуда идёт звук, что его обрабатывает и куда он приходит. */
export function SignalChain({ running, recovering = false, preview = false, bypass, muted = false, micLabel, appMicLabel, routeKind = null, sinkName = "", pre, post, clickGate = false, noEffects = false, cableMissing = false, onOpenExternal, previewSilent = false, previewSpeakers = false, rawCapture = false, backupMic = false, silent = false, airNoise = false, noMicrophone = false, unchecked = false }: Props) {
  // зелёные стрелки — только пока голос действительно проходит
  const quiet = running && !muted && silent;
  const flow = running && !muted && !quiet;
  const ext = (e: MergedEntry) => {
    const p = getProcessor(e.id);
    const bypassed = rawCapture && isDeviceLevelPre(e);
    return <Node key={e.id} icon={p.emoji} title={p.name} sub={bypassed ? "может обходиться (raw)" : e.auto ? "найдено автоматически" : "внешняя обработка"} tone={bypassed ? "warn" : "ext"} />;
  };
  return (
    <div className="mb-5 rounded-2xl border border-white/[0.08] bg-ink-800/60 p-3">
      <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:flex-wrap">
        <Node icon="🎙" title={noMicrophone ? "Микрофон" : micLabel || "Микрофон"} sub={noMicrophone ? "не найден" : quiet ? "тишина с микрофона" : backupMic ? "запасной микрофон" : "источник"} tone={noMicrophone || quiet || backupMic ? "warn" : running ? "on" : "idle"} wide />
        {pre.map((e) => (
          <div key={e.id} className="flex shrink-0 items-center gap-2">
            <Arrow on={flow} />
            {ext(e)}
          </div>
        ))}
        {clickGate && (
          <>
            <Arrow on={flow} />
            <Node icon="⌨️" title="Без щелчков" sub="клавиатура и мышь" tone={running ? "on" : "idle"} />
          </>
        )}
        <Arrow on={flow} />
        <Node icon="🎛️" title="Voicemod Studio" sub={muted ? "микрофон выключен" : bypass ? "эффекты выключены" : noEffects ? "без эффектов" : "эффекты голоса"} tone={running ? "on" : "idle"} />
        <Arrow on={flow} />
        {preview && previewSilent ? (
          <Node icon="🔇" title="Прослушивание выключено" sub="тест: голос не слышен" tone="warn" wide />
        ) : preview ? (
          <Node icon={previewSpeakers ? "🔊" : "🎧"} title={previewSpeakers ? "Прослушивание" : "Наушники"} sub="тест: только прослушивание" tone={previewSpeakers ? "warn" : "on"} wide />
        ) : routeKind === "speakers" ? (
          <Node icon="🔊" title={sinkName || "Динамики по умолчанию"} sub="не виртуальный микрофон" tone="idle" wide />
        ) : !running && cableMissing ? (
          <Node icon="🔌" title="Кабель не найден" sub={`установите ${hostOs() === "windows" ? "VB-CABLE" : cableGuide().sink}`} tone="idle" wide />
        ) : (
          <Node icon="🔌" title={appMicLabel || cableGuide().mic} sub={unchecked ? "кабель ещё не проверен" : "виртуальный микрофон"} tone={running ? "on" : "idle"} wide />
        )}
        {!preview && routeKind !== "speakers" && post.map((e) => (
          <div key={e.id} className="flex shrink-0 items-center gap-2">
            <Arrow on={flow} />
            {ext(e)}
          </div>
        ))}
        {!preview && routeKind !== "speakers" && (
          <>
            <Arrow on={flow} />
            <Node icon="💬" title="Discord · OBS · игра" sub={recovering ? "восстанавливаю устройство" : !running ? (cableMissing ? "когда появится кабель" : "после запуска") : muted ? "получают тишину" : quiet ? (airNoise ? "слышат только шум эфира" : "получают тишину") : "если выбран этот микрофон"} tone="idle" />
          </>
        )}
      </div>
      {pre.length + post.length === 0 && (
        <p className="mt-2 px-1 text-[11px] text-zinc-500">
          Сторонняя обработка не указана. Если микрофон обрабатывают NVIDIA Broadcast, Krisp{hostOs() === "windows" ? ", Equalizer APO" : ""} и т. п. —{" "}
          <button onClick={onOpenExternal} className="text-accent-2 hover:underline">
            добавьте программу
          </button>
        </p>
      )}
    </div>
  );
}
