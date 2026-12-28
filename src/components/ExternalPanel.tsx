import { useEffect, useRef, useState } from "react";
import {
  CAPABILITY_LABELS,
  ExternalEntry,
  MergedEntry,
  NoiseDecision,
  PROCESSORS,
  ProcessingVerdict,
  ProcessorInfo,
  Stage,
  findPostCapture,
  getProcessor,
  isDeviceLevelPre,
  createLevelComparer,
} from "@/audio/external";
import { Badge, Card, Meter, Notice, Segmented, Select, Toggle } from "./ui";
import { cableMicName, cleanLabel, isAliasDevice } from "@/audio/virtualMic";
import { SAVED_UNCHECKED_LABEL, devicesUnchecked } from "@/audio/startErrors";
import { hostOs } from "@/utils/platform";
import { cn } from "@/utils/cn";

interface Props {
  manual: ExternalEntry[];
  setManual: (e: ExternalEntry[]) => void;
  merged: MergedEntry[];
  detected?: ProcessorInfo;
  noise: NoiseDecision;
  warnings: string[];
  running: boolean;
  /** Тестовый режим: голос в кабель не уходит, сравнивать «после кабеля» не с чем. */
  preview?: boolean;
  /** Голос идёт в обычное устройство вывода, а не в кабель: «после кабеля» тоже нечего измерять. */
  speakers?: boolean;
  /** Название устройства, в которое идёт голос, — чтобы предлагать именно его пару. */
  sinkLabel?: string;
  /** Устройство пропало, идёт восстановление: измерять нечего. */
  recovering?: boolean;
  muted?: boolean;
  /** Включено ли «Слушать свой голос». */
  monitor?: boolean;
  /** Микрофон читается (или будет читаться) средствами Windows — системные эффекты не обходятся. */
  nativeCapture?: boolean;
  inputs: MediaDeviceInfo[];
  /** Доступ к микрофону уже есть (названия устройств получены): пустой список входов — это «их нет», а не «не проверено». */
  devicesKnown?: boolean;
  postOn: boolean;
  setPostOn: (v: boolean) => void;
  postId: string;
  setPostId: (v: string) => void;
  monitorPost: boolean;
  setMonitorPost: (v: boolean) => void;
  getLevels: () => { input: number; output: number; post: number };
  isPostActive: () => boolean;
  getPostError: () => string;
  openHelp: () => void;
}

const STAGE_LABEL: Record<Stage, string> = { pre: "До приложения", post: "После приложения" };

const VERDICT_TONE: Record<ProcessingVerdict["state"], "ok" | "warn" | "bad" | "neutral"> = {
  level: "neutral",
  unchanged: "warn",
  nosignal: "bad",
  silent: "neutral",
  waiting: "neutral",
};

/** Сколько ждать открытия устройства «после обработки», прежде чем говорить, что чтение не работает. */
const POST_OPEN_MS = 3000;

/** Что сказать, когда голос запущен, а сигнал после кабеля не читается. */
export function postIdle(p: { recovering?: boolean; postId: string }, err: string, opening: boolean): { tone: "bad" | "warn" | "neutral"; text: string } {
  if (p.recovering) return { tone: "warn", text: "Устройство звука пропало, идёт восстановление — сейчас сравнивать нечего." };
  if (err) return { tone: "bad", text: err };
  if (!p.postId) return { tone: "bad", text: "Выберите устройство «после обработки»." };
  return opening ? { tone: "neutral", text: "Открываю устройство «после обработки»…" } : { tone: "bad", text: "Чтение сигнала после кабеля не активно." };
}

/**
 * Проверка результата: CABLE Output открывается вторым входом, поэтому приложение видит то, что реально
 * получают Discord/OBS после сторонней обработки. Сравнение долгосрочных уровней «выход приложения» и «после кабеля»
 * показывает, применяется ли обработка (не зависит от задержки кабеля).
 */
