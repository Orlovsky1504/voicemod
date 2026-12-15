import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VoiceEngine, listDevices, DeviceLists } from "@/audio/engine";
import { DEFAULT_PARAMS, PRESETS, VoiceParams } from "@/audio/presets";
import { APO_MODES, ApoMode, defaultApoDevice } from "@/audio/apo";
import { EQ_PROFILES, EqState, flatTenBand, profileToState } from "@/audio/eq";
import { SavedState, sanitizeSaved } from "@/audio/sanitize";
import { readJson, writeJson } from "@/utils/safe";
import { VoicePanel } from "@/components/VoicePanel";
import { EqPanel } from "@/components/EqPanel";
import { HelpPanel } from "@/components/HelpPanel";
import { ApoCapture } from "@/components/ApoCapture";
import { VirtualMicCard } from "@/components/VirtualMicCard";
import { cleanLabel, findVirtualSink, firstPhysicalInput, isAliasDevice, isUnsuitableMicLabel, physicalInputs } from "@/audio/virtualMic";
import { Btn, Card, Meter, Select, Slider, Spectrum, Toggle } from "@/components/ui";
import { cn } from "@/utils/cn";

const STORE_KEY = "voicemod-studio-v1";

function defaultEq(): EqState {
  return { preamp: 0, autoPreamp: true, bands: flatTenBand() };
}

/** Загрузка настроек: всё, что пришло из localStorage, проходит валидацию. */
function load(): SavedState {
  return sanitizeSaved(readJson(STORE_KEY));
}

type Tab = "voice" | "eq" | "help";

