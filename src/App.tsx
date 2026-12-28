import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { VoiceEngine, listDevices, ensureDeviceLabels, DeviceLists } from "@/audio/engine";
import { DEFAULT_PARAMS, PRESETS, VoiceParams, airNoiseOn, matchPreset, soundsSame } from "@/audio/presets";
import {
  ExternalEntry,
  decideNoiseSuppression,
  detectProcessor,
  mergeExternal,
  processingWarnings,
} from "@/audio/external";
import { SavedState, sanitizeSaved } from "@/audio/sanitize";
import { isRecord, readJson, writeJson } from "@/utils/safe";
import { VoicePanel } from "@/components/VoicePanel";
import { RoutePanel } from "@/components/RoutePanel";
import { ExternalPanel } from "@/components/ExternalPanel";
import { HelpPanel } from "@/components/HelpPanel";
import { LivePanel } from "@/components/LivePanel";
import { useSilentMic } from "@/audio/useSilentMic";
import { previewNote } from "@/audio/previewNote";
import { SignalChain } from "@/components/SignalChain";
import { CableInstallStatus, VirtualMicWizard } from "@/components/VirtualMicWizard";
import { AppPanel } from "@/components/AppPanel";
import { AiPanel } from "@/components/AiPanel";
import { stopAiStream } from "@/utils/rvc";
import { ClickPanel } from "@/components/ClickPanel";
import { ClickGateSettings, ClickKind } from "@/audio/clickProfile";
import {
  AppMode, ShellInfo, VbCableInfo, errorText, getAppMode, getShellInfo, getVbCableInfo, hideToTray, installVbCable, isDesktop,
  onTrayAction, portableNote, quitApp, takeStartRequest, setAutostart, setCloseToTray, setTrayRunning, setUnloadable, showWindow,
} from "@/utils/desktop";
import { nativeMicAvailable } from "@/utils/nativeMic";
import { liveForget } from "@/audio/liveEngine";
import { cleanLabel, findVirtualSink, firstPhysicalInput, isAliasDevice, monitorSpeakerHint, isUnsuitableMicLabel, isVirtualLabel, pairedMicName, physicalInputs, planVirtualMicSetup, virtualMicMessage, wouldLoop } from "@/audio/virtualMic";
import { RouteKind, routeKindOf } from "@/audio/routeKind";
import { MIC_BUSY_MESSAGE, micNotFoundMessage, newMicAppeared, unsupportedReason } from "@/audio/startErrors";
import { autostartVoiceNote } from "@/audio/autostartNote";
import { voiceIsLive, wizardActionOnCableReady } from "@/audio/wizardFlow";
import { LostDevice, stepLost } from "@/audio/lostDevice";
import { movedDefaultMic } from "@/audio/followDefaultMic";
import { deviceAppeared, deviceKeys } from "@/audio/deviceAppeared";
import { restartForDevice } from "@/audio/deviceRestart";
import { Btn, StatusDot } from "@/components/ui";
import { cn } from "@/utils/cn";
import { cableGuide, hostOs } from "@/utils/platform";
import { coalesce } from "@/utils/coalesce";

const STORE_KEY = "voicemod-studio-v1";
/** Служебные отметки Windows-оболочки (не настройки голоса): например, «автозапуск уже включали при первом запуске». */
const SHELL_KEY = "voicemod-studio-shell-v1";

/** Загрузка настроек: всё, что пришло из localStorage, проходит валидацию. */
function load(): SavedState {
  return sanitizeSaved(readJson(STORE_KEY));
}

type Tab = "voice" | "ai" | "clicks" | "route" | "external" | "app" | "help";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "voice", label: "Голос", icon: "🎭" },
  { id: "ai", label: "AI-голоса", icon: "🤖" },
  { id: "clicks", label: "Клики", icon: "⌨️" },
  { id: "route", label: "Маршрут", icon: "🔌" },
  { id: "external", label: "Обработка", icon: "🧩" },
  { id: "app", label: "Программа", icon: "⚙️" },
  { id: "help", label: "Справка", icon: "❓" },
];

/** Автозапуск голоса: сколько раз пробуем и как часто (при входе в Windows звук и кабель могут появиться не сразу). */
const AUTO_TRIES = 24;
const AUTO_RETRY_MS = 5000;
/** Через сколько мс скрытого окна интерфейс выгружается из памяти (см. uiAsleep в App). */
const UI_SLEEP_DELAY_MS = 3000;