function PostCheck(p: Props) {
  const [verdict, setVerdict] = useState<ProcessingVerdict>({ state: "waiting", text: "Запустите приложение" });
  const [active, setActive] = useState(false);
  const [err, setErr] = useState("");
  /** Чтение только что запросили: прямой тракт открывает устройство в своём потоке — это ещё не отказ. */
  const [opening, setOpening] = useState(false);
  const sinkRefLabel = useRef(p.sinkLabel);
  sinkRefLabel.current = p.sinkLabel;
  const getRef = useRef(p.getLevels);
  getRef.current = p.getLevels;
  const activeRef = useRef(p.isPostActive);
  activeRef.current = p.isPostActive;
  const errRef = useRef(p.getPostError);
  errRef.current = p.getPostError;

  const auto = findPostCapture(p.inputs, p.sinkLabel);
  // сохранённого устройства сейчас нет (названия получены): без своего пункта список показывал бы «ничего не выбрано»
  const known = p.devicesKnown || !devicesUnchecked(p.inputs);
  const missing = !!p.postId && known && !p.inputs.some((d) => d.deviceId === p.postId);
  // включили чтение, а устройство ещё не выбрано — берём найденную пару кабеля, как и обещает подпись переключателя
  const toggle = (on: boolean) => {
    if (on && !p.postId && auto) p.setPostId(auto.deviceId);
    p.setPostOn(on);
  };

  useEffect(() => {
    const compare = createLevelComparer();
    let tick = 0;
    const id = setInterval(() => {
      if (document.hidden) return; // окно в трее — измерять и перерисовывать некому
      const act = activeRef.current();
      setActive((v) => (v === act ? v : act));
      if (p.running) setErr(errRef.current());
      if (!p.running || !act) {
        compare.reset();
        return;
      }
      const l = getRef.current();
      compare.push(l.output, l.post);
      if (++tick % 5 === 0) setVerdict(compare.verdict(sinkRefLabel.current));
    }, 100);
    return () => clearInterval(id);
  }, [p.running]);

  useEffect(() => {
    setOpening(false);
    if (!p.running || !p.postOn || !p.postId) return;
    setOpening(true);
    const id = setTimeout(() => setOpening(false), POST_OPEN_MS);
    return () => clearTimeout(id);
  }, [p.running, p.postOn, p.postId, p.recovering]);

  // после остановки прежний вердикт («обработка применяется…») не должен висеть до следующего замера
  useEffect(() => {
    if (!p.running) setVerdict({ state: "waiting", text: "Запустите приложение" });
  }, [p.running]);

  useEffect(() => {
    if (!p.running) setErr("");
  }, [p.running]);

  return (
    <Card
      title="Проверка результата"
      subtitle={p.postOn ? (p.running ? "Приложение читает виртуальный микрофон «после кабеля» и сравнивает уровень с тем, что отдало само" : "Сравнение начнётся после запуска: приложение прочитает виртуальный микрофон «после кабеля»") : "Выключено: включите чтение, чтобы сравнить уровень «после кабеля» с тем, что отдаёт приложение"}
    >
      <Toggle checked={p.postOn} onChange={toggle} label="Читать сигнал после кабеля" hint={`Открывает ${cableMicName(p.sinkLabel)} вторым входом — видно действие программ, стоящих «после»`} />
      {p.postOn && (
        <div className="mt-3 space-y-3">
          <Select value={p.postId} onChange={p.setPostId}>
            <option value="">Устройство «после обработки»…</option>
            {missing && <option value={p.postId}>Выбранное устройство не подключено</option>}
            {!!p.postId && !known && <option value={p.postId}>{SAVED_UNCHECKED_LABEL}</option>}
            {p.inputs.filter((d) => !isAliasDevice(d) || d.deviceId === p.postId).map((d, i) => (
              <option key={d.deviceId + i} value={d.deviceId}>{cleanLabel(d.label) || `Вход ${i + 1}`}</option>
            ))}
          </Select>
          {auto && p.postId !== auto.deviceId && (
            <button onClick={() => p.setPostId(auto.deviceId)} className="text-xs text-accent-2 hover:underline">
              Найден «{cleanLabel(auto.label)}» — выбрать
            </button>
          )}
          <Toggle checked={p.monitorPost} onChange={p.setMonitorPost} label="Слушать после обработки" hint="В наушниках — результат внешней обработки, а не выход приложения" />
          {p.monitorPost && !p.monitor && (
            <Notice tone="warn">Прослушивание выключено, поэтому ничего не слышно: включите «Слушать свой голос» в разделе «Маршрут».</Notice>
          )}
          {p.running && active && (
            <div className="space-y-2.5 rounded-xl border border-white/10 bg-black/20 p-3">
              <Meter label="После кабеля" getValue={() => getRef.current().post} active={p.running} />
              {p.recovering ? (
                <Notice tone="warn">Устройство звука пропало, идёт восстановление — сейчас сравнивать нечего.</Notice>
              ) : p.preview ? (
                <Notice tone="neutral">Тестовый режим: голос в кабель не отправляется, поэтому «после кабеля» сравнивать не с чем. Запустите через виртуальный микрофон — тогда здесь появится проверка.</Notice>
              ) : p.speakers ? (
                <Notice tone="warn">Голос сейчас идёт в обычное устройство вывода, а не в виртуальный кабель, поэтому «после кабеля» сравнивать не с чем. Выберите кабель в разделе «Маршрут».</Notice>
              ) : p.muted ? (
                <Notice tone="neutral">Микрофон выключен кнопкой — сравнивать нечего.</Notice>
              ) : (
                <Notice tone={VERDICT_TONE[verdict.state]}>{verdict.text}</Notice>
              )}
            </div>
          )}
          {p.running && !active && (
            <Notice tone={postIdle(p, err, opening).tone}>{postIdle(p, err, opening).text}</Notice>
          )}
        </div>
      )}
    </Card>
  );
}