export default function App() {
  const initial = useMemo(load, []);
  const engine = useRef<VoiceEngine>(null as unknown as VoiceEngine);
  if (!engine.current) engine.current = new VoiceEngine();
  const eng = engine.current;

  const [tab, setTab] = useState<Tab>("voice");
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [params, setParams] = useState<VoiceParams>(initial.params);
  const [presetId, setPresetId] = useState<string | null>(initial.presetId);
  const [eq, setEq] = useState<EqState>(initial.eq);
  const [bypass, setBypass] = useState(false);
  const [muted, setMuted] = useState(false);
  const [monitor, setMonitor] = useState(false);
  const [devices, setDevices] = useState<DeviceLists>({ inputs: [], outputs: [] });
  const [inputId, setInputId] = useState(initial.inputId);
  const [outputId, setOutputId] = useState(initial.outputId);
  const [monitorId, setMonitorId] = useState(initial.monitorId);
  const [noiseSuppression, setNoiseSuppression] = useState(initial.noiseSuppression);
  const [inputGain, setInputGain] = useState(initial.inputGain);
  const [apoDevice, setApoDevice] = useState(initial.apoDevice);
  const [apoMode, setApoMode] = useState<ApoMode>(initial.apoMode);
  const [apoReturnOn, setApoReturnOn] = useState(initial.apoReturnOn);
  const [apoReturnId, setApoReturnId] = useState(initial.apoReturnId);
  const [monitorPost, setMonitorPost] = useState(initial.monitorPost);
  const [virtualOnly, setVirtualOnly] = useState(initial.virtualOnly);
  const [monitorWarn, setMonitorWarn] = useState("");
  const [, setRouteTick] = useState(0); // принудительная перерисовка после смены устройства на лету

  // Equalizer APO считается установленным и работающим вне приложения — встроенного EQ нет
  const apoDeviceEff = apoDevice || defaultApoDevice(apoMode);

  const supported = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== "undefined";

  const refreshDevices = useCallback(async () => {
    try {
      setDevices(await listDevices());
    } catch {
      /* ignore */
    }
  }, []);

  const virtualOnlyRef = useRef(virtualOnly);
  virtualOnlyRef.current = virtualOnly;

  useEffect(() => {
    const onChange = async () => {
      try {
        const list = await listDevices();
        setDevices(list);
        // виртуальный кабель пропал во время работы (удалили драйвер / отключили) — голос ушёл бы в никуда или в динамики
        const id = eng.virtualMicId;
        if (eng.running && virtualOnlyRef.current && id && list.outputs.some((d) => d.label) && !list.outputs.some((d) => d.deviceId === id)) {
          await eng.stop();
          setRunning(false);
          setError("Виртуальный микрофон отключён или удалён — запись остановлена, чтобы голос не ушёл в динамики. Подключите кабель и нажмите «Запустить».");
        }
      } catch {
        /* ignore */
      }
    };
    refreshDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
  }, [refreshDevices, eng]);

  // авто-выбор виртуального микрофона (CABLE Input): первый запуск, смена ПК, устаревший id
  useEffect(() => {
    if (!virtualOnly || !devices.outputs.some((d) => d.label)) return;
    const ok = outputId && outputId !== "default" && outputId !== "communications" && devices.outputs.some((d) => d.deviceId === outputId);
    if (ok) return;
    const f = findVirtualSink(devices.outputs);
    if (f && f.deviceId !== outputId) setOutputId(f.deviceId);
  }, [devices.outputs, outputId, virtualOnly]);

  // физические микрофоны (без кабеля) и «по умолчанию», которое указывает на кабель
  const mics = useMemo(() => physicalInputs(devices.inputs).filter((d) => !isAliasDevice(d)), [devices.inputs]);
  const inputIdEff = useMemo(() => {
    if (inputId && inputId !== "default" && inputId !== "communications") {
      const cur = devices.inputs.find((d) => d.deviceId === inputId);
      return cur && isUnsuitableMicLabel(cur.label) ? firstPhysicalInput(devices.inputs)?.deviceId ?? inputId : inputId;
    }
    const def = devices.inputs.find((d) => d.deviceId === "default");
    return def && isUnsuitableMicLabel(def.label) ? firstPhysicalInput(devices.inputs)?.deviceId ?? "" : inputId;
  }, [inputId, devices.inputs]);

  // сохранение настроек
  useEffect(() => {
    const data: SavedState = { params, presetId, eq, inputId, outputId, monitorId, noiseSuppression, inputGain, apoDevice, apoMode, apoReturnOn, apoReturnId, monitorPost, virtualOnly };
    writeJson(STORE_KEY, data);
  }, [params, presetId, eq, inputId, outputId, monitorId, noiseSuppression, inputGain, apoDevice, apoMode, apoReturnOn, apoReturnId, monitorPost, virtualOnly]);

  // синхронизация с аудио-движком
  useEffect(() => { eng.setParams(params); }, [params, eng, running]);
  useEffect(() => { eng.setBypass(bypass); }, [bypass, eng, running]);
  useEffect(() => { eng.setMuted(muted); }, [muted, eng, running]);
  useEffect(() => { eng.setMonitor(monitor); }, [monitor, eng, running]);
  useEffect(() => { eng.setMonitorPost(monitorPost); }, [monitorPost, eng, running]);
  useEffect(() => { eng.setInputGain(inputGain); }, [inputGain, eng, running]);

  // микрофон отключили / устройство пропало во время работы
  useEffect(() => {
    eng.onEnded = () => {
      setRunning(false);
      setError("Микрофон отключён или недоступен. Подключите устройство и нажмите «Запустить».");
    };
    return () => { eng.onEnded = null; };
  }, [eng]);

  const start = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      await eng.start({ inputId: inputIdEff, outputId, virtualOnly, monitorId, noiseSuppression, apoReturnId: apoReturnOn ? apoReturnId : "" });
      // движок мог сам найти кабель (первый запуск до выдачи прав на метки устройств) — запоминаем его
      if (virtualOnly && eng.virtualMicId && eng.virtualMicId !== outputId) setOutputId(eng.virtualMicId);
      setRunning(true);
      setMonitorWarn(eng.monitorError);
      await refreshDevices();
    } catch (e: any) {
      await eng.stop();
      setRunning(false);
      setError(
        e?.name === "VirtualMicError"
          ? e.message
          : e?.name === "NotAllowedError"
          ? "Доступ к микрофону запрещён. Разрешите его в настройках браузера."
          : e?.name === "NotFoundError" || e?.name === "OverconstrainedError"
          ? "Выбранный микрофон не найден. Выберите другое устройство."
          : `Не удалось запустить: ${e?.message || e}`
      );
    } finally {
      setBusy(false);
    }
  }, [eng, inputIdEff, outputId, virtualOnly, monitorId, noiseSuppression, apoReturnOn, apoReturnId, refreshDevices]);

  const stop = useCallback(async () => {
    await eng.stop();
    setRunning(false);
  }, [eng]);

  // смена микрофона/шумоподавления требует перезапуска потока
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (running) (async () => { await eng.stop(); await start(); })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputId, noiseSuppression, apoReturnOn, apoReturnId, virtualOnly]);
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    eng
      .setOutputDevice(outputId)
      // название устройства лежит в движке, а не в состоянии React — перерисовываем схему маршрута
      .then(() => { if (!cancelled) setRouteTick((n) => n + 1); })
      .catch(async (e) => {
        if (cancelled) return;
        const msg = `Не удалось переключить виртуальный микрофон: ${e?.message || e}`;
        if (virtualOnlyRef.current) {
          // в строгом режиме нельзя продолжать «вслепую» — голос ушёл бы не туда
          await eng.stop();
          setRunning(false);
          setError(`${msg}. Запись остановлена.`);
        } else {
          setError(msg);
        }
      });
    return () => { cancelled = true; };
  }, [outputId, running, eng]);
  useEffect(() => {
    if (!running) { setMonitorWarn(""); return; }
    let cancelled = false;
    eng.setMonitorDevice(monitorId).then(() => { if (!cancelled) setMonitorWarn(eng.monitorError); });
    return () => { cancelled = true; };
  }, [monitorId, running, eng]);

  useEffect(() => () => { eng.stop(); }, [eng]);

  const applyPreset = (id: string) => {
    const p = PRESETS.find((x) => x.id === id)!;
    setPresetId(id);
    setParams({ ...DEFAULT_PARAMS, ...p.params, outGain: params.outGain });
    if (p.eq) {
      const prof = EQ_PROFILES.find((e) => e.name === p.eq);
      if (prof) setEq(profileToState(prof));
    } else if (id === "original") {
      setEq(defaultEq());
    }
  };

  const onParams = (p: VoiceParams) => { setParams(p); setPresetId(null); };

  const getSpectrum = useCallback(() => eng.getSpectrum(), [eng]);
  // на графике профиля — реальный сигнал после APO, если включён захват CABLE Output
  const getEqSpectrum = useCallback(() => eng.getApoSpectrum() ?? eng.getSpectrum(), [eng]);
  const getIn = useCallback(() => eng.getLevels().input, [eng]);
  const getOut = useCallback(() => eng.getLevels().output, [eng]);
  const getLevels = useCallback(() => eng.getLevels(), [eng]);
  const apoIsActive = useCallback(() => eng.apoActive, [eng]);
  const apoGetError = useCallback(() => eng.apoReturnError, [eng]);

  const latency = running ? Math.round(eng.baseLatencyMs + (params.pitch < -5 ? 70 : 50) / 2 + 10) : 0;

  return (
    <div className="min-h-screen bg-[#0a0813] text-zinc-100">
      <div className="pointer-events-none fixed inset-0 -z-0 overflow-hidden">
        <div className="absolute -left-40 -top-40 h-[480px] w-[480px] rounded-full bg-violet-600/20 blur-[120px]" />
        <div className="absolute -right-40 top-1/3 h-[420px] w-[420px] rounded-full bg-fuchsia-600/15 blur-[120px]" />
      </div>

      <div className="relative z-10 mx-auto max-w-7xl px-4 pb-16 pt-5">
        {/* Header */}
        <header className="mb-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-fuchsia-500 text-2xl shadow-lg shadow-fuchsia-500/30">🎛️</div>
            <div>
              <h1 className="text-xl font-bold tracking-tight">Voicemod Studio</h1>
              <p className="text-xs text-zinc-400">Изменение голоса в реальном времени · через отдельный виртуальный микрофон · Equalizer APO учтён</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {running && (
              <>
                <Btn onClick={() => setBypass(!bypass)} className={cn(bypass && "!border-amber-400/60 !bg-amber-400/15 !text-amber-200")} title="Пропустить сигнал без эффектов">
                  {bypass ? "Эффекты выкл." : "Эффекты вкл."}
                </Btn>
                <Btn onClick={() => setMuted(!muted)} className={cn(muted && "!border-red-400/60 !bg-red-500/20 !text-red-200")}>
                  {muted ? "🔇 Микрофон off" : "🎙 Микрофон on"}
                </Btn>
              </>
            )}
            <button
              disabled={busy || !supported}
              onClick={running ? stop : start}
              className={cn(
                "rounded-xl px-5 py-2.5 text-sm font-semibold text-white transition disabled:opacity-50",
                running ? "bg-red-500/80 hover:bg-red-500" : "bg-gradient-to-r from-violet-500 to-fuchsia-500 shadow-lg shadow-fuchsia-500/30 hover:brightness-110"
              )}
            >
              {busy ? "Запуск…" : running ? "■ Остановить" : "▶ Запустить"}
            </button>
          </div>
        </header>

        {!supported && (
          <div className="mb-4 rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-sm text-red-200">
            Ваш браузер не поддерживает необходимые API (getUserMedia / AudioWorklet). Откройте приложение в Chrome или Edge.
          </div>
        )}
        {error && <div className="mb-4 rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-sm text-red-200">{error}</div>}

        <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
          {/* Студия */}
          <aside className="space-y-4">
            <Card
              title="Студия"
              right={
                <span className={cn("flex items-center gap-1.5 text-xs", running ? "text-emerald-300" : "text-zinc-500")}>
                  <span className={cn("h-2 w-2 rounded-full", running ? "animate-pulse bg-emerald-400" : "bg-zinc-600")} />
                  {running ? (bypass ? "Оригинал" : "В эфире") : "Остановлено"}
                </span>
              }
            >
              <Spectrum getData={getSpectrum} active={running} />
              <div className="mt-3 space-y-2">
                <Meter label="Микрофон" getValue={getIn} />
                <Meter label="В кабель" getValue={getOut} />
              </div>
              {running && (
                <p className="mt-2 text-[11px] text-zinc-500">
                  {Math.round(eng.actualSampleRate / 1000)} кГц · задержка ≈ {latency} мс
                </p>
              )}
            </Card>

            <VirtualMicCard
              running={running}
              bypass={bypass}
              outputs={devices.outputs}
              outputId={outputId}
              setOutputId={setOutputId}
              virtualOnly={virtualOnly}
              setVirtualOnly={setVirtualOnly}
              micLabel={running ? eng.micLabel : cleanLabel(mics.find((d) => d.deviceId === inputIdEff)?.label ?? "")}
              sinkLabel={running ? eng.virtualMicLabel : ""}
            />

            <Card title="Устройства">
              <div className="space-y-3">
                <div>
                  <div className="mb-1 text-xs text-zinc-400">Основной микрофон (физический — захватывается приложением)</div>
                  <Select value={mics.length === 0 || mics.some((d) => d.deviceId === inputId) ? inputId : ""} onChange={setInputId}>
                    <option value="">По умолчанию</option>
                    {mics.map((d, i) => (
                      <option key={d.deviceId + i} value={d.deviceId}>{cleanLabel(d.label) || `Микрофон ${i + 1}`}</option>
                    ))}
                  </Select>
                  <p className="mt-1 text-[11px] text-zinc-500">Виртуальные кабели в списке скрыты: их нельзя брать микрофоном (будет петля).</p>
                </div>
                <div>
                  <Toggle checked={monitor} onChange={setMonitor} label="Прослушивание" hint="Только в наушниках! Иначе — обратная связь" />
                  {monitor && (
                    <Select value={devices.outputs.length === 0 || devices.outputs.some((d) => d.deviceId === monitorId) ? monitorId : ""} onChange={setMonitorId} className="mt-1">
                      <option value="">Монитор: по умолчанию</option>
                      {devices.outputs.map((d, i) => (
                        <option key={d.deviceId + i} value={d.deviceId}>{d.label || `Выход ${i + 1}`}</option>
                      ))}
                    </Select>
                  )}
                  {monitor && monitorWarn && <p className="mt-1 text-[11px] text-amber-300">{monitorWarn}</p>}
                </div>
                <Slider label="Усиление микрофона" value={inputGain} min={-12} max={24} step={0.5} digits={1} unit=" дБ" onChange={setInputGain} />
                <Toggle checked={noiseSuppression} onChange={setNoiseSuppression} label="Шумоподавление браузера" hint="Лучше выключить — шумы и тембр обрабатывает Equalizer APO" />
              </div>
            </Card>

            <Card
              title="Equalizer APO"
              right={
                <span className="flex items-center gap-1.5 text-xs text-emerald-300">
                  <span className="h-2 w-2 rounded-full bg-emerald-400" />
                  учтён
                </span>
              }
            >
              <div className="space-y-1.5">
                {APO_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setApoMode(m.id)}
                    className={cn(
                      "block w-full rounded-xl border px-3 py-2 text-left transition",
                      apoMode === m.id ? "border-violet-400/60 bg-violet-500/15" : "border-white/10 bg-white/5 hover:border-white/20"
                    )}
                  >
                    <span className="block text-sm text-zinc-100">{m.title}</span>
                    <span className="block text-[11px] text-zinc-500">{m.hint}</span>
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs leading-relaxed text-zinc-400">
                Эквалайзер работает <b className="text-emerald-300">только в Equalizer APO</b>, внутри приложения его нет — двойной обработки быть не может.
                Профиль для APO готовится на вкладке «Профиль APO».
              </p>
              <ApoCapture
                running={running}
                apoMode={apoMode}
                apoDevice={apoDeviceEff}
                inputs={devices.inputs}
                returnOn={apoReturnOn}
                setReturnOn={setApoReturnOn}
                returnId={apoReturnId}
                setReturnId={setApoReturnId}
                monitorPost={monitorPost}
                setMonitorPost={setMonitorPost}
                getLevels={getLevels}
                isActive={apoIsActive}
                getError={apoGetError}
              />
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Btn onClick={() => setTab("eq")}>Профиль APO</Btn>
                <Btn onClick={() => setTab("help")}>APO не работает?</Btn>
              </div>
            </Card>
          </aside>

          {/* Основная область */}
          <main>
            <nav className="mb-4 inline-flex rounded-xl border border-white/10 bg-white/5 p-1">
              {([
                ["voice", "🎭 Голос"],
                ["eq", "📈 Профиль APO"],
                ["help", "❓ Подключение"],
              ] as [Tab, string][]).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => setTab(k)}
                  className={cn("rounded-lg px-4 py-2 text-sm transition", tab === k ? "bg-gradient-to-r from-violet-500 to-fuchsia-500 text-white shadow" : "text-zinc-400 hover:text-white")}
                >
                  {label}
                </button>
              ))}
            </nav>

            {tab === "voice" && <VoicePanel params={params} setParams={onParams} presetId={presetId} onPreset={applyPreset} />}
            {tab === "eq" && (
              <EqPanel
                eq={eq}
                setEq={setEq}
                apoMode={apoMode}
                apoDevice={apoDeviceEff}
                setApoDevice={setApoDevice}
                getSpectrum={getEqSpectrum}
                sampleRate={eng.actualSampleRate}
              />
            )}
            {tab === "help" && <HelpPanel apoMode={apoMode} />}
          </main>
        </div>

        <footer className="mt-10 text-center text-xs text-zinc-600">
          Voicemod Studio · открытый проект · аудио обрабатывается локально в браузере, ничего не отправляется на сервер
        </footer>
      </div>
    </div>
  );
}

