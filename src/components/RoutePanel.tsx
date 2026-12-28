import { cableGuide, hostOs, osName } from "@/utils/platform";
import { useMemo } from "react";
import { Badge, Card, Field, Notice, Select, Slider, Toggle } from "./ui";
import { NoiseDecision, ProcessorInfo, detectProcessor, getProcessor } from "@/audio/external";
import type { RouteKind } from "@/audio/routeKind";
import { SAVED_UNCHECKED_LABEL, devicesUnchecked } from "@/audio/startErrors";
import { cleanLabel, findVirtualSink, isAliasDevice, isVirtualLabel, monitorHitsVirtualMic, pairedMicName, sinkRef, wouldLoop } from "@/audio/virtualMic";

interface MicProcessing {
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  echoCancellation?: boolean;
}

interface Props {
  running: boolean;
  /** Микрофоны для выбора (без кабелей, «Стерео микшера» и системных алиасов). */
  mics: MediaDeviceInfo[];
  outputs: MediaDeviceInfo[];
  inputId: string;
  /** Микрофон, который реально берётся при выборе «По умолчанию» (пусто — неизвестен). */
  defaultMicName?: string;
  setInputId: (v: string) => void;
  outputId: string;
  setOutputId: (v: string) => void;
  virtualOnly: boolean;
  setVirtualOnly: (v: boolean) => void;
  monitor: boolean;
  setMonitor: (v: boolean) => void;
  monitorId: string;
  setMonitorId: (v: string) => void;
  monitorWarn: string;
  /** Прослушивание выбрано в динамики — см. monitorSpeakerHint. */
  speakerHint?: string;
  /** В системе нет ни одного микрофона. */
  noMicrophone?: boolean;
  /** Сохранённый микрофон сейчас не подключён. */
  inputMissing?: boolean;
  /** Сохранённое устройство вывода сейчас не подключено. */
  outputMissing?: boolean;
  inputGain: number;
  setInputGain: (v: number) => void;
  noiseSuppression: boolean;
  setNoiseSuppression: (v: boolean) => void;
  noise: NoiseDecision;
  /** Программа, обработавшая выбранный микрофон (определена по названию устройства). */
  detected?: ProcessorInfo;
  /** Что браузер реально применил к микрофону (после запуска). */
  micProcessing: MicProcessing;
  /** Приложение — Windows-версия, где микрофон можно читать в обычном режиме (Equalizer APO работает). */
  nativeAvail: boolean;
  nativeCapture: boolean;
  setNativeCapture: (v: boolean) => void;
  /** Прямой звуковой тракт (без Web Audio). */
  directEngine?: boolean;
  setDirectEngine?: (v: boolean) => void;
  /** Голос сейчас идёт по прямому тракту. */
  live?: boolean;
  /** Как микрофон читается сейчас (после запуска). */
  captureMode: "native" | "browser" | null;
  captureNote: string;
  nativeDevice: string;
  /** Название устройства виртуального микрофона, в которое идёт голос (после запуска). */
  sinkLabel: string;
  /** Куда голос уходит на самом деле (после запуска). */
  routeKind: RouteKind;
  /** Устройство пропало, идёт восстановление: голос сейчас никуда не идёт. */
  recovering?: boolean;
  /** Микрофон выключен кнопкой: в кабель идёт тишина. */
  muted?: boolean;
  /** С микрофона приходит полная тишина: в кабель идёт она же. */
  silent?: boolean;
  /** Включён «Шум эфира»: при молчащем микрофоне на выходе не тишина, а он. */
  airNoise?: boolean;
  onOpenExternal: () => void;
  /** Мастер «Создать виртуальный микрофон». */
  onCreateVirtualMic: () => void;
}

function BrowserFx({ label, value, expected }: { label: string; value: boolean | undefined; expected: boolean }) {
  if (value === undefined) return <Badge>{label}: н/д</Badge>;
  const ok = value === expected;
  return (
    <Badge tone={ok ? "ok" : "warn"}>
      {label}: {value ? "вкл" : "выкл"}
    </Badge>
  );
}