export function ExternalPanel(p: Props) {
  const isOn = (id: string) => p.merged.some((e) => e.id === id);
  const entry = (id: string) => p.merged.find((e) => e.id === id);

  const toggle = (info: ProcessorInfo, on: boolean) => {
    if (on) p.setManual([...p.manual.filter((e) => e.id !== info.id), { id: info.id, stage: info.defaultStage }]);
    else p.setManual(p.manual.filter((e) => e.id !== info.id));
  };
  const setStage = (id: ExternalEntry["id"], stage: Stage) => p.setManual(p.manual.map((e) => (e.id === id ? { ...e, stage } : e)));

  const deviceLevel = p.merged.filter(isDeviceLevelPre);

  return (
    <div className="space-y-5">
      <Card
        title="Сторонняя обработка микрофона"
        subtitle="Отметьте программы, которые уже обрабатывают ваш голос. Приложение подстроится: не станет дублировать шумоподавление и покажет полную схему тракта"
      >
        {p.detected && (
          <Notice tone="info" className="mb-4">
            По названию микрофона найдено: <b>{p.detected.name}</b> — добавлено автоматически (до приложения).
          </Notice>
        )}
        <div className="grid gap-3 md:grid-cols-2">
          {/* Equalizer APO существует только в Windows; уже отмеченный остаётся виден, чтобы его можно было выключить */}
          {PROCESSORS.filter((info) => info.id !== "apo" || hostOs() === "windows" || isOn(info.id)).map((info) => {
            const e = entry(info.id);
            const on = isOn(info.id);
            const auto = !!e?.auto;
            return (
              <div
                key={info.id}
                className={cn("rounded-xl border p-3.5 transition", on ? "border-accent/40 bg-accent/[0.07]" : "border-white/[0.08] bg-white/[0.02]")}
              >
                <div className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-lg">{info.emoji}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-semibold text-zinc-100">{info.name}</span>
                      {auto && <Badge tone="info">авто</Badge>}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">{info.hint}</p>
                    {info.caps.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {info.caps.map((c) => (
                          <Badge key={c}>{CAPABILITY_LABELS[c]}</Badge>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={info.name}
                    disabled={auto}
                    onClick={() => toggle(info, !on)}
                    className={cn("relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition disabled:cursor-not-allowed", on ? "bg-gradient-to-r from-accent to-accent-2" : "bg-zinc-700", auto && "opacity-70")}
                  >
                    <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all", on ? "left-[22px]" : "left-0.5")} />
                  </button>
                </div>
                {on && e && !auto && info.stages.length > 1 && (
                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                    <span className="text-xs text-zinc-500">Где стоит</span>
                    <Segmented
                      size="sm"
                      value={e.stage}
                      onChange={(s) => setStage(info.id, s)}
                      options={info.stages.map((s) => ({ id: s, label: STAGE_LABEL[s] }))}
                    />
                  </div>
                )}
                {on && e && (auto || info.stages.length === 1) && (
                  <div className="mt-3 border-t border-white/[0.06] pt-3 text-xs text-zinc-500">Стоит {e.stage === "pre" ? "до" : "после"} приложения</div>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-2">
        <Card title="Что приложение учитывает" subtitle="Автоматические решения на основе вашего списка">
          <ul className="space-y-3 text-sm">
            <li className="flex gap-3">
              <span className="mt-0.5">{p.noise.suppressedByExternal ? "🛑" : "✅"}</span>
              <span className="text-zinc-300">
                Шумоподавление браузера:{" "}
                {p.noise.by.length > 0 ? (
                  <>
                    <b className="text-emerald-300">выключено</b> — шумы убирает {p.noise.by.join(", ")}.
                  </>
                ) : (
                  <>управляется вами в разделе «Маршрут».</>
                )}
              </span>
            </li>
            <li className="flex gap-3">
              <span className="mt-0.5">✅</span>
              <span className="text-zinc-300">Автоусиление и эхоподавление браузера всегда выключены — их делают внешние программы или вы вручную.</span>
            </li>
            <li className="flex gap-3">
              <span className="mt-0.5">{p.merged.length ? "✅" : "➖"}</span>
              <span className="text-zinc-300">
                {p.merged.length
                  ? `Учтено внешних программ: ${p.merged.length} (до: ${p.merged.filter((e) => e.stage === "pre").length}, после: ${p.merged.filter((e) => e.stage === "post").length}).`
                  : "Внешняя обработка не указана — приложение считает микрофон «сырым»."}
              </span>
            </li>
          </ul>
          {p.warnings.length > 0 && (
            <div className="mt-4 space-y-2">
              {p.warnings.map((w) => (
                <Notice key={w} tone="warn">{w}</Notice>
              ))}
            </div>
          )}
          {deviceLevel.length > 0 && hostOs() === "windows" && (
            <Notice tone="neutral" className="mt-4">
              {deviceLevel.map((e) => getProcessor(e.id).name).join(", ")} — обработка прямо на устройстве.{" "}
              {p.nativeCapture
                ? "Приложение читает микрофон средствами Windows, поэтому такие эффекты не обходятся. Действуют ли они на самом деле, приложение не проверяет — убедитесь на слух или прочтите"
                : "Chromium открывает микрофон в «raw»-режиме и обходит такие эффекты. Проверьте на слух и прочтите"}{" "}
              <button onClick={p.openHelp} className="font-medium text-accent-2 hover:underline">
                справку
              </button>
              .
            </Notice>
          )}
        </Card>

        <PostCheck {...p} />
      </div>
    </div>
  );
}