export default function App() {
  const initial = useMemo(load, []);
  const desktop = useMemo(isDesktop, []);
  const tabs = useMemo(() => TABS.filter((t) => (t.id !== "app" && t.id !== "ai") || desktop), [desktop]);
  const engine = useRef<VoiceEngine>(null as unknown as VoiceEngine);
  if (!engine.current) engine.current = new VoiceEngine();
  const eng = engine.current;

  const [tab, setTab] = useState<Tab>("voice");
  const shownTab = useRef(tab);
  useEffect(() => {
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }, [tab]);
  /** Запись образца щелчков, прерванная закрытием раздела «Клики». */
  const [droppedRec, setDroppedRec] = useState<ClickKind | null>(null);
  const forgetDroppedRec = useCallback(() => setDroppedRec(null), []);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Устройство, из-за пропажи которого остановился голос, и сообщение о его возвращении. */
  const [lost, setLost] = useState<LostDevice | null>(null);
  const [returned, setReturned] = useState("");
  /** Запуск не удался, потому что микрофон не найден: его сообщение и микрофоны, которые тогда были. */
  const [notFound, setNotFound] = useState<{ message: string; had: string[] } | null>(null);
  /** Микрофон работающего голоса: после остановки движок его название уже не помнит. */
  const lastMicLabel = useRef("");
  if (running && eng.micLabel) lastMicLabel.current = eng.micLabel;
  /** Ошибка «нет виртуального микрофона» — для неё предлагаем тестовый запуск без кабеля. */
  const [noCable, setNoCable] = useState(false);
  /** Тестовый режим: голос обрабатывается и слышен только в прослушивании, выход в динамики/кабель заглушён. */
  const [preview, setPreview] = useState(false);
  const previewRef = useRef(false);
  const [params, setParams] = useState<VoiceParams>(initial.params);
  const [presetId, setPresetId] = useState<string | null>(initial.presetId);
  const [customParams, setCustomParams] = useState(initial.customParams);
  const [bypass, setBypass] = useState(false);
  const [muted, setMuted] = useState(false);
  const [monitor, setMonitor] = useState(false);
  const monitorRef = useRef(false);
  monitorRef.current = monitor;
  /** Значение «Слушать свой голос» до тестового запуска (null — тест не запускали). */
  const monitorBeforePreview = useRef<boolean | null>(null);
  const [devices, setDevices] = useState<DeviceLists>({ inputs: [], outputs: [] });
  const [inputId, setInputId] = useState(initial.inputId);
  const [outputId, setOutputId] = useState(initial.outputId);
  const [monitorId, setMonitorId] = useState(initial.monitorId);
  const monitorIdRef = useRef(monitorId);
  monitorIdRef.current = monitorId;
  const [noiseSuppression, setNoiseSuppression] = useState(initial.noiseSuppression);
  const [inputGain, setInputGain] = useState(initial.inputGain);
  const [external, setExternal] = useState<ExternalEntry[]>(initial.external);
  const [postOn, setPostOn] = useState(initial.postCaptureOn);
  const [postId, setPostId] = useState(initial.postCaptureId);
  const [monitorPost, setMonitorPost] = useState(initial.monitorPost);
  const [virtualOnly, setVirtualOnly] = useState(initial.virtualOnly);
  const [nativeCapture, setNativeCapture] = useState(initial.nativeCapture);
  const [clickGate, setClickGate] = useState<ClickGateSettings>(initial.clickGate);
  const [directEngine, setDirectEngine] = useState(initial.directEngine);
  /** Проверено, не идёт ли уже голос в оболочке (после выгрузки окна). */
  const [attached, setAttached] = useState(!desktop);
  const [autoPending, setAutoPending] = useState(desktop && initial.autoStartVoice);
  /** Windows-приложение умеет читать микрофон в обычном режиме (там работает Equalizer APO). */
  const [nativeAvail, setNativeAvail] = useState(false);
  useEffect(() => {
    let alive = true;
    void nativeMicAvailable().then((v) => alive && setNativeAvail(v));
    return () => { alive = false; };
  }, []);
  // Windows-приложение: трей, автозапуск с Windows, автозапуск голоса
  const [autoStartVoice, setAutoStartVoice] = useState(initial.autoStartVoice);
  const [closeToTray, setCloseToTrayState] = useState(initial.closeToTray);
  const [shell, setShell] = useState<ShellInfo | null>(null);
  const [autostartOn, setAutostartOn] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [autostartError, setAutostartError] = useState("");
  /** Установленная версия при первом запуске сама добавила себя в автозагрузку — говорим об этом и даём отключить. */
  const [autostartBanner, setAutostartBanner] = useState(false);
  const shellRef = useRef<ShellInfo | null>(null);
  /** Автозапуск голоса: сколько попыток осталось (0 — не запускать / уже не нужно). */
  const autoRun = useRef({ left: desktop && initial.autoStartVoice ? AUTO_TRIES : 0, timer: 0, rearmed: false, denied: false });
  const autoStartVoiceRef = useRef(autoStartVoice);
  autoStartVoiceRef.current = autoStartVoice;
  /** Автозапуск должен был держать голос, но он выключен (обрыв или неудача): появится устройство — пробуем снова. */
  const [awaitingDevice, setAwaitingDevice] = useState(false);
  /** Одна попытка автозапуска (задаётся эффектом ниже). */
  const autoAttempt = useRef<() => void>(() => {});
  /**
   * Голос оборвался сам (микрофон отключили, пропал кабель, сон Windows) — при включённом автозапуске голоса пробуем
   * поднять его снова: программа может сидеть в трее, и пользователь об обрыве не узнает.
   */
  const rearmAutoRun = useCallback(() => {
    if (!desktop || !autoStartVoiceRef.current) return;
    const st = autoRun.current;
    window.clearTimeout(st.timer);
    st.left = AUTO_TRIES;
    st.rearmed = true;
    setAutoPending(true);
    setAwaitingDevice(true);
    st.timer = window.setTimeout(() => autoAttempt.current(), 3000);
  }, [desktop]);
  const [monitorWarn, setMonitorWarn] = useState("");
  const [wizard, setWizard] = useState<{ open: boolean; scanning: boolean; error: string; noMic?: string[] }>({ open: false, scanning: false, error: "" });
  const [autoStart, setAutoStart] = useState(false);
  const wizardApplied = useRef(false);
  /** Номер проверки устройств: окно закрыли, пока она шла, — её итог уже никому не нужен. */
  const wizardSeq = useRef(0);
  // Windows-приложение: встроенный VB-CABLE и портативный режим
  const [cableInfo, setCableInfo] = useState<VbCableInfo | null>(null);
  const [cableStatus, setCableStatus] = useState<CableInstallStatus>("idle");
  const [cableError, setCableError] = useState("");
  const cableBusy = useRef(false);
  const [appMode, setAppMode] = useState<AppMode>({ portable: false, dataDir: null });
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const [, setRouteTick] = useState(0); // принудительная перерисовка после смены устройства на лету

  const unsupported = unsupportedReason({
    secure: typeof window === "undefined" || window.isSecureContext !== false,
    hasMedia: typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia,
    hasWorklet: typeof AudioWorkletNode !== "undefined",
  });
  const supported = !unsupported;

  const refreshDevices = useCallback(async () => {
    try {
      setDevices(await listDevices());
    } catch {
      /* ignore */
    }
  }, []);

  // Окно спрятано в трей / свёрнуто — интерфейс никто не видит. Голос живёт в движке (вне React), поэтому всё дерево
  // интерфейса (DOM, фибры, спектр, панели) можно выгрузить и вернуть при показе окна: это десятки МБ в процессе WebView2.
  // Задержка 3 с — чтобы быстрое сворачивание/разворачивание не пересоздавало интерфейс. Только в Windows-приложении.
  const [uiAsleep, setUiAsleep] = useState(false);
  const savedScroll = useRef(0);
  useEffect(() => {
    if (!desktop) return;
    let timer = 0;
    const sync = () => {
      window.clearTimeout(timer);
      if (document.hidden) {
        timer = window.setTimeout(() => {
          if (!document.hidden) return;
          savedScroll.current = window.scrollY;
          setUiAsleep(true);
        }, UI_SLEEP_DELAY_MS);
      } else {
        setUiAsleep(false);
      }
    };
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [desktop]);
  // Сразу после выгрузки интерфейса просим V8 собрать мусор (флаг --expose-gc задан в tauri.conf.json; без него вызова нет)
  useEffect(() => {
    if (!uiAsleep) return;
    const id = window.setTimeout(() => (window as unknown as { gc?: () => void }).gc?.(), 400);
    return () => window.clearTimeout(id);
  }, [uiAsleep]);
  useLayoutEffect(() => {
    if (!uiAsleep && savedScroll.current > 0) {
      window.scrollTo(0, savedScroll.current);
      savedScroll.current = 0;
    }
  }, [uiAsleep]);

  // Высота шапки меняется (кнопки и вкладки переносятся на вторую строку) — боковая панель «Студия» липнет прямо под ней
  useLayoutEffect(() => {
    const header = headerRef.current;
    const root = rootRef.current;
    if (!header || !root) return;
    const apply = () => root.style.setProperty("--header-h", `${Math.ceil(header.getBoundingClientRect().height)}px`);
    apply();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", apply);
      return () => window.removeEventListener("resize", apply);
    }
    const ro = new ResizeObserver(apply);
    ro.observe(header);
    return () => ro.disconnect();
  }, [uiAsleep]);

  const virtualOnlyRef = useRef(virtualOnly);
  virtualOnlyRef.current = virtualOnly;

  useEffect(() => {
    // системный выход или замена пропавшему устройству вернули бы голос в ту же программу, откуда он берётся
    const stopLoop = async () => {
      await eng.stop();
      setRunning(false);
      setError(`${virtualMicMessage("loop")} Голос остановлен.`);
    };
    const onChange = async () => {
      try {
        const list = await listDevices();
        setDevices(list);
        // виртуальный кабель пропал во время работы (удалили драйвер / отключили) — голос ушёл бы в никуда или в динамики
        const id = eng.virtualMicId;
        if (eng.running && virtualOnlyRef.current && id && list.outputs.some((d) => d.label) && !list.outputs.some((d) => d.deviceId === id)) {
          const label = eng.virtualMicLabel; // stop() название забывает
          await eng.stop();
          setRunning(false);
          const message = "Виртуальный микрофон отключён или удалён — голос остановлен, чтобы не уйти в динамики. Подключите кабель и нажмите «Запустить».";
          setError(message);
          setReturned("");
          setLost({ kind: "cable", label, message, gone: false });
          rearmAutoRun();
          return;
        }
        // без строгого режима: выбранный выход отключили — уходим в системный и говорим об этом; вернулся — возвращаемся
        if (eng.running && !eng.live && !virtualOnlyRef.current && !eng.preview && list.outputs.some((d) => d.label)) {
          const wanted = eng.requestedOutputId;
          const target = list.outputs.some((d) => d.deviceId === wanted) ? wanted : "";
          if (target !== id) {
            try {
              await eng.setOutputDevice(target, false);
            } catch (e) {
              if ((e as Error)?.name === "VirtualMicError") return void (await stopLoop());
              throw e;
            }
            setRouteTick((n) => n + 1);
          }
        }
        if (eng.running && eng.live) eng.refreshLiveMonitor(list.outputs);
        // прямой тракт меняет устройство вывода только перезапуском: выбранное вернулось или сменился системный выход
        if (!virtualOnlyRef.current && eng.liveOutputOutdated(list.outputs)) {
          await restartOnDeviceRef.current();
          return;
        }
        // системный выход по умолчанию сменился — схема и статусы называют новое устройство
        if (eng.refreshDefaultSink(list.outputs)) {
          if (wouldLoop(eng.micLabel, eng.virtualMicLabel)) return void (await stopLoop());
          setRouteTick((n) => n + 1);
        }
        // прослушивание: пропавшее устройство блокируется с объяснением, вернувшееся подключается снова
        if (eng.running && !eng.live) {
          await eng.setMonitorDevice(monitorIdRef.current);
          setMonitorWarn(eng.monitorError);
        }
      } catch {
        /* ignore */
      }
    };
    refreshDevices();
    // Windows присылает devicechange пачками (по событию на каждый конец устройства) — опрашиваем не на каждое
    const onDeviceChange = coalesce(() => void onChange(), 250);
    navigator.mediaDevices?.addEventListener?.("devicechange", onDeviceChange);
    return () => {
      onDeviceChange.cancel();
      navigator.mediaDevices?.removeEventListener?.("devicechange", onDeviceChange);
    };
  }, [refreshDevices, eng, rearmAutoRun]);

  // авто-выбор виртуального микрофона (CABLE Input): первый запуск, смена ПК, устаревший id
  useEffect(() => {
    if (!virtualOnly || !devices.outputs.some((d) => d.label)) return;
    const cur = outputId && outputId !== "default" && outputId !== "communications" ? devices.outputs.find((d) => d.deviceId === outputId) : undefined;
    const f = findVirtualSink(devices.outputs);
    // сохранённые динамики в строгом режиме заменяются кабелем, если он есть
    if (cur && (isVirtualLabel(cur.label) || !f)) return;
    if (f && f.deviceId !== outputId) setOutputId(f.deviceId);
  }, [devices.outputs, outputId, virtualOnly]);

  // микрофоны для выбора: без кабелей, «Стерео микшера» и системных алиасов; обработанные другими программами — разрешены
  const mics = useMemo(() => physicalInputs(devices.inputs).filter((d) => !isAliasDevice(d)), [devices.inputs]);
  const inputIdEff = useMemo(() => {
    if (inputId && inputId !== "default" && inputId !== "communications") {
      const cur = devices.inputs.find((d) => d.deviceId === inputId);
      return cur && isUnsuitableMicLabel(cur.label) ? firstPhysicalInput(devices.inputs)?.deviceId ?? inputId : inputId;
    }
    const def = devices.inputs.find((d) => d.deviceId === "default");
    return def && isUnsuitableMicLabel(def.label) ? firstPhysicalInput(devices.inputs)?.deviceId ?? "" : inputId;
  }, [inputId, devices.inputs]);

  // --- Сторонняя обработка -------------------------------------------------------------------------------------
  // Какой программой уже обработан выбранный (или захваченный) микрофон — определяется по названию устройства
  const pickedMic = useMemo(
    () => devices.inputs.find((d) => d.deviceId === (inputIdEff || "default")) ?? devices.inputs.find((d) => d.deviceId === "default"),
    [devices.inputs, inputIdEff]
  );
  const micName = running && eng.micLabel ? eng.micLabel : cleanLabel(pickedMic?.label ?? "");
  const detected = detectProcessor(running && eng.micLabel ? eng.micLabel : pickedMic?.label ?? "");
  const merged = useMemo(() => mergeExternal(external, detected), [external, detected]);
  const pre = merged.filter((e) => e.stage === "pre");
  const post = merged.filter((e) => e.stage === "post");
  const preIds = useMemo(() => merged.filter((e) => e.stage === "pre").map((e) => e.id), [merged]);
  const noise = useMemo(() => decideNoiseSuppression(noiseSuppression, merged), [noiseSuppression, merged]);
  const nsEff = noise.effective;
  const warnings = useMemo(() => processingWarnings(merged, { micGainDb: inputGain, clickGate: clickGate.enabled }), [merged, inputGain, clickGate.enabled]);

  // сохранение настроек
  // Запись откладывается: ползунок даёт десятки изменений в секунду, а каждая запись — это сериализация всех настроек
  // (с профилями щелчков) и синхронная запись в localStorage. Последнее значение гарантированно сохраняется при сворачивании/закрытии.
  const pendingSave = useRef<SavedState | null>(null);
  /** Хранилище не приняло настройки (квота, запрет сайта): иначе «настройки сохраняются» и «профиль сохранён» — неправда. */
  const [saveFailed, setSaveFailed] = useState(false);
  const flushSave = useCallback(() => {
    if (pendingSave.current) {
      setSaveFailed(!writeJson(STORE_KEY, pendingSave.current));
      pendingSave.current = null;
    }
  }, []);
  useEffect(() => {
    pendingSave.current = {
      params, presetId, customParams, inputId, outputId, monitorId, noiseSuppression, inputGain,
      external, postCaptureOn: postOn, postCaptureId: postId, monitorPost, virtualOnly, nativeCapture, directEngine, autoStartVoice, closeToTray, clickGate,
    };
    const id = window.setTimeout(flushSave, 300);
    return () => window.clearTimeout(id);
  }, [flushSave, params, presetId, customParams, inputId, outputId, monitorId, noiseSuppression, inputGain, external, postOn, postId, monitorPost, virtualOnly, nativeCapture, directEngine, autoStartVoice, closeToTray, clickGate]);
  useEffect(() => {
    const onHide = () => { if (document.visibilityState !== "visible") flushSave(); };
    window.addEventListener("pagehide", flushSave);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flushSave);
      document.removeEventListener("visibilitychange", onHide);
      flushSave();
    };
  }, [flushSave]);

  // синхронизация с аудио-движком
  useEffect(() => { eng.setParams(params); }, [params, eng, running]);
  useEffect(() => { eng.setBypass(bypass); }, [bypass, eng, running]);
  useEffect(() => { eng.setMuted(muted); }, [muted, eng, running]);
  useEffect(() => {
    // тракт наушников открывается при первом включении прослушивания — сбой (нет устройства) появляется уже после ответа движка
    let cancelled = false;
    void eng.setMonitor(monitor).then(() => { if (!cancelled && running) setMonitorWarn(eng.monitorError); });
    return () => { cancelled = true; };
  }, [monitor, eng, running]);
  useEffect(() => { eng.setMonitorPost(monitorPost); }, [monitorPost, eng, running]);
  useEffect(() => { eng.setInputGain(inputGain); }, [inputGain, eng, running]);
  useEffect(() => { eng.setClickGate(clickGate); }, [clickGate, eng, running]);

  // Прямой тракт остановлен, а настройки изменились — оболочка помнит прежний запуск. Забываем его, чтобы «Запустить голос»
  // в трее (когда окно выгружено) не включил старые микрофон, пресет и маршрут.
  const settingsKey = JSON.stringify([inputId, outputId, virtualOnly, monitorId, nsEff, nativeCapture, directEngine, postOn, postId, params, inputGain, bypass, muted, monitor, monitorPost, clickGate]);
  const seenSettings = useRef(settingsKey);
  useEffect(() => {
    if (seenSettings.current === settingsKey) return;
    seenSettings.current = settingsKey;
    if (!eng.live) void liveForget();
  }, [settingsKey, eng]);

  /** Тест без кабеля закончился — «Слушать свой голос» возвращается к значению, которое было до него. */
  const endPreview = useCallback(() => {
    if (monitorBeforePreview.current === null) return;
    setMonitor(monitorBeforePreview.current);
    monitorBeforePreview.current = null;
  }, []);

  // микрофон отключили / устройство пропало во время работы
  useEffect(() => {
    eng.onEnded = () => {
      setRunning(false);
      setPreview(false);
      endPreview(); // микрофон пропал во время теста — прослушивание не должно остаться включённым «насовсем»
      const message = "Микрофон отключён или недоступен. Подключите устройство и нажмите «Запустить».";
      setError(message);
      setReturned("");
      setLost({ kind: "mic", label: lastMicLabel.current, message, gone: false });
      rearmAutoRun();
    };
    return () => { eng.onEnded = null; };
  }, [eng, rearmAutoRun, endPreview]);

  const start = useCallback(async (): Promise<boolean> => {
    setBusy(true);
    setError("");
    setNoCable(false);
    setLost(null);
    setNotFound(null);
    setReturned("");
    const wantPreview = previewRef.current;
    try {
      await eng.start({ inputId: inputIdEff, outputId, virtualOnly, monitorId, noiseSuppression: nsEff, nativeCapture, directEngine, postCaptureId: postOn ? postId : "", preview: wantPreview });
      // движок мог сам найти кабель (первый запуск до выдачи прав на метки устройств) — запоминаем его
      if (virtualOnly && eng.virtualMicId && eng.virtualMicId !== outputId) setOutputId(eng.virtualMicId);
      setPreview(wantPreview);
      if (wantPreview) {
        // без кабеля слышно только прослушивание; прежнее значение запоминаем, чтобы вернуть его после теста
        // только при входе в тест: перезапуск внутри теста (сменили микрофон) не включает прослушивание, которое выключили
        if (monitorBeforePreview.current === null) {
          monitorBeforePreview.current = monitorRef.current;
          setMonitor(true);
        }
      } else {
        endPreview(); // тест закончился — прослушивание не должно «залипнуть» включённым
      }
      setRunning(true);
      setMonitorWarn(eng.monitorError);
      await refreshDevices();
      return true;
    } catch (e: any) {
      await eng.stop();
      autoRun.current.denied = e?.name === "NotAllowedError";
      if (autoRun.current.denied) autoRun.current.left = 0; // доступ к микрофону запрещён — повторы бессмысленны
      setRunning(false);
      setPreview(false);
      endPreview(); // запуск не удался (микрофон пропал при перезапуске теста)
      setNoCable(e?.name === "VirtualMicError" && e?.problem === "no-virtual" && !wantPreview);
      const noMic = e?.name === "NotFoundError" || e?.name === "OverconstrainedError";
      const list = noMic ? await listDevices().catch(() => null) : null;
      // «CABLE Output» и «Стерео микшер» микрофонами не считаются: с одним кабелем писалось «выберите другое устройство»
      const found = list ? physicalInputs(list.inputs) : null;
      const notFoundMessage = noMic ? micNotFoundMessage(found?.length ?? 1) : "";
      if (found) {
        setDevices(list!);
        setNotFound({ message: notFoundMessage, had: found.map((d) => d.deviceId) });
      }
      setError(
        e?.name === "VirtualMicError"
          ? e.message
          : e?.name === "NotAllowedError"
          ? desktop
            ? "Доступ к микрофону запрещён. Откройте «Параметры Windows → Конфиденциальность → Микрофон» и разрешите доступ приложениям, затем нажмите «Запустить»."
            : "Доступ к микрофону запрещён. Разрешите его в настройках браузера."
          : e?.name === "NotReadableError"
          ? MIC_BUSY_MESSAGE
          : noMic
          ? notFoundMessage
          : `Не удалось запустить: ${e?.message || e}`
      );
      return false;
    } finally {
      setBusy(false);
    }
  }, [eng, inputIdEff, outputId, virtualOnly, monitorId, nsEff, nativeCapture, postOn, postId, refreshDevices, directEngine]);

  // Перезапуск потока (смена микрофона, шумодава…) выполняется «последним выигрывает»: у каждого перезапуска свой номер,
  // и устаревший не стартует со старыми настройками (раньше при быстрой смене оставался прежний микрофон).
  const restartSeq = useRef(0);
  const startRef = useRef(start);
  startRef.current = start;
  const runningRef = useRef(running);
  runningRef.current = running;

  /** Перезапуск из-за смены устройства: не удался — это обрыв, его подхватывает автозапуск голоса. */
  const restartOnDevice = () => {
    const seq = ++restartSeq.current;
    return restartForDevice({
      stop: () => eng.stop(),
      start: () => startRef.current(),
      isCurrent: () => seq === restartSeq.current,
      preview: () => previewRef.current,
      onFailed: () => {
        setRunning(false);
        rearmAutoRun();
      },
    });
  };
  const restartOnDeviceRef = useRef(restartOnDevice);
  restartOnDeviceRef.current = restartOnDevice;

  const cancelAutoRun = useCallback(() => {
    autoRun.current.left = 0;
    window.clearTimeout(autoRun.current.timer);
    // таймер снят — попытка, которая сбросила бы этот флаг, уже не выполнится; с ним окно не выгружалось бы из трея
    setAutoPending(false);
    setAwaitingDevice(false); // пользователь взял управление на себя — новое устройство голос само не включит
  }, []);

  const stop = useCallback(async () => {
    cancelAutoRun(); // пользователь сам остановил голос — автозапуск больше не вмешивается
    restartSeq.current++; // отменяет ещё не начатый перезапуск — иначе он запустил бы голос после «Остановить»
    await eng.stop();
    setRunning(false);
    setPreview(false);
    endPreview();
  }, [eng, cancelAutoRun, endPreview]);

  // обычный запуск (через виртуальный микрофон) и тестовый (без кабеля, только прослушивание)
  const startNormal = useCallback(() => {
    cancelAutoRun(); // ручной запуск — повторы автозапуска не нужны
    previewRef.current = false;
    return start();
  }, [start, cancelAutoRun]);
  const startPreview = useCallback(() => {
    cancelAutoRun();
    previewRef.current = true;
    return start();
  }, [start, cancelAutoRun]);
  /** Кабель появился (или установлен), пока шёл тест — перезапуск уже через виртуальный микрофон. */
  const leavePreview = useCallback(async () => {
    restartSeq.current++;
    await eng.stop();
    setRunning(false);
    setPreview(false);
    await startNormal();
  }, [eng, startNormal]);

  // Пропавшее устройство вернулось, а голос так и стоит: вместо «подключите…» говорим, что уже можно запускать
  useEffect(() => {
    if (!lost) return;
    if (running || error !== lost.message) { setLost(null); return; } // запустили или закрыли сообщение
    const step = stepLost(lost, devices.inputs, devices.outputs);
    if (step === "gone") setLost({ ...lost, gone: true });
    else if (step === "back") {
      setLost(null);
      setError("");
      setReturned(`${lost.kind === "mic" ? "Микрофон" : "Кабель"} «${lost.label}» снова подключён.`);
    }
  }, [lost, running, error, devices]);

  // Микрофон подключили после «Микрофон не найден» — баннер уже неправда
  useEffect(() => {
    if (!notFound) return;
    if (running || error !== notFound.message) { setNotFound(null); return; }
    const found = physicalInputs(devices.inputs);
    if (!newMicAppeared(notFound.had, found)) return;
    const name = cleanLabel(found.find((d) => !notFound.had.includes(d.deviceId) && !isAliasDevice(d))?.label ?? "");
    setNotFound(null);
    setError("");
    setReturned(name ? `Микрофон «${name}» подключён.` : "Микрофон подключён.");
  }, [notFound, running, error, devices.inputs]);

  // Кабель подключили или установили после неудачного запуска — «Виртуальный микрофон не найден» уже неправда
  useEffect(() => {
    // то же, когда строгий режим выключили: кабель для запуска больше не требуется
    if (!noCable || (virtualOnly && !findVirtualSink(devices.outputs))) return;
    setNoCable(false);
    setError("");
  }, [noCable, virtualOnly, devices.outputs]);

  // --- Мастер «Создать виртуальный микрофон» ------------------------------------------------------------------
  const plan = useMemo(() => planVirtualMicSetup(devices.outputs, devices.inputs, outputId), [devices, outputId]);

  /** Голос уже идёт в кабель: мастер тогда только показывает настройки, не меняя маршрут и режим. */
  const onCableRef = useRef(false);
  const openWizard = useCallback(async () => {
    const seq = ++wizardSeq.current;
    wizardApplied.current = onCableRef.current;
    setError("");
    setWizard({ open: true, scanning: true, error: "" });
    try {
      await ensureDeviceLabels();
      setDevices(await listDevices());
      // пока ждали разрешения на микрофон, окно закрыли: раньше оно открывалось заново и само запускало голос
      if (seq !== wizardSeq.current) return;
      setWizard({ open: true, scanning: false, error: "" });
    } catch (e: any) {
      if (seq !== wizardSeq.current) return;
      const had = e?.name === "NotFoundError" ? physicalInputs((await listDevices().catch(() => null))?.inputs ?? []).map((d) => d.deviceId) : undefined;
      if (seq !== wizardSeq.current) return;
      setWizard({
        open: true,
        scanning: false,
        noMic: had,
        error:
          e?.name === "NotAllowedError"
            ? "Доступ к микрофону запрещён. Разрешите его — без этого видны не все устройства."
            : e?.name === "NotReadableError"
            ? MIC_BUSY_MESSAGE
            : e?.name === "NotFoundError"
            ? "Микрофон не найден: без него нельзя ни проверить устройства, ни запустить голос. Подключите микрофон и нажмите «Проверить ещё раз»."
            : `Не удалось получить список устройств: ${e?.message || e}`,
      });
    }
  }, []);

  // мастер остановился на «Микрофон не найден», а микрофон подключили — проверяем устройства заново сами
  useEffect(() => {
    if (wizard.open && !wizard.scanning && wizard.noMic && newMicAppeared(wizard.noMic, physicalInputs(devices.inputs))) void openWizard();
  }, [wizard, devices.inputs, openWizard]);

  useEffect(() => {
    void getVbCableInfo().then(setCableInfo);
    void getAppMode().then(setAppMode);
  }, []);

  // «Установить VB-CABLE»: оригинальный установщик (UAC) → ждём появления устройства → мастер сам настроит маршрут
  const installCable = useCallback(async () => {
    if (cableBusy.current) return;
    cableBusy.current = true;
    setCableError("");
    setCableStatus("installing");
    try {
      await installVbCable();
      setCableStatus("verifying");
      for (let i = 0; i < 10; i++) {
        const list = await listDevices().catch(() => null);
        if (list) {
          setDevices(list);
          if (planVirtualMicSetup(list.outputs, list.inputs).state === "ready") break;
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      setCableStatus("done");
    } catch (e) {
      setCableError(errorText(e));
      setCableStatus("error");
    } finally {
      cableBusy.current = false;
    }
  }, []);

  const closeWizard = useCallback(() => {
    wizardSeq.current++;
    setWizard((w) => ({ ...w, open: false }));
  }, []);

  // кабель найден → один раз настраиваем маршрут и запускаем голос (в том числе когда кабель появился во время работы окна)
  useEffect(() => {
    if (!wizard.open || wizard.scanning || wizard.error || plan.state !== "ready" || wizardApplied.current) return;
    wizardApplied.current = true;
    setVirtualOnly(true);
    setOutputId(plan.sink.deviceId);
    setAutoStart(true);
  }, [wizard, plan]);

  useEffect(() => {
    if (!autoStart) return;
    setAutoStart(false);
    // Кабель появился, пока шёл тест без кабеля: голос уже «запущен» (running), но в кабель не идёт — переводим его на виртуальный
    // микрофон. Раньше здесь ничего не происходило, а мастер при этом сообщал, что голос идёт в виртуальный микрофон.
    const action = wizardActionOnCableReady({ running, preview, busy });
    if (action === "leave-preview") void leavePreview();
    else if (action === "start") void startNormal();
  }, [autoStart, running, preview, busy, startNormal, leavePreview]);

  // смена микрофона/шумоподавления требует перезапуска потока
  // выбранное устройство «после» без включённого чтения ни на что не влияет — и перезапускать голос из-за него незачем
  const postEff = postOn ? postId : "";
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    // Пока голос только запускается (busy), `running` ещё false — но запуск идёт со старыми настройками. Раньше смена микрофона,
    // шумодава или режима в этот момент терялась: голос оставался на прежнем устройстве. Остановка встаёт в очередь движка
    // после текущего запуска, а новый запуск берёт свежие настройки.
    if (!runningRef.current && !busyRef.current) return;
    const seq = ++restartSeq.current;
    if (!virtualOnlyRef.current) previewRef.current = false; // строгий режим выключили — тест больше не нужен, голос идёт обычным путём
    (async () => {
      await eng.stop();
      if (seq !== restartSeq.current) return; // пока останавливались, настройки сменились снова (или нажали «Остановить»)
      await startRef.current(); // всегда свежая версия start() — с актуальными настройками
    })();
  }, [inputId, nsEff, nativeCapture, directEngine, postEff, virtualOnly, eng]);
  // Голос запущен на запасном микрофоне (выбранного не было: USB ещё не проснулся после включения, гарнитуру не подключили),
  // а теперь выбранный появился — переходим на него. Одна попытка на каждое появление, чтобы не зациклиться.
  const micReturned = running && !busy && !!eng.missingMicId && eng.missingMicId === inputId && devices.inputs.some((d) => d.deviceId === inputId);
  const micRetried = useRef("");
  useEffect(() => {
    if (micRetried.current && !devices.inputs.some((d) => d.deviceId === micRetried.current)) micRetried.current = "";
  }, [devices.inputs]);
  useEffect(() => {
    if (!micReturned || micRetried.current === inputId) return;
    micRetried.current = inputId;
    void restartOnDeviceRef.current();
  }, [micReturned, inputId, eng]);
  // Выбран микрофон «по умолчанию», а система назначила другой (воткнули гарнитуру) — открываем новый. Вывод и
  // прослушивание так переезжали и раньше, а голос продолжал браться с прежнего микрофона.
  const micFollowed = useRef("");
  useEffect(() => {
    if (!running) { micFollowed.current = ""; return; }
    if (busy) return; // идёт запуск: список устройств ещё может быть старым
    const next = movedDefaultMic({ inputId, startedWith: eng.defaultMicLabel, inputs: devices.inputs, live: eng.live });
    if (!next || micFollowed.current === next) return; // одна попытка на каждую смену — без зацикливания
    micFollowed.current = next;
    void restartOnDeviceRef.current();
  }, [running, busy, devices.inputs, inputId, eng]);
  useEffect(() => {
    // это значение движок уже получил при запуске (даже если устройства нет и голос ушёл в системный выход)
    if (!running || outputId === eng.requestedOutputId) return;
    let cancelled = false;
    if (eng.live) {
      // прямой тракт: новое устройство вывода — перезапуск с актуальными настройками (доли секунды)
      if (!eng.preview && outputId !== eng.virtualMicId && (outputId || !virtualOnlyRef.current)) {
        const seq = ++restartSeq.current;
        void eng.stop().then(async () => {
          if (seq === restartSeq.current) await startRef.current();
        });
      } else {
        // перезапуск не нужен (голос уже там), но выбор надо запомнить: иначе прежнее пропавшее устройство, вернувшись,
        // перезапускало бы голос, а «Запустить голос» из трея отказывался, считая устройство заменённым
        void eng.setOutputDevice(outputId);
      }
      return;
    }
    eng
      .setOutputDevice(outputId)
      // название устройства лежит в движке, а не в состоянии React — перерисовываем схему маршрута
      .then(() => { if (!cancelled) setRouteTick((n) => n + 1); })
      .catch(async (e) => {
        if (cancelled) return;
        const reason = String(e?.message || e).replace(/\.$/, "");
        if (virtualOnlyRef.current) {
          // в строгом режиме нельзя продолжать «вслепую» — голос ушёл бы не туда
          await eng.stop();
          setRunning(false);
          setError(`Не удалось переключить виртуальный микрофон: ${reason}. Голос остановлен.`);
        } else {
          // голос остался на прежнем устройстве — список должен показывать его, а не то, что не открылось
          setOutputId(eng.virtualMicId);
          setError(`Не удалось переключить устройство вывода: ${reason}. Голос идёт в прежнее устройство.`);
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

  // Окно открыто заново, а голос всё это время шёл в оболочке — подхватываем его вместе с переключателями
  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    void eng
      .attach()
      .then((s) => {
        if (!alive || !s) return;
        previewRef.current = s.preview;
        setPreview(s.preview);
        setBypass(s.bypass);
        setMuted(s.muted);
        setMonitor(s.monitor);
        // окно выгружалось во время теста: прежнее значение потеряно, после теста прослушивание выключаем
        if (s.preview) monitorBeforePreview.current = false;
        setRunning(true);
      })
      .catch(() => undefined)
      .finally(() => alive && setAttached(true));
    return () => { alive = false; };
  }, [desktop, eng]);

  useEffect(() => {
    eng.onStatus = () => {
      setMonitorWarn(eng.monitorError);
      setRouteTick((n) => n + 1);
    };
    eng.onStopped = () => {
      setRunning(false);
      setPreview(false);
      endPreview();
    };
    return () => { eng.onStatus = null; eng.onStopped = null; };
  }, [eng, endPreview]);

  /** «Запустить голос» из трея открыл это окно: пока не запустили, выгружать его нельзя. */
  const [trayStart, setTrayStart] = useState(false);
  // Пока окно в трее, его можно выгрузить целиком: голос идёт в оболочке (или выключен) и странице нечего делать
  // Не выгружаем и когда: ждём возвращения выбранного микрофона (заметить его может только страница); голос выключен, а
  // «Микрофон выкл.» / «Эффекты выкл.» нажаты — новая страница забыла бы их, и «Запустить голос» из трея включил бы живой микрофон.
  const waitingForMic = running && !!eng.missingMicId;
  const pendingSwitches = !running && (muted || bypass);
  // Сообщение, которое пользователь ещё не видел или не закрыл (почему голос остановился, запись образца отменена):
  // новая страница его не знает — после открытия из трея было бы просто «Остановлено» без причины
  const unreadNotice = !!error || !!droppedRec;
  const canUnload = desktop && attached && !trayStart && !busy && !autoPending && !(awaitingDevice && autoStartVoice && !running) && !waitingForMic && !pendingSwitches && !unreadNotice && (!running || eng.live) && cableStatus !== "installing" && cableStatus !== "verifying";
  useEffect(() => {
    if (!desktop) return;
    if (canUnload) flushSave();
    void setUnloadable(canUnload);
  }, [desktop, canUnload, flushSave]);

  // --- Трей и автозапуск (Windows-приложение) --------------------------------------------------------------------
  const busyRef = useRef(busy);
  busyRef.current = busy;
  // встроенный голос и AI-поток не должны писать в кабель одновременно
  useEffect(() => {
    if (desktop && running) void stopAiStream();
  }, [desktop, running]);

  const stopRef = useRef(stop);
  stopRef.current = stop;
  const startNormalRef = useRef(startNormal);
  startNormalRef.current = startNormal;

  useEffect(() => {
    if (!desktop) return;
    void getShellInfo().then((info) => {
      if (!info) return;
      shellRef.current = info;
      setShell(info);
      setAutostartOn(info.autostart);
    });
  }, [desktop]);

  // Автозапуск могли отключить в «Диспетчере задач», пока программа работала: раздел «Программа» перечитывает, как есть
  useEffect(() => {
    if (!desktop || tab !== "app") return;
    let alive = true;
    const sync = () => void getShellInfo().then((info) => {
      if (!alive || !info) return;
      setShell(info);
      setAutostartOn(info.autostart);
    });
    sync();
    window.addEventListener("focus", sync);
    return () => { alive = false; window.removeEventListener("focus", sync); };
  }, [desktop, tab]);

  // «Крестик сворачивает в трей» — настройка хранится у страницы, оболочка узнаёт о ней при запуске и при смене
  useEffect(() => { void setCloseToTray(closeToTray); }, [closeToTray]);
  // «Запустить голос» из трея при выгруженном окне и изменившихся настройках: оболочка открыла скрытое окно и ждёт запуска
  const trayTimer = useRef(0);
  useEffect(() => {
    if (!desktop || !attached) return;
    void takeStartRequest().then((requested) => {
      if (!requested || eng.running) return;
      setTrayStart(true);
      // даём списку устройств загрузиться
      trayTimer.current = window.setTimeout(async () => {
        const ok = runningRef.current || (await startNormalRef.current());
        setTrayStart(false);
        if (!ok) void showWindow();
      }, 800);
    });
  }, [desktop, attached, eng]);
  useEffect(() => () => window.clearTimeout(trayTimer.current), []);

  // пункт «Запустить / Остановить голос» в меню значка
  useEffect(() => onTrayAction(async (action) => {
    if (action !== "toggle-voice" || busyRef.current) return;
    if (runningRef.current) {
      await stopRef.current();
    } else {
      // Итог берём из результата запуска, а не из runningRef: тот обновляется только при следующей перерисовке React
      // и сразу после `await` мог ещё хранить «не запущено» — окно выскакивало бы из трея и при удачном запуске.
      const ok = await startNormalRef.current();
      // не запустилось (нет кабеля, микрофон занят…) — показываем окно, чтобы было видно причину
      if (!ok) void showWindow();
    }
  }), []);

  // Автозапуск голоса при старте программы: с повторами, т.к. при входе в Windows звук и кабель появляются не сразу
  useEffect(() => {
    const st = autoRun.current;
    if (!supported) return;
    let dead = false;
    const attempt = async () => {
      if (dead) return;
      if (st.left <= 0) { setAutoPending(false); return; }
      if (!autoStartVoiceRef.current) { st.left = 0; setAutoPending(false); return; } // пользователь выключил автозапуск голоса
      if (runningRef.current) { st.left = 0; setAutoPending(false); return; } // уже запущено (вручную или мастером)
      if (busyRef.current) { st.timer = window.setTimeout(attempt, 1000); return; } // идёт другой запуск — подождём
      const shellNow = shellRef.current ?? (await getShellInfo());
      // окно открыто заново: голос уже настроен пользователем (или выключен им) — сами не запускаем
      if ((shellNow?.reopened && !st.rearmed) || runningRef.current || eng.running) { st.left = 0; setAutoPending(false); return; }
      st.left--;
      previewRef.current = false;
      const ok = await startRef.current();
      if (dead) return;
      if (ok) { st.left = 0; setAutoPending(false); setAwaitingDevice(false); return; }
      // запрет доступа к микрофону новым устройством не снимается; в остальных случаях ждём его и после повторов
      setAwaitingDevice(autoRun.current.denied !== true);
      if (st.left <= 0) {
        // окончательная неудача (нет разрешения на микрофон, кабель так и не появился). Если программа стартовала скрыто, в трее,
        // пользователь иначе не узнал бы, что голоса нет, — показываем окно: там видна причина.
        st.left = 0;
        setAutoPending(false);
        const info = shellRef.current ?? (await getShellInfo());
        if (!dead && info?.minimizedLaunch && !runningRef.current) void showWindow();
        return;
      }
      st.timer = window.setTimeout(attempt, AUTO_RETRY_MS);
    };
    autoAttempt.current = attempt;
    if (st.left > 0) st.timer = window.setTimeout(attempt, 800); // даём списку устройств загрузиться
    return () => { dead = true; window.clearTimeout(st.timer); };
  }, [supported]);

  // Повторы по таймеру кончились, а кабель или микрофон вернулся позже (выключатель на гарнитуре, переподключение через
  // час): без этого голос оставался выключенным, хотя «Включать голос автоматически» включено, и в трее об этом не узнать
  const seenDevices = useRef<Set<string>>(new Set());
  useEffect(() => {
    const now = deviceKeys(devices);
    const appeared = deviceAppeared(seenDevices.current, now);
    seenDevices.current = now;
    if (!appeared || !awaitingDevice || !autoStartVoice || running || busy || autoRun.current.left > 0) return;
    rearmAutoRun();
  }, [devices, awaitingDevice, autoStartVoice, running, busy, rearmAutoRun]);

  const refreshShell = useCallback(async () => {
    const info = await getShellInfo();
    if (!info) return;
    shellRef.current = info;
    setShell(info);
  }, []);

  const toggleAutostart = useCallback(async (v: boolean) => {
    setAutostartError("");
    setAutostartBusy(true);
    try {
      const actual = await setAutostart(v);
      setAutostartOn(actual);
      await refreshShell(); // чья запись теперь в автозагрузке — этой копии или другой
      if (v && !actual) setAutostartError("Windows не дала включить автозапуск (возможно, запись в автозагрузку запрещена политикой или антивирусом).");
      if (!v && actual) setAutostartError("Windows не дала выключить автозапуск. Отключите его в «Диспетчере задач» → «Автозагрузка».");
      // автозапуск без включения голоса почти бессмысленен — предлагаем сразу оба (можно отключить отдельно)
      if (v && actual) setAutoStartVoice(true);
      return actual === v;
    } catch (e) {
      setAutostartError(errorText(e));
      return false;
    } finally {
      setAutostartBusy(false);
    }
  }, [refreshShell]);

  // Первый запуск установленной версии: добавляем программу в автозагрузку один раз (VB-CABLE без работающей программы
  // молчит, а «забытый» переключатель — частая причина тишины). Дальше решает пользователь: баннер и переключатель
  // позволяют отключить. Портативную версию без просьбы пользователя в реестр не пишем.
  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    void (async () => {
      const [info, mode] = await Promise.all([getShellInfo(), getAppMode()]);
      if (!alive || !info) return;
      const flags = readJson(SHELL_KEY);
      if (isRecord(flags) && flags.autostartOffered === true) return;
      writeJson(SHELL_KEY, { autostartOffered: true });
      if (mode.portable || info.autostart || !info.autostartSupported) return;
      try {
        const actual = await setAutostart(true);
        if (!alive) return;
        setAutostartOn(actual);
        if (actual) {
          setAutoStartVoice(true);
          setAutostartBanner(true);
        }
      } catch (e) {
        if (alive) setAutostartError(errorText(e));
      }
    })();
    return () => { alive = false; };
  }, [desktop]);

  // что сделает крестик на самом деле: без значка в трее окно не прячется, даже если переключатель включён
  const hidesToTray = closeToTray && shell?.trayAvailable !== false;

  // подобранное вручную запоминается перед заменой: случайный клик по пресету не должен стирать настройки без возврата
  const keepCustom = () => { if (matchPreset(params, presetId) === null) setCustomParams(params); };
  const applyPreset = (id: string) => {
    keepCustom();
    const p = PRESETS.find((x) => x.id === id)!;
    setPresetId(id);
    setParams({ ...DEFAULT_PARAMS, ...p.params, outGain: params.outGain });
  };

  // отметка пресета следует за звуком: сдвинули ползунок — «свои настройки», вернули как было — снова пресет
  // (громкость в пресет не входит, поэтому на отметку не влияет)
  const onParams = (p: VoiceParams) => {
    // громкость — не часть «голоса»: выставленная сейчас переносится и в запомненные настройки, чтобы
    // «Вернуть мои настройки» не откатывала её на старую
    if (p.outGain !== params.outGain) setCustomParams((c) => c && { ...c, outGain: p.outGain });
    setParams(p);
    setPresetId(matchPreset(p, presetId));
  };
  const resetAll = () => { keepCustom(); setParams({ ...DEFAULT_PARAMS }); setPresetId("original"); };
  // возврат идёт мимо onParams: тот счёл бы восстанавливаемую громкость выставленной сейчас
  const restoreCustom = customParams && !soundsSame(customParams, params)
    ? () => { setParams(customParams); setPresetId(matchPreset(customParams, presetId)); }
    : undefined;

  const getSpectrum = useCallback(() => eng.getSpectrum(), [eng]);
  const getIn = useCallback(() => eng.getLevels().input, [eng]);
  const getOut = useCallback(() => eng.getLevels().output, [eng]);
  const getLevels = useCallback(() => eng.getLevels(), [eng]);
  const getGateClicks = useCallback(() => eng.gateClicks, [eng]);
  // здесь, а не в панели «Студия»: в трее панели нет, а значок не должен писать «голос работает», пока микрофон молчит
  const silentMic = useSilentMic(getIn, running && !muted && !eng.recovering);
  const isPostActive = useCallback(() => eng.postActive, [eng]);
  const getPostError = useCallback(() => eng.postError, [eng]);

  const getLatency = useCallback(() => eng.getLatency(), [eng]);

  const sinkSelected = devices.outputs.find((d) => d.deviceId === outputId);
  // без строгого режима пустой выбор — системный выход по умолчанию, а не кабель
  const plannedSink = !virtualOnly && !sinkSelected ? devices.outputs.find((d) => d.deviceId === "default") : sinkSelected ?? findVirtualSink(devices.outputs);
  const sinkName = running && eng.virtualMicLabel ? eng.virtualMicLabel : cleanLabel(plannedSink?.label ?? "");
  const routeKind: RouteKind = routeKindOf({ running, preview, virtualOnly, sinkId: eng.virtualMicId, sinkLabel: eng.virtualMicLabel });
  onCableRef.current = routeKind === "virtual";
  // схема до запуска показывает, куда голос пойдёт, а не всегда «CABLE Output»
  const chainRoute: RouteKind = running ? routeKind : !virtualOnly && !isVirtualLabel(plannedSink?.label ?? "") ? "speakers" : null;
  // Парное устройство записи («CABLE Output») существует только у виртуального кабеля. Для обычного выхода (динамики)
  // имя «микрофона для Discord» выдумывать нельзя — раньше там показывалось название самих динамиков.
  const appMicLabel = routeKind === "speakers" ? "" : isVirtualLabel(sinkName) ? pairedMicName(sinkName) : "";

  const recovering = running && eng.recovering;

  // В браузере голос живёт только вместе со вкладкой: случайный Ctrl+W молча обрывал его в Discord. Тест в наушниках
  // никому не слышен — его закрытию не мешаем. В Windows-приложении окно уходит в трей, спрашивать не о чем.
  const tabHoldsVoice = !desktop && running && !preview;
  useEffect(() => {
    if (!tabHoldsVoice) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ""; // старые Chromium спрашивают только так
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [tabHoldsVoice]);
  // выбранного микрофона нет и голос берётся с другого — это видно везде, где пишется «всё работает»
  const backupMic = running && !!eng.missingMicId;
  // по факту, а не по переключателю: и без строгого режима голос может идти в кабель
  const virtualMicActive = running && !recovering && routeKind === "virtual";
  // голос «идёт в кабель», но это тишина: зелёная галочка на кнопке в шапке была бы неправдой
  const cableSilent = virtualMicActive && (muted || silentMic);
  // шум эфира идёт и при молчащем микрофоне — тогда на выходе не тишина, а шипение и треск
  const airNoise = airNoiseOn(params, bypass);
  // сохранённое устройство, которого сейчас нет в системе (только когда список устройств уже получен с названиями)
  const gone = (list: MediaDeviceInfo[], id: string, known = list.some((d) => d.label)) => !!id && id !== "default" && id !== "communications" && known && !list.some((d) => d.deviceId === id);
  // названия получены хоть у одного устройства — доступ к микрофону есть, и пустой список микрофонов значит «их нет»
  const devicesKnown = [...devices.inputs, ...devices.outputs].some((d) => d.label);
  // названия получены (значит, списку можно верить), а микрофона среди устройств записи нет
  const noMicrophone = !running && devicesKnown && physicalInputs(devices.inputs).length === 0;
  const inputMissing = gone(devices.inputs, inputId, devicesKnown);
  const outputMissing = gone(devices.outputs, outputId);

  // подсказка и пункт меню значка в трее показывают, работает ли голос
  // «голос работает» — только когда он действительно идёт в программы с выбранным эффектом
  const trayNote = !running ? "" : eng.recovering ? "восстанавливаю устройство" : muted ? "микрофон выключен" : silentMic ? "тишина с микрофона" : preview ? "тест: в программы не идёт" : routeKind === "speakers" ? "в динамики, не в кабель" : bypass ? "эффекты выключены" : eng.missingMicId ? "запасной микрофон" : "";
  useEffect(() => { if (attached) void setTrayRunning(running, trayNote); }, [running, attached, trayNote]);

  // прослушивание в колонки — эхо и свист; в тесте оно включается само и по умолчанию идёт в системный выход
  const speakerHint = monitor && !monitorWarn ? monitorSpeakerHint(devices.outputs, monitorId) : "";
  // тест без кабеля слышен только в прослушивании: выключено или не открылось — голос не слышен нигде
  const previewSilent = running && preview && (!monitor || !!monitorWarn);
  const banner = previewNote({ monitor, monitorFailed: !!monitorWarn, recovering, muted, silentMic, bypass });
  // Equalizer APO и эффекты драйвера действуют только на обычный захват; Chromium (и WebView2) читает микрофон в raw-режиме
  // raw-режим и Equalizer APO — особенности Windows: в macOS и Linux пугать нечем
  const rawCapture = desktop
    ? nativeAvail && (running ? eng.captureMode === "browser" : !nativeCapture || nsEff)
    : hostOs() === "windows" && typeof navigator !== "undefined" && /Chrome|Chromium|Edg\//.test(navigator.userAgent);

  if (uiAsleep) return <div ref={rootRef} className="min-h-screen bg-ink-950" />;

  return (
    <div ref={rootRef} className="min-h-screen bg-ink-950 text-zinc-100">
      {/* Фон: два мягких пятна обычными радиальными градиентами. Раньше это были блоки с blur-[130px], которые браузер
          держал в отдельных слоях GPU и перерисовывал вместе с анимацией индикаторов (десятки МБ видеопамяти). */}
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          backgroundImage:
            "radial-gradient(closest-side at 0% 0%, rgba(109,124,255,0.12), transparent), radial-gradient(closest-side at 100% 55%, rgba(34,211,238,0.07), transparent)",
          backgroundSize: "900px 700px, 800px 650px",
          backgroundPosition: "-260px -300px, calc(100% + 260px) 50%",
          backgroundRepeat: "no-repeat",
        }}
      />

      {/* Шапка */}
      <header ref={headerRef} className="sticky top-0 z-30 border-b border-white/[0.07] bg-ink-950">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 xl:gap-x-2">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-accent to-accent-2 text-xl shadow-lg shadow-accent/25">🎛️</div>
            <div className="leading-tight">
              <h1 className="text-base font-bold tracking-tight">Voicemod Studio</h1>
              <p className="text-[11px] text-zinc-500 xl:hidden">голос в реальном времени</p>
            </div>
          </div>

          <nav className="order-3 -mb-1 flex w-full gap-0.5 overflow-x-auto sm:gap-1 md:order-none md:mb-0 md:w-auto xl:gap-0.5" aria-label="Разделы">
            {tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                aria-current={tab === t.id ? "page" : undefined}
                className={cn(
                  "relative flex flex-1 flex-col items-center gap-1 rounded-xl px-0.5 py-1.5 text-[10px] font-medium transition sm:flex-none sm:shrink-0 sm:flex-row sm:gap-2 sm:px-3.5 sm:py-2 sm:text-sm xl:gap-1.5 xl:px-2",
                  tab === t.id ? "bg-white/[0.1] text-white" : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
                )}
              >
                <span className="text-base leading-none md:hidden">{t.icon}</span>
                {t.label}
                {t.id === "external" && merged.length > 0 && (
                  <span className="absolute right-0 top-0 rounded-full bg-accent/25 px-1.5 text-[10px] font-semibold text-indigo-200 sm:static">{merged.length}</span>
                )}
              </button>
            ))}
          </nav>

          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            {/* выключенные микрофон и эффекты переживают остановку — кнопки остаются, чтобы это было видно и исправимо */}
            {(running || muted || bypass) && (
              <>
                <Btn pressed={bypass} onClick={() => setBypass(!bypass)} className={cn(bypass && "!border-amber-400/60 !bg-amber-400/15 !text-amber-200")} title="Пропустить сигнал без эффектов">
                  <span className="sm:hidden xl:inline">{bypass ? "FX выкл." : "FX вкл."}</span>
                  <span className="hidden sm:inline xl:hidden">{bypass ? "Эффекты выкл." : "Эффекты вкл."}</span>
                </Btn>
                <Btn pressed={muted} onClick={() => setMuted(!muted)} title={muted ? "Микрофон выключен" : "Микрофон включён"} className={cn(muted && "!border-red-400/60 !bg-red-500/20 !text-red-200")}>
                  <span aria-hidden>{muted ? "🔇" : "🎙"}</span>
                  <span className="sr-only sm:not-sr-only xl:sr-only"> {muted ? "Микрофон выкл." : "Микрофон вкл."}</span>
                </Btn>
              </>
            )}
            <button
              disabled={!supported}
              onClick={openWizard}
              title={cableSilent ? `${muted ? "Микрофон выключен" : "Тишина с микрофона"} — в виртуальный микрофон идёт ${!muted && airNoise ? "только шум эфира" : "тишина"}. Показать настройки` : virtualMicActive ? "Показать настройки виртуального микрофона" : "Найти виртуальный кабель, настроить маршрут и запустить голос"}
              className={cn(
                "flex items-center gap-2 whitespace-nowrap rounded-xl border px-2.5 py-2.5 sm:px-4 text-sm font-semibold transition disabled:opacity-50 xl:px-3",
                cableSilent
                  ? "border-amber-400/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                  : virtualMicActive
                  ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
                  : "border-cyan-400/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
              )}
            >
              <span aria-hidden>{cableSilent ? "⚠" : virtualMicActive ? "✓" : "➕"}</span>
              <span className="sr-only sm:not-sr-only">{virtualMicActive ? "Виртуальный микрофон" : "Создать виртуальный микрофон"}</span>
            </button>
            <button
              disabled={busy || !supported}
              onClick={running ? stop : startNormal}
              className={cn(
                "flex items-center gap-2 rounded-xl px-3.5 py-2.5 sm:px-5 text-sm font-semibold transition disabled:opacity-50 xl:px-3.5",
                running ? "bg-red-500/85 text-white hover:bg-red-500" : "bg-gradient-to-r from-accent to-accent-2 text-ink-950 shadow-lg shadow-accent/25 hover:brightness-110"
              )}
            >
              {running ? <span className="h-2.5 w-2.5 rounded-sm bg-white" /> : <StatusDot on={false} />}
              {busy ? "Запуск…" : running ? "Остановить" : "Запустить"}
            </button>
          </div>
        </div>
      </header>

      <div className="relative z-10 mx-auto max-w-[1400px] px-4 pb-14 pt-5">
        {!supported && (
          <div className="mb-4 rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-sm text-red-200">
            {unsupported}
          </div>
        )}
        {error && (
          <div role="alert" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-sm text-red-200">
            <div className="min-w-0">
              <span>{error}</span>
              {autoPending && autoStartVoice && !running && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-red-100/80">
                  <span>Автозапуск голоса повторит попытку через несколько секунд.</span>
                  <button onClick={cancelAutoRun} className="font-semibold underline hover:text-white">Не повторять</button>
                </div>
              )}
              {awaitingDevice && !autoPending && autoStartVoice && !running && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-red-100/80">
                  <span>Повторы по времени закончились. Когда появится кабель или микрофон, автозапуск попробует снова.</span>
                  <button onClick={cancelAutoRun} className="font-semibold underline hover:text-white">Не ждать</button>
                </div>
              )}
              {noCable && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    onClick={startPreview}
                    disabled={busy}
                    className="rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/25 disabled:opacity-50"
                  >
                    🎧 Запустить без виртуального микрофона (тест в наушниках)
                  </button>
                  <button
                    onClick={openWizard}
                    className="rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs font-semibold text-zinc-200 transition hover:bg-white/[0.1]"
                  >
                    Как установить кабель
                  </button>
                </div>
              )}
            </div>
            <button onClick={() => { setError(""); setNoCable(false); }} className="shrink-0 text-red-300 hover:text-white" aria-label="Закрыть">✕</button>
          </div>
        )}
        {droppedRec && (
          <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-sm text-amber-100">
            <span className="min-w-0">
              Запись образца {droppedRec === "key" ? "клавиатуры" : "мыши"} отменена: раздел «Клики» закрылся до кнопки «Готово». Прежние образцы не изменены.{" "}
              <button onClick={() => { setTab("clicks"); setDroppedRec(null); }} className="font-semibold underline hover:text-white">Записать заново</button>
            </span>
            <button onClick={forgetDroppedRec} className="shrink-0 text-amber-300 hover:text-white" aria-label="Закрыть">✕</button>
          </div>
        )}
        {saveFailed && (
          <div role="alert" className="mb-4 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-sm text-amber-100">
            Настройки и записанные образцы щелчков не сохраняются: хранилище {desktop ? "программы" : "браузера"} их не принимает.
            Всё работает, пока {desktop ? "программа запущена" : "вкладка открыта"}, но после перезапуска вернутся прежние значения.
          </div>
        )}
        {returned && !running && (
          <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-3 text-sm text-emerald-100">
            <span className="min-w-0">
              {returned} {autoPending && autoStartVoice ? "Автозапуск сейчас поднимет голос сам." : "Голос остановлен — нажмите «Запустить»."}
            </span>
            <button onClick={() => setReturned("")} className="shrink-0 text-emerald-300 hover:text-white" aria-label="Закрыть">✕</button>
          </div>
        )}
        {/* баннер описывает только то, что включено сейчас: выключили автозапуск в «Программе» — его нет */}
        {autostartBanner && autostartOn && (
          <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/30 bg-accent/10 p-3 text-sm text-indigo-100">
            <span>
              🚀 Voicemod Studio добавлена в автозагрузку: при входе в Windows она запустится{shell?.trayAvailable !== false && " свёрнутой в трей"}
              {autostartVoiceNote({
                autoStartVoice,
                virtualOnly,
                cableFound: !!findVirtualSink(devices.outputs),
                cableMissing: devices.outputs.some((d) => d.label) && !findVirtualSink(devices.outputs),
              })}{hidesToTray && " Закрытие окна убирает программу в трей, а не завершает её."}
              {autostartError && <span className="mt-1 block text-amber-200">{autostartError}</span>}
            </span>
            <span className="flex shrink-0 gap-2">
              <button
                // баннер убирается только когда автозапуск действительно выключен — иначе он «отключён» лишь на вид
                onClick={async () => {
                  if (!(await toggleAutostart(false))) return;
                  setAutoStartVoice(false);
                  setAutostartBanner(false);
                }}
                disabled={autostartBusy}
                className="rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs font-semibold text-zinc-200 transition hover:bg-white/[0.1]"
              >
                Отключить автозапуск
              </button>
              <button
                onClick={() => setAutostartBanner(false)}
                className="rounded-lg border border-accent/40 bg-accent/20 px-3 py-1.5 text-xs font-semibold transition hover:bg-accent/30"
              >
                Понятно
              </button>
            </span>
          </div>
        )}
        {running && (eng.engineNote || eng.captureNote) && (
          <div role="status" className="mb-4 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-sm text-amber-100">
            {eng.engineNote || eng.captureNote}
          </div>
        )}
        {running && !recovering && !!eng.missingMicId && (
          <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-sm text-amber-100">
            <span>Выбранный микрофон не подключён — сейчас голос берётся с другого{eng.micLabel ? `: «${eng.micLabel}»` : ""}. Когда выбранный вернётся, приложение переключится на него.</span>
            <button onClick={() => setTab("route")} className="shrink-0 rounded-lg border border-amber-300/40 bg-amber-400/15 px-3 py-1.5 text-xs font-semibold transition hover:bg-amber-400/25">
              Выбрать другой
            </button>
          </div>
        )}
        {running && preview && (
          <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-400/30 bg-cyan-500/10 p-3 text-sm text-cyan-100">
            <span>
              {banner.silent ? "🔇" : "🎧"} Тестовый режим: {banner.lead}<b>{banner.strong}</b>{banner.tail} В Discord / OBS / игры он не попадает.
              {findVirtualSink(devices.outputs) ? " Виртуальный кабель уже найден — можно перейти на виртуальный микрофон." : ` Чтобы отдать голос в другие программы, установите ${cableGuide().name}.`}
            </span>
            {running && !monitor && (
              <button onClick={() => setMonitor(true)} className="shrink-0 rounded-lg border border-cyan-300/40 bg-cyan-400/15 px-3 py-1.5 text-xs font-semibold transition hover:bg-cyan-400/25">
                Включить прослушивание
              </button>
            )}
            {/* без кабеля «запустить через него» нельзя: такая кнопка только обрывала тест ошибкой */}
            <button
              onClick={findVirtualSink(devices.outputs) ? leavePreview : openWizard}
              disabled={busy}
              className="shrink-0 rounded-lg border border-cyan-300/40 bg-cyan-400/15 px-3 py-1.5 text-xs font-semibold transition hover:bg-cyan-400/25 disabled:opacity-50"
            >
              {findVirtualSink(devices.outputs) ? "Запустить через виртуальный микрофон" : cableInfo?.available ? "Установить VB-CABLE…" : "Как установить кабель"}
            </button>
          </div>
        )}

        <SignalChain
          running={running && !recovering}
          recovering={recovering}
          preview={preview}
          bypass={bypass}
          micLabel={micName}
          // и до запуска: сохранённого микрофона нет — схема называет запасной, а не выдаёт его за выбранный
          backupMic={running ? backupMic && !recovering : inputMissing && !noMicrophone}
          noMicrophone={noMicrophone}
          unchecked={!running && !devices.outputs.some((d) => d.label)}
          appMicLabel={appMicLabel}
          routeKind={chainRoute}
          muted={muted}
          silent={silentMic}
          airNoise={airNoise}
          sinkName={sinkName}
          pre={pre}
          post={post}
          clickGate={clickGate.enabled}
          noEffects={matchPreset(params) === "original"}
          cableMissing={devices.outputs.some((d) => d.label) && !findVirtualSink(devices.outputs)}
          onOpenExternal={() => setTab("external")}
          previewSilent={previewSilent}
          previewSpeakers={!!speakerHint}
          rawCapture={rawCapture}
        />

        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_280px] lg:grid-cols-[minmax(0,1fr)_340px]">
          <main className="min-w-0">
            {tab === "voice" && <VoicePanel params={params} setParams={onParams} presetId={presetId} onPreset={applyPreset} onReset={resetAll} onRestore={restoreCustom} bypass={bypass} running={running} recovering={recovering} muted={muted} onEnableEffects={() => setBypass(false)} />}
            {tab === "ai" && desktop && <AiPanel builtinRunning={running} onStopBuiltin={stop} />}
            {tab === "clicks" && (
              <ClickPanel running={running} recovering={recovering} busy={busy} settings={clickGate} setSettings={setClickGate} engine={eng} inputId={inputIdEff} getClicks={getGateClicks} native={nativeCapture && !nsEff} noiseSuppression={nsEff} pre={preIds} onRecordStart={forgetDroppedRec} onRecordDropped={setDroppedRec} />
            )}
            {tab === "route" && (
              <RoutePanel
                running={running}
                mics={mics}
                defaultMicName={!inputId || inputId === "default" ? micName : ""}
                outputs={devices.outputs}
                inputId={inputId}
                setInputId={setInputId}
                outputId={outputId}
                setOutputId={setOutputId}
                virtualOnly={virtualOnly}
                setVirtualOnly={setVirtualOnly}
                monitor={monitor}
                setMonitor={setMonitor}
                monitorId={monitorId}
                setMonitorId={setMonitorId}
                noMicrophone={noMicrophone}
                inputMissing={inputMissing}
                outputMissing={outputMissing}
                monitorWarn={monitorWarn}
                speakerHint={speakerHint}
                inputGain={inputGain}
                setInputGain={setInputGain}
                noiseSuppression={noiseSuppression}
                setNoiseSuppression={setNoiseSuppression}
                noise={noise}
                detected={detected}
                micProcessing={running ? eng.micProcessing : {}}
                nativeAvail={nativeAvail}
                nativeCapture={nativeCapture}
                setNativeCapture={setNativeCapture}
                directEngine={directEngine}
                setDirectEngine={setDirectEngine}
                live={running && eng.live}
                captureMode={running ? eng.captureMode : null}
                captureNote={running ? eng.captureNote : ""}
                nativeDevice={running ? eng.nativeDevice : ""}
                sinkLabel={running ? eng.virtualMicLabel : ""}
                routeKind={routeKind}
                recovering={recovering}
                muted={muted}
                silent={silentMic}
                airNoise={airNoise}
                onOpenExternal={() => setTab("external")}
                onCreateVirtualMic={openWizard}
              />
            )}
            {tab === "external" && (
              <ExternalPanel
                manual={external}
                setManual={setExternal}
                merged={merged}
                detected={detected}
                noise={noise}
                warnings={warnings}
                running={running}
                preview={preview}
                speakers={routeKind === "speakers"}
                sinkLabel={sinkName}
                recovering={recovering}
                muted={muted}
                monitor={monitor}
                nativeCapture={running ? eng.captureMode === "native" : nativeAvail && nativeCapture && !nsEff}
                inputs={devices.inputs}
                devicesKnown={devicesKnown}
                postOn={postOn}
                setPostOn={setPostOn}
                postId={postId}
                setPostId={setPostId}
                monitorPost={monitorPost}
                setMonitorPost={setMonitorPost}
                getLevels={getLevels}
                isPostActive={isPostActive}
                getPostError={getPostError}
                openHelp={() => setTab("help")}
              />
            )}
            {tab === "app" && desktop && (
              <AppPanel
                info={shell}
                autostart={autostartOn}
                onAutostart={toggleAutostart}
                autostartBusy={autostartBusy}
                error={autostartError}
                autoStartVoice={autoStartVoice}
                setAutoStartVoice={setAutoStartVoice}
                closeToTray={closeToTray}
                setCloseToTray={setCloseToTrayState}
                running={running}
                preview={preview}
                muted={muted}
                recovering={recovering}
                bypass={bypass}
                speakers={routeKind === "speakers"}
                backupMic={backupMic}
                silent={silentMic}
                portable={appMode.portable}
                hidesToTray={hidesToTray}
                virtualOnly={virtualOnly}
                onHide={() => void hideToTray()}
                onQuit={() => {
                  flushSave(); // выход не даёт странице события закрытия: изменения последних долей секунды терялись
                  void quitApp();
                }}
              />
            )}
            {tab === "help" && <HelpPanel />}
          </main>

          {/* с 900 px панель сбоку: в минимальном окне программы (960 px) она уезжала в самый низ, и ни уровней, ни статуса не было видно */}
          <aside className="min-[900px]:sticky min-[900px]:top-[calc(var(--header-h,68px)+16px)] min-[900px]:self-start">
            <LivePanel
              speakerHint={speakerHint}
              inputGain={inputGain}
              recovering={recovering}
              running={running}
              busy={busy}
              backupMic={backupMic}
              preview={preview}
              previewSilent={previewSilent}
              unsupported={!supported}
              noMicrophone={noMicrophone}
              cableMissing={virtualOnly && devices.outputs.some((d) => d.label) && !findVirtualSink(devices.outputs)}
              // до запуска — куда голос пойдёт, чтобы индикатор не был подписан «В кабель» при выводе в динамики
              routeKind={running ? routeKind : chainRoute}
              bypass={bypass}
              muted={muted}
              getSpectrum={getSpectrum}
              getIn={getIn}
              getOut={getOut}
              sampleRateKHz={Math.round(eng.actualSampleRate / 100) / 10}
              getLatency={getLatency}
              externalCount={merged.length}
              // при чтении браузером — то, что он реально применил, а не то, что просили
              noiseOn={running && eng.captureMode === "browser" ? eng.micProcessing.noiseSuppression ?? nsEff : nsEff}
              monitorWarn={monitor ? monitorWarn : ""}
              silent={silentMic}
              airNoise={airNoise}
            />
            {monitor && !running && <p className="mt-3 px-1 text-[11px] text-zinc-500">Прослушивание включено — звук появится после запуска.</p>}
          </aside>
        </div>

        <footer className="mt-12 text-center text-xs text-zinc-600">
          Voicemod Studio {__APP_VERSION__} · открытый проект · звук обрабатывается локально, ничего не отправляется на сервер
          {appMode.portable && (
            <div className="mt-1 text-zinc-500">
              {portableNote(appMode.dataDir)}
            </div>
          )}
        </footer>
      </div>

      {/* мастер вне контейнера z-10: иначе его слой оказывается под липкой шапкой (z-30) */}
      {wizard.open && (
        <VirtualMicWizard
          scanning={wizard.scanning}
          scanError={wizard.error}
          plan={plan}
          // тестовый режим — не «голос идёт в виртуальный микрофон»: мастер предлагает запустить его через кабель
          running={voiceIsLive({ running, preview })}
          muted={muted}
          bypass={bypass}
          noEffects={matchPreset(params) === "original"}
          recovering={recovering}
          silent={silentMic}
          backupMic={backupMic ? eng.micLabel : undefined}
          busy={busy}
          startError={error}
          strict={virtualOnly}
          hidesToTray={hidesToTray}
          startsWithWindows={autostartOn && autoStartVoice && !shell?.autostartOther}
          cable={
            cableInfo?.available
              ? { available: true, version: cableInfo.version, status: cableStatus, error: cableError, onInstall: installCable }
              : undefined
          }
          onRescan={openWizard}
          onStart={preview ? leavePreview : startNormal}
          onStop={stop}
          onClose={closeWizard}
        />
      )}
    </div>
  );
}