export function RoutePanel(p: Props) {
  const os = hostOs();
  const guide = cableGuide(os);
  const normal = useMemo(() => p.mics.filter((d) => !detectProcessor(d.label)), [p.mics]);
  const processed = useMemo(() => p.mics.filter((d) => !!detectProcessor(d.label)), [p.mics]);

  const sinks = useMemo(() => p.outputs.filter((d) => !isAliasDevice(d)), [p.outputs]);
  const virtual = useMemo(() => sinks.filter((d) => isVirtualLabel(d.label)), [sinks]);
  const others = useMemo(() => sinks.filter((d) => !isVirtualLabel(d.label)), [sinks]);
  const found = findVirtualSink(p.outputs);
  // пока нет доступа к микрофону, браузер не называет устройства (или не отдаёт их вовсе): есть ли кабель — неизвестно
  const unchecked = !p.outputs.some((d) => d.label);
  const selected = p.outputs.find((d) => d.deviceId === p.outputId);
  // без строгого режима пустой выбор — это системный выход: раньше здесь подставлялось название кабеля и совет выбрать «CABLE Output»
  const toDefault = !p.virtualOnly && (!p.outputId || !!p.outputMissing);
  const defaultLabel = cleanLabel(p.outputs.find((d) => d.deviceId === "default")?.label ?? "");
  const shown =
    p.running && p.sinkLabel
      ? p.sinkLabel
      : toDefault
        ? defaultLabel || "Системный выход по умолчанию"
        : selected ? cleanLabel(selected.label) : found ? cleanLabel(found.label) : "";
  const micForApps = pairedMicName(shown);
  // микрофон той же программы, в которую идёт голос (VoiceMeeter Output при выходе VoiceMeeter Input), дал бы петлю — не советуем
  const suggestion = p.detected ? undefined : processed.find((d) => d.deviceId !== p.inputId && !isAliasDevice(d) && !wouldLoop(d.label, shown));
  // в советах — тот кабель, что реально есть в системе: с одним VoiceMeeter «выберите CABLE Input» было нечего выбирать
  const pickSink = found ? cleanLabel(found.label) : guide.sink;
  const pickMic = (found && pairedMicName(cleanLabel(found.label))) || guide.mic;
  const noCable = !found && !unchecked;
  // прослушивание попадает в тот же кабель, что и голос (в том числе когда кабель — системный выход) — это петля
  const sink = toDefault ? sinkRef("", defaultLabel) : p.outputId;
  const monitorLoop = monitorHitsVirtualMic(p.monitorId, sink, p.outputs);

  // до доступа к микрофону у устройств нет ни названий, ни id: сохранённое в списках не найти, но это не «отключено»
  const micUnchecked = !!p.inputId && p.inputId !== "default" && p.inputId !== "communications" && devicesUnchecked(p.mics);
  const sinkUnchecked = !p.virtualOnly && !!p.outputId && unchecked;
  // «показать настройки» — только когда голос уже идёт в кабель: с динамиков и из теста кнопка меняет маршрут
  const onCable = p.running && p.routeKind === "virtual";

  const fx = p.micProcessing;
  // подзаголовок карточки маршрута — по тому, куда голос идёт (или пойдёт) на самом деле, а не общее обещание про кабель
  const routeSubtitle = p.recovering
    ? "Устройство звука пропало, идёт восстановление — сейчас голос никуда не идёт"
    : p.routeKind === "preview"
      ? "Сейчас тест: голос в кабель не идёт, Discord / OBS / игры его не получают"
      : p.routeKind === "speakers"
        ? "Сейчас голос идёт не в кабель — Discord / OBS / игры его не получают"
        : !p.running && !p.virtualOnly && !isVirtualLabel(shown)
          ? "При запуске голос пойдёт в обычное устройство вывода, а не в кабель"
          : !p.running && p.virtualOnly && !found && p.outputs.some((d) => d.label)
            ? "Кабель не найден — запуск не начнётся, пока он не появится"
            : p.running && p.muted
            ? "Микрофон выключен кнопкой — в кабель сейчас идёт тишина"
            : p.running && p.silent
              ? p.airNoise
                ? "С микрофона приходит полная тишина — в кабель сейчас идёт только шум эфира"
                : "С микрофона приходит полная тишина — она же сейчас идёт в кабель"
            : p.running
              ? "Весь голос уходит в виртуальный кабель, а Discord / OBS / игры берут его оттуда"
              : "После запуска весь голос пойдёт в виртуальный кабель, а Discord / OBS / игры возьмут его оттуда";
  const unexpectedFx = p.running && p.captureMode !== "native" && (fx.noiseSuppression === true && !p.noise.effective || fx.autoGainControl === true);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-2">
      <div className="space-y-5">
        <Card title="Микрофон" subtitle="Источник голоса. Приложение захватывает его само; в Discord / OBS / играх выбирайте не этот микрофон, а виртуальный">
          <div className="space-y-4">
            <Field label="Устройство записи">
              <Select value={p.inputMissing || micUnchecked || p.mics.length === 0 || p.mics.some((d) => d.deviceId === p.inputId) ? p.inputId : ""} onChange={p.setInputId}>
                <option value="">{p.defaultMicName ? `По умолчанию — ${p.defaultMicName}` : "По умолчанию"}</option>
                {/* выбранного микрофона нет: раньше список показывал «По умолчанию», и выбрать этот пункт по-настоящему было нельзя */}
                {p.inputMissing && <option value={p.inputId}>Выбранный микрофон не подключён</option>}
                {micUnchecked && !p.inputMissing && <option value={p.inputId}>{SAVED_UNCHECKED_LABEL}</option>}
                {normal.length > 0 && (
                  <optgroup label="Микрофоны">
                    {normal.map((d, i) => (
                      <option key={d.deviceId + i} value={d.deviceId}>{cleanLabel(d.label) || `Микрофон ${i + 1}`}</option>
                    ))}
                  </optgroup>
                )}
                {processed.length > 0 && (
                  <optgroup label="Уже обработаны другой программой">
                    {processed.map((d, i) => (
                      <option key={d.deviceId + i} value={d.deviceId}>{cleanLabel(d.label) || `Обработанный ${i + 1}`}</option>
                    ))}
                  </optgroup>
                )}
              </Select>
              <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500">
                Виртуальные кабели и «Стерео микшер» в списке скрыты: их нельзя брать микрофоном (будет петля или звук колонок).
              </p>
            </Field>

            {p.noMicrophone && (
              <Notice tone="warn">Система не видит ни одного микрофона. Подключите его — он появится в списке сам.</Notice>
            )}

            {p.inputMissing && !p.noMicrophone && (
              <Notice tone="warn">
                {p.recovering
                  ? "Выбранный микрофон отключён — голос сейчас молчит, на другой приложение само не переключается. Подключите его или выберите другой в списке."
                  : p.running
                  ? "Выбранный раньше микрофон сейчас не подключён — голос берётся с другого (обычно с микрофона по умолчанию). Подключите его или выберите другой в списке."
                  : "Выбранный раньше микрофон сейчас не подключён — при запуске голос возьмётся с другого (обычно с микрофона по умолчанию). Подключите его или выберите другой в списке."}
              </Notice>
            )}

            {p.detected && (
              <Notice tone="info">
                <b>{getProcessor(p.detected.id).name}</b> уже обрабатывает этот микрофон — приложение добавило эту обработку в схему
                {p.detected.caps.includes("noise")
                  ? " и не будет включать своё шумоподавление поверх."
                  : ". Шумоподавление браузера при этом остаётся под вашим переключателем."}{" "}
                <button onClick={p.onOpenExternal} className="font-medium text-accent-2 hover:underline">Внешняя обработка →</button>
              </Notice>
            )}

            {suggestion && (
              <Notice tone="neutral">
                Найден обработанный микрофон «{cleanLabel(suggestion.label)}».{" "}
                <button onClick={() => p.setInputId(suggestion.deviceId)} className="font-medium text-accent-2 hover:underline">Использовать</button>
              </Notice>
            )}

            <Slider label="Усиление микрофона" value={p.inputGain} min={-12} max={24} step={0.5} digits={1} unit=" дБ" onChange={p.setInputGain} hint="Двойной клик — сброс" />
          </div>
        </Card>

        {os === "windows" && (
          <Card
            title="Захват микрофона и Equalizer APO"
            subtitle="Equalizer APO, «Улучшения» драйвера и другие системные обработчики действуют только на обычный (не raw) захват"
            right={
              p.captureMode === "native" ? (
                <Badge tone="info">обычный захват · APO не обходится</Badge>
              ) : p.captureMode === "browser" && p.nativeAvail ? (
                <Badge tone="warn">raw · APO обходится</Badge>
              ) : undefined
            }
          >
            {p.nativeAvail ? (
              <div className="space-y-3">
                <Toggle
                  checked={p.nativeCapture}
                  onChange={p.setNativeCapture}
                  label="Читать микрофон через Windows (учитывать Equalizer APO)"
                  hint="WebView2 открывает микрофон в raw-режиме, и эквалайзер на нём не работает — голос уходил в VB-CABLE без обработки. Включите, чтобы приложение читало микрофон как обычная программа."
                />
                {p.setDirectEngine && (
                  <Toggle
                    checked={!!p.directEngine && p.nativeCapture}
                    onChange={p.setDirectEngine}
                    disabled={!p.nativeCapture}
                    label="Прямой звуковой тракт (минимальная задержка)"
                    hint="Голос обрабатывается внутри программы, минуя браузерный движок: задержка и память меньше, а окно в трее выгружается целиком. Выключите, если с ним что-то звучит не так."
                  />
                )}
                {p.live && !p.recovering && <Badge tone="ok">прямой тракт работает</Badge>}
                {p.captureMode === "native" && (
                  <Notice tone="info">
                    Микрофон «{p.nativeDevice || "по умолчанию"}» читается средствами Windows: Equalizer APO и другие обработчики, установленные на этом
                    устройстве, применяются до приложения — и до VB-CABLE.
                  </Notice>
                )}
                {p.captureNote && <Notice tone="warn">{p.captureNote}</Notice>}
                {p.nativeCapture && p.noise.effective && (!p.running || p.directEngine) && (
                  <Notice tone="warn">
                    Шумоподавление браузера включено — при нём микрофон читается напрямую (raw), Equalizer APO обходится
                    {p.directEngine ? ", а прямой тракт не используется" : ""}. Выключите его.
                  </Notice>
                )}
              </div>
            ) : (
              <Notice tone="warn">
                Браузеры на Chromium (Chrome, Edge) открывают микрофон в raw-режиме, поэтому Equalizer APO, если он стоит на этом микрофоне, здесь{" "}
                <b>не применяется</b>. Варианты: Windows-приложение Voicemod Studio (читает микрофон в обычном режиме) либо в
                Equalizer APO Configurator → «Troubleshooter options» → «Install as LFX/GFX» для микрофона.
              </Notice>
            )}
          </Card>
        )}

        <Card title="Обработка браузера" subtitle="Встроенные фильтры браузера. Эхоподавление и автоусиление всегда выключены, чтобы не конфликтовать с внешними программами">
          <Toggle
            checked={p.noiseSuppression}
            onChange={p.setNoiseSuppression}
            label="Шумоподавление браузера"
            hint={p.noise.suppressedByExternal ? undefined : "Включайте, только если шумы больше нечем убрать"}
          />
          {p.noise.suppressedByExternal && (
            <Notice tone="warn" className="mt-2">
              Включено в настройках, но <b>не применяется</b>: шумы уже подавляет {p.noise.by.join(", ")}. Двойное шумоподавление искажает голос.
            </Notice>
          )}
          {/* при чтении через Windows флаги браузера относятся к потоку, который не звучит, — не показываем их */}
          {p.running && !p.live && p.captureMode !== "native" && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] text-zinc-500">Фактически применено:</span>
              <BrowserFx label="Шумоподавление" value={fx.noiseSuppression} expected={p.noise.effective} />
              <BrowserFx label="Автоусиление" value={fx.autoGainControl} expected={false} />
              <BrowserFx label="Эхоподавление" value={fx.echoCancellation} expected={false} />
            </div>
          )}
          {unexpectedFx && (
            <Notice tone="warn" className="mt-2">
              Браузер применил обработку, которую приложение не просило, — поверх внешних программ получится двойная обработка. Отключите улучшения звука в настройках устройства {osName(os)}.
            </Notice>
          )}
        </Card>
      </div>

      <div className="space-y-5">
        <Card
          title="Виртуальный микрофон"
          subtitle={routeSubtitle}
          right={
            <Badge tone={p.recovering || ((p.muted || p.silent) && p.running) ? "warn" : p.routeKind === "virtual" ? "ok" : p.running ? "warn" : found || unchecked ? "neutral" : "warn"}>
              {p.recovering
                ? "восстанавливаю устройство"
                : p.muted && p.running
                ? "микрофон выключен"
                : p.silent && p.running
                ? "тишина с микрофона"
                : p.routeKind === "virtual"
                ? "голос идёт в кабель"
                : p.routeKind === "preview"
                ? "тест: в кабель не идёт"
                : p.routeKind === "speakers"
                ? "голос идёт НЕ в кабель"
                : found
                ? "кабель найден"
                : unchecked
                ? "кабель ещё не проверен"
                : "кабель не найден"}
            </Badge>
          }
        >
          <div className="space-y-4">
            <button
              type="button"
              onClick={p.onCreateVirtualMic}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-accent to-accent-2 px-4 py-3 text-sm font-semibold text-ink-950 shadow-lg shadow-accent/20 transition hover:brightness-110"
            >
              <span aria-hidden>{onCable ? "⚙️" : "➕"}</span>
              {onCable ? "Виртуальный микрофон: показать настройки" : "Создать виртуальный микрофон"}
            </button>

            <Field label="Куда отдавать голос (воспроизведение кабеля)">
              <Select value={p.outputId} onChange={p.setOutputId}>
                {!p.virtualOnly && <option value="">Системный выход по умолчанию</option>}
                {!p.virtualOnly && p.outputMissing && <option value={p.outputId}>Выбранное устройство не подключено</option>}
                {sinkUnchecked && <option value={p.outputId}>{SAVED_UNCHECKED_LABEL}</option>}
                {p.virtualOnly && !selected && <option value="">{found ? "Выберите устройство…" : unchecked ? "Устройства ещё не проверены" : "Кабель не найден"}</option>}
                {virtual.length > 0 && (
                  <optgroup label="Виртуальные кабели">
                    {virtual.map((d, i) => (
                      <option key={d.deviceId + i} value={d.deviceId}>{cleanLabel(d.label) || `Кабель ${i + 1}`}</option>
                    ))}
                  </optgroup>
                )}
                {others.length > 0 && (
                  <optgroup label={p.virtualOnly ? "Не кабели (сначала выключите «Только через виртуальный микрофон»)" : "Другие устройства (не виртуальный микрофон)"}>
                    {others.map((d, i) => (
                      <option key={d.deviceId + i} value={d.deviceId} disabled={p.virtualOnly && !!d.label}>{cleanLabel(d.label) || `Выход ${i + 1}`}</option>
                    ))}
                  </optgroup>
                )}
              </Select>
              {p.outputMissing && !p.virtualOnly && (
                <p className="mt-1.5 text-[11px] text-amber-300">
                  {p.recovering
                    ? "Выбранное устройство отключено — голос сейчас никуда не идёт. Подключите его или выберите другое."
                    : p.running
                      ? "Выбранное раньше устройство не подключено — голос идёт в системный выход по умолчанию."
                      : "Выбранное раньше устройство не подключено — при запуске голос пойдёт в системный выход по умолчанию."}
                </p>
              )}
              {found && p.outputId !== found.deviceId && (
                <button onClick={() => p.setOutputId(found.deviceId)} className="mt-1.5 text-xs text-accent-2 hover:underline">
                  Найден «{cleanLabel(found.label)}» — выбрать
                </button>
              )}
              {selected && !isVirtualLabel(selected.label) && (
                <p className="mt-1.5 text-[11px] text-amber-300">Это не похоже на виртуальный кабель — другие приложения не смогут «услышать» этот выход как микрофон.</p>
              )}
            </Field>

            {p.routeKind === "preview" ? (
              <div className="rounded-xl border border-cyan-400/20 bg-cyan-500/[0.06] px-3.5 py-3 text-xs leading-relaxed text-cyan-100">
                Тестовый режим: голос слышен только в прослушивании и в Discord / OBS / игры не попадает. {found ? "Кабель уже есть — чтобы отдать голос, нажмите «Запустить через виртуальный микрофон» вверху окна." : "Чтобы его отдать, установите кабель и запустите обычный режим."}
              </div>
            ) : p.routeKind === "speakers" ? (
              <div className="rounded-xl border border-amber-400/30 bg-amber-500/[0.07] px-3.5 py-3 text-xs leading-relaxed text-amber-200">
                Голос сейчас идёт в «{shown || "системный выход по умолчанию"}», а не в виртуальный кабель: Discord / OBS / игры его не услышат, а вы можете услышать себя в колонках.
                {noCable ? ` Сначала установите ${guide.name}, затем включите` : " Включите"} «Только через виртуальный микрофон» и выберите «{pickSink}» — тогда микрофоном в других программах будет «{pickMic}».
              </div>
            ) : shown && !isVirtualLabel(shown) ? (
              <div className="rounded-xl border border-amber-400/30 bg-amber-500/[0.07] px-3.5 py-3 text-xs leading-relaxed text-amber-200">
                «{shown}» — не виртуальный кабель, у него нет парного микрофона: Discord / OBS / игры этот голос не услышат. {noCable ? `Установите ${guide.name} — тогда его можно будет выбрать в списке выше.` : `Выберите «${pickSink}» в списке выше.`}
              </div>
            ) : (
              <div className="rounded-xl border border-white/10 bg-black/20 px-3.5 py-3">
                <div className="text-[11px] uppercase tracking-wider text-zinc-500">{found || p.running ? "В Discord / OBS / игре выберите микрофон" : unchecked ? `С ${guide.name} в Discord / OBS / игре выбирают микрофон` : "После установки кабеля в Discord / OBS / игре выберите микрофон"}</div>
                <div className="mt-0.5 break-words text-sm font-semibold text-cyan-300">{micForApps || guide.mic}</div>
              </div>
            )}

            <Toggle
              checked={p.virtualOnly}
              onChange={p.setVirtualOnly}
              label="Только через виртуальный микрофон"
              hint="Голос уходит только в виртуальный кабель, а не в динамики или наушники; без кабеля запуск не начнётся"
            />

            {!found && unchecked && (
              <Notice tone="neutral">
                Список устройств станет виден после доступа к микрофону — тогда будет ясно, установлен ли виртуальный кабель. Нажмите «Создать виртуальный микрофон», чтобы проверить.
              </Notice>
            )}

            {!found && !unchecked && (
              <Notice tone="warn">
                {os === "windows" ? (
                  <>Виртуальное устройство не найдено. Приложение не может создать его само (нужен драйвер) — установите бесплатный <b>VB-CABLE</b> (в Windows-приложении — кнопкой «Создать виртуальный микрофон» → «Установить VB-CABLE», в браузере — vb-audio.com/Cable) и, если Windows попросит, перезагрузите компьютер.</>
                ) : (
                  <>Виртуальное устройство не найдено. Приложение не может создать его само — нужен <b>{guide.name}</b>. Нажмите «Создать виртуальный микрофон», там есть инструкция.</>
                )}
              </Notice>
            )}
          </div>
        </Card>

        <Card title="Прослушивание" subtitle="Услышать себя в наушниках">
          <Toggle checked={p.monitor} onChange={p.setMonitor} label="Слушать свой голос" hint="Только в наушниках — иначе будет обратная связь" />
          {p.monitor && (
            <div className="mt-3">
              <Select value={p.monitorId} onChange={p.setMonitorId}>
                <option value="">{defaultLabel ? `Монитор: по умолчанию — ${defaultLabel}` : "Монитор: по умолчанию"}</option>
                {/* выбранного устройства нет: раньше список показывал «по умолчанию», хотя прослушивание туда не идёт */}
                {p.monitorId && !p.outputs.some((d) => d.deviceId === p.monitorId) && <option value={p.monitorId}>{unchecked ? SAVED_UNCHECKED_LABEL : "Выбранное устройство не подключено"}</option>}
                {/* «Default - …» и «Communications - …» после очистки названия выглядят как те же наушники ещё раз — оставляем только сохранённый */}
                {p.outputs.filter((d) => !isAliasDevice(d) || d.deviceId === p.monitorId).map((d, i) => (
                  // сам виртуальный кабель выбрать нельзя: ваш голос в «наушниках» превратился бы в петлю, которую слышит Discord
                  <option key={d.deviceId + i} value={d.deviceId} disabled={monitorHitsVirtualMic(d.deviceId, sink, p.outputs)}>
                    {cleanLabel(d.label) || `Выход ${i + 1}`}
                    {monitorHitsVirtualMic(d.deviceId, sink, p.outputs) ? " — виртуальный микрофон" : ""}
                  </option>
                ))}
              </Select>
              {monitorLoop && !p.monitorWarn && (
                <p className="mt-1.5 text-[11px] text-amber-300">
                  Это устройство играет в виртуальный микрофон — вас услышат в Discord. Выберите наушники в списке выше, иначе мониторинг будет отключён.
                </p>
              )}
              {p.speakerHint && !monitorLoop && <p className="mt-1.5 text-[11px] leading-relaxed text-amber-300">{p.speakerHint}</p>}
              {p.monitorWarn && <p className="mt-1.5 text-[11px] text-amber-300">{p.monitorWarn}</p>}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
