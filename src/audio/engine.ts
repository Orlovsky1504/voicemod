import { DEFAULT_PARAMS, VoiceParams, NOISE_OFF_EPS } from "./presets";
import {
  MONITOR_RX_NAME,
  MONITOR_SOURCE,
  MONITOR_TX_NAME,
  NATIVE_FEED_NAME,
  WORKLET_NAME,
  WORKLET_SOURCE,
  nativeFeedTuning,
  pitchLatencyMs,
  pitchShifterActive,
  pitchWindowSec,
} from "./worklet";
import { addWorkletModule } from "./addWorklet";
import { LatencyInfo, computeLatency } from "./latency";
import { CLICK_GATE_SOURCE, GATE_LATENCY_SAMPLES, GATE_NAME, TAP_NAME } from "./clickGateWorklet";
import { ClickGateSettings, DEFAULT_CLICK_GATE, gateMessage } from "./clickProfile";
import { sanitizeParams } from "./sanitize";
import { distortionMakeup, ringMakeup } from "./loudness";
import { defaultMicOf } from "./followDefaultMic";
import { LiveControls, LiveState, liveForget, liveSetMeta, liveStart, liveState, liveStop, liveTap, liveUpdate } from "./liveEngine";
import { createSerialQueue } from "@/utils/serial";
import { nativeMicAvailable, startNativeMic, stopNativeMic } from "@/utils/nativeMic";
import {
  VirtualMicError,
  assertVirtualRoute,
  cleanLabel,
  findVirtualSink,
  firstPhysicalInput,
  isSpeakerCaptureLabel,
  isUnsuitableMicLabel,
  isVirtualLabel,
  monitorHitsVirtualMic,
  monitorLeaksToCable,
  sinkRef,
  MONITOR_LEAK_MESSAGE,
  nativeDeviceName,
  wouldLoop, cableMicName } from "./virtualMic";

export interface DeviceLists {
  inputs: MediaDeviceInfo[];
  outputs: MediaDeviceInfo[];
}

export async function listDevices(): Promise<DeviceLists> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return {
    inputs: all.filter((d) => d.kind === "audioinput"),
    outputs: all.filter((d) => d.kind === "audiooutput"),
  };
}

/**
 * Браузер скрывает названия устройств, пока нет разрешения на микрофон. Запрашиваем его на мгновение
 * (поток сразу закрывается), чтобы увидеть «CABLE Input» и другие устройства по именам.
 * Вызывать только из действия пользователя.
 */
export async function ensureDeviceLabels(): Promise<void> {
  const { inputs, outputs } = await listDevices();
  if ([...inputs, ...outputs].some((d) => d.label)) return;
  const s = await navigator.mediaDevices.getUserMedia({ audio: true });
  s.getTracks().forEach((t) => t.stop());
}

export interface StartOptions {
  /** Физический микрофон, звук которого захватывается. */
  inputId: string;
  /**
   * Виртуальный микрофон: устройство воспроизведения виртуального кабеля («CABLE Input»),
   * в которое уходит весь голос. Другие приложения читают его парное устройство записи («CABLE Output»).
   * В строгом режиме пустое/устаревшее значение заменяется найденным кабелем.
   */
  outputId: string;
  /** Строгий режим: голос уходит ТОЛЬКО в виртуальный микрофон, никогда — в динамики по умолчанию. */
  virtualOnly?: boolean;
  monitorId: string;
  noiseSuppression: boolean;
  /**
   * Читать микрофон через Windows-оболочку (обычный режим WASAPI), а не через getUserMedia. Только так на голос
   * действуют Equalizer APO и прочие системные обработчики: WebView2 открывает микрофон в raw-режиме, который их обходит.
   * По умолчанию включено; работает только в Windows-приложении и не вместе с шумоподавлением браузера.
   */
  nativeCapture?: boolean;
  /**
   * Прямой звуковой тракт Windows-приложения (без Web Audio): минимальная задержка и память. По умолчанию включён;
   * не действует при шумоподавлении браузера и выключенном захвате через Windows.
   */
  directEngine?: boolean;
  /** Устройство записи «после внешней обработки» (например CABLE Output). Пусто — не захватывать. */
  postCaptureId?: string;
  /**
   * Тестовый режим (без виртуального микрофона): голос обрабатывается, но основной выход молчит —
   * ни в динамики, ни в приложения он не уходит; слышно только в прослушивании (наушники).
   */
  preview?: boolean;
}

type SinkAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };

/** Ниже этой доли эхо считается выключенным (в линию задержки ничего не подаётся) — как в прямом тракте. */
const ECHO_OFF_EPS = 0.001;
/** Ниже этой доли реверб считается выключенным (импульс не нужен). */
const REVERB_OFF_EPS = 0.001;

/** Единый размер окна всех анализаторов (вход, выход, «после кабеля»). */
const ANALYSER_FFT = 2048;

/**
 * Запас ограничителя по входу: кривая покрывает ±LIMITER_RANGE (≈ +12 дБ над 0 дБFS). WaveShaper видит вход только в пределах
 * −1…+1, поэтому перед ним стоит гейн 1/LIMITER_RANGE. Раньше кривая заканчивалась на ±1: всё громче 0 дБFS (усиление микрофона
 * до +24 дБ, выходная громкость +12 дБ, эффекты) резалось жёстко на уровне 0,952 — а не прижималось мягко.
 */
export const LIMITER_RANGE = 4;

/**
 * Кривая мягкого ограничителя: линейно до порога, выше — tanh-колено до ±1. Экспортируется для тестов.
 * `range` — какому входному уровню соответствует край кривой (WaveShaper растягивает кривую на вход −1…+1,
 * поэтому при range > 1 перед шейпером нужен гейн 1/range). Выход всегда в пределах ±1.
 */
export function makeLimiterCurve(threshold = 0.8, size = 4097, range = 1): Float32Array<ArrayBuffer> {
  const c = new Float32Array(size);
  const room = 1 - threshold;
  for (let i = 0; i < size; i++) {
    const x = ((i / (size - 1)) * 2 - 1) * range; // выше входа ±range — крайнее значение (≈ ±1)
    const a = Math.abs(x);
    c[i] = a <= threshold ? x : Math.sign(x) * (threshold + room * Math.tanh((a - threshold) / room));
  }
  return c;
}

export function makeDistortionCurve(amount: number) {
  const n = 2048;
  const curve = new Float32Array(n);
  const k = 1 + amount * 40;
  const norm = Math.tanh(k);
  const makeup = distortionMakeup(amount);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = ((1 - amount) * x + amount * (Math.tanh(k * x) / norm)) * makeup;
  }
  return curve;
}

/** Кривая «рации»: tanh с большим запасом по усилению (≈ +8 дБ на тихом сигнале, жёсткий предел на громком). */
function makeRadioClipCurve() {
  const n = 2048;
  const k = 2.5;
  const curve = new Float32Array(n);
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

function makeImpulse(ctx: BaseAudioContext, seconds: number) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3.2);
    }
  }
  return buf;
}

/**
 * Шум эфира для «рации»: ровное шипение и редкие короткие трески. Буфер зациклен (3 с, концы совпадают по уровню),
 * поэтому повтор на слух не заметен. Громкость задаёт radioNoise.
 */
function makeStaticNoise(ctx: BaseAudioContext) {
  const len = Math.floor(ctx.sampleRate * 3);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * 0.6;
  // треск: ~7 коротких всплесков в секунду со случайной силой
  const pops = Math.floor(3 * 7);
  for (let k = 0; k < pops; k++) {
    const at = Math.floor(Math.random() * (len - 1));
    const dur = Math.floor(ctx.sampleRate * (0.001 + Math.random() * 0.004));
    const amp = 0.4 + Math.random() * 0.6;
    for (let i = 0; i < dur && at + i < len; i++) d[at + i] += (Math.random() * 2 - 1) * amp * (1 - i / dur);
  }
  for (let i = 0; i < len; i++) d[i] = Math.max(-1, Math.min(1, d[i]));
  return buf;
}

/** Сколько ждать, пока браузер запустит звуковой движок. */
export const RESUME_TIMEOUT_MS = 8000;

/**
 * Без устройства вывода (или при запрещённом автовоспроизведении) `resume()` не отвечает вовсе: кнопка навсегда
 * оставалась «Запуск…», а микрофон — открытым. Ждём ограниченное время и говорим, что случилось.
 */
export async function resumeOrFail(ctx: Pick<AudioContext, "resume" | "state">, timeoutMs = RESUME_TIMEOUT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("звуковой движок браузера не запустился — проверьте, что в системе есть рабочее устройство вывода звука")), timeoutMs);
  });
  try {
    await Promise.race([ctx.resume(), late]);
  } finally {
    clearTimeout(timer);
  }
}

const ZERO_LEVELS: Readonly<{ input: number; output: number; post: number }> = Object.freeze({ input: 0, output: 0, post: 0 });

export const MONITOR_GONE_MESSAGE = "Выбранное устройство прослушивания отключено — себя вы сейчас не слышите. Подключите его или выберите другое.";

export class VoiceEngine {
  ctx: SinkContext | null = null;
  running = false;
  /** Вызывается, если входное устройство пропало/отключено во время работы. */
  onEnded: (() => void) | null = null;
  /** Изменилось состояние прямого тракта (ошибка прослушивания, восстановление устройств). */
  onStatus: (() => void) | null = null;
  /** Голос остановили не из этой страницы (меню трея). */
  onStopped: (() => void) | null = null;
  /** Захватывается ли сейчас сигнал после внешней обработки (второй вход — CABLE Output). */
  postActive = false;
  /** Причина, по которой захват «после обработки» не включился (для показа в интерфейсе). */
  postError = "";
  actualSampleRate = 48000;
  baseLatencyMs = 0;
  /** Реальный id устройства виртуального микрофона, в которое идёт голос ("" — системный выход по умолчанию). */
  virtualMicId = "";
  virtualMicLabel = "";
  /** Название системного выхода по умолчанию — туда идёт голос, когда `virtualMicId` пуст. */
  private defaultSinkLabel = "";
  /**
   * Устройство вывода, о котором просил интерфейс при запуске или переключении. Отличается от `virtualMicId`, когда
   * устройства нет и голос ушёл в другое: повторный перезапуск из-за этой разницы не нужен.
   */
  requestedOutputId = "";
  /** Запущен тестовый режим: основной выход заглушен, звук идёт только в прослушивание. */
  preview = false;
  /** Запуск был в строгом режиме: голос обязан идти только в виртуальный кабель (на лету на «по умолчанию» не переключается). */
  private strictRoute = false;
  /**
   * Микрофон, о котором просили, но которого не оказалось: голос идёт с другого. Когда он появится, интерфейс
   * перезапустит голос — иначе список показывал бы выбранный микрофон, а звук шёл бы с запасного. "" — всё штатно.
   */
  missingMicId = "";
  /** Название физического микрофона, который захвачен. */
  micLabel = "";
  /**
   * Что браузер реально применил к микрофону (MediaTrackSettings). Нужно, чтобы поймать двойную обработку:
   * если WebView/браузер всё равно включил своё шумоподавление или АРУ поверх внешней программы.
   */
  micProcessing: { noiseSuppression?: boolean; autoGainControl?: boolean; echoCancellation?: boolean } = {};
  /**
   * Как читается микрофон: «native» — через Windows (обычный режим, Equalizer APO и другие обработчики системы применяются),
   * «browser» — через getUserMedia (WebView2/Chromium открывает его в raw-режиме, который системную обработку обходит).
   */
  captureMode: "native" | "browser" = "browser";
  /** Задержка захвата, о которой сообщил браузер (MediaTrackSettings.latency, мс); 0 — не сообщил. */
  micTrackLatencyMs = 0;
  /** Отчёт приёмника микрофона из Windows-оболочки: реальная глубина очереди (сглажена), текущий запас, число обрывов. */
  private feedStats: { depthMs: number; targetMs: number; underruns: number } | null = null;
  /** Почему микрофон читается не через Windows (или что нужно знать об этом режиме). Пусто — всё штатно. */
  captureNote = "";
  /** Название микрофона, как его открыла Windows (только в режиме «native»). */
  nativeDevice = "";
  /** Почему мониторинг заблокирован (устройство для прослушивания недоступно). Пусто — всё в порядке. */
  monitorError = "";

  /** Сколько щелчков клавиатуры/мыши подавлено с запуска (счётчик из подавителя). */
  gateClicks = 0;

  /** Устройство пропало, прямой тракт пытается открыть его заново: голос сейчас никуда не идёт. */
  recovering = false;
  /** Голос идёт по прямому тракту в Rust (Web Audio не используется). */
  live = false;
  /** Почему прямой тракт не используется, хотя включён. */
  engineNote = "";
  /** Что было микрофоном по умолчанию при запуске (см. followDefaultMic.ts). */
  defaultMicLabel = "";
  private liveStats: LiveState | null = null;
  private livePoll: ReturnType<typeof setTimeout> | null = null;
  private livePushQueued = false;
  private liveMonitorDevice = "";
  private spectrumAt = -Infinity;

  private stream: MediaStream | null = null;
  /** Устройство открытого микрофона (браузерные дорожки в режиме Windows-захвата уже остановлены). */
  private micDeviceId = "";
  /** Номер своего захвата в оболочке; null — захвата нет. */
  private nativeSession: number | null = null;
  /** Период захвата Windows (мс); 0 — неизвестен. */
  private captureBlockMs = 0;
  private captureWatchdog: ReturnType<typeof setInterval> | null = null;
  private source: AudioNode | null = null;
  private inputGain!: GainNode;
  private gateNode: AudioWorkletNode | null = null;
  /** Подавитель выключен и его обработчик «спит» (не считает БПФ). */
  private gateAsleep = false;
  private gateSleepTimer: ReturnType<typeof setTimeout> | null = null;
  private gateSend!: GainNode;
  private gateDirect!: GainNode;
  private cleanBus!: GainNode;
  /** Перекрывает голос перед всеми эффектами, пока микрофон выключен. */
  private voiceGate!: GainNode;
  /** Голос в обработанную ветку (закрыт, пока эффекты выключены). */
  private fxSend!: GainNode;
  private clickGate: ClickGateSettings = { ...DEFAULT_CLICK_GATE };
  private inAnalyser!: AnalyserNode;
  private pitch!: AudioWorkletNode;
  private ringOsc!: OscillatorNode;
  private ringMul!: GainNode;
  private ringWet!: GainNode;
  private ringDry!: GainNode;
  private ringSum!: GainNode;
  private shaper!: WaveShaperNode;
  private radioDry!: GainNode;
  private radioHp!: BiquadFilterNode;
  private radioHp2!: BiquadFilterNode;
  private radioLp!: BiquadFilterNode;
  private radioLp2!: BiquadFilterNode;
  private radioPeak!: BiquadFilterNode;
  private radioSat!: WaveShaperNode;
  private radioMakeup!: GainNode;
  private radioWet!: GainNode;
  private radioSum!: GainNode;
  /** Источник шума эфира существует только пока radioNoise > 0 (буфер 3 с и зацикленное воспроизведение иначе впустую). */
  private noiseSrc: AudioBufferSourceNode | null = null;
  private noiseIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private noiseBand!: BiquadFilterNode;
  private noiseGain!: GainNode;
  /** Вход линии эха: закрыт, пока эхо выключено. */
  private echoIn!: GainNode;
  private echoDelay!: DelayNode;
  private echoFb!: GainNode;
  private echoWet!: GainNode;
  private echoDry!: GainNode;
  private echoSum!: GainNode;
  private reverb!: ConvolverNode;
  private revWet!: GainNode;
  private revDry!: GainNode;
  private revSum!: GainNode;
  private wetGain!: GainNode;
  private dryGain!: GainNode;
  private master!: GainNode;
  private limiter!: WaveShaperNode;
  /** Гейн 1/LIMITER_RANGE перед ограничителем (кривая покрывает уровни выше 0 дБFS). */
  private limiterPre!: GainNode;
  private outAnalyser!: AnalyserNode;
  private monitorGain!: GainNode;
  /** Передатчик звука прослушивания в основном контексте (см. MONITOR_SOURCE в worklet.ts). */
  private monitorTx: AudioWorkletNode | null = null;
  /** Отдельный AudioContext наушников — создаётся при первом включении прослушивания и закрывается, если оно давно выключено. */
  private monitorCtx: SinkContext | null = null;
  private monitorRx: AudioWorkletNode | null = null;
  private monitorOpening: Promise<void> | null = null;
  private monitorIdleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Реальная задержка буфера наушников (мс): baseLatency контекста наушников. 0 — прослушивание не открыто. */
  monitorBaseMs = 0;
  private fallbackDest: MediaStreamAudioDestinationNode | null = null;
  private fallbackEl: SinkAudio | null = null;
  private postStream: MediaStream | null = null;
  private postSource: MediaStreamAudioSourceNode | null = null;
  private postAnalyser: AnalyserNode | null = null;
  private postMonGain: GainNode | null = null;
  private monitorOn = false;
  /** Устройство мониторинга не удалось выбрать — мониторинг молчит, чтобы звук не ушёл в динамики по умолчанию. */
  private monitorBlocked = false;
  private monitorPost = false;
  private lastReverbSize = -1;
  private reverbTimer: ReturnType<typeof setTimeout> | null = null;
  /** Отложенное освобождение импульса реверба после его выключения. */
  private reverbIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDistortion = -1;
  private params: VoiceParams = { ...DEFAULT_PARAMS };
  private bypass = false;
  private muted = false;
  /** Усиление микрофона (дБ) хранится в движке, чтобы пережить перезапуск потока (смена микрофона и т. п.). */
  private inputGainDb = 0;
  /** start()/stop() выполняются строго по очереди — иначе быстрый перезапуск «теряет» запуск или оставляет поток открытым. */
  private readonly enqueue = createSerialQueue();
  /** Размер буфера подгоняется под fftSize анализатора (раньше был 1024 при анализаторе 2048 — читалась только старая половина окна). */
  private tdBuf = new Float32Array(ANALYSER_FFT);
  private fdBuf = new Uint8Array(ANALYSER_FFT / 2);
  private postFdBuf = new Uint8Array(ANALYSER_FFT / 2);
  /** Устройство прослушивания, выбранное пользователем ("" — по умолчанию). */
  private monitorDeviceId = "";

  private async openMic(opts: StartOptions, idOverride?: string): Promise<MediaStream> {
    const inputId = idOverride ?? opts.inputId;
    const base: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: opts.noiseSuppression,
      autoGainControl: false,
      channelCount: 1,
      // просим минимальную задержку захвата (необязательное пожелание: браузер, не умеющий этого, просто проигнорирует)
      latency: { ideal: 0 },
    } as MediaTrackConstraints; // `latency` есть в спецификации и в Chromium, но не в lib.dom
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...base, deviceId: inputId ? { exact: inputId } : undefined },
      });
    } catch (e) {
      // сохранённый микрофон отсутствует (другой ПК / отключён) — пробуем устройство по умолчанию
      const name = (e as { name?: string })?.name;
      if (inputId && (name === "OverconstrainedError" || name === "NotFoundError")) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: base });
        if (!idOverride && inputId !== "default" && inputId !== "communications") this.missingMicId = inputId;
        return stream;
      }
      throw e;
    }
  }

  start(opts: StartOptions): Promise<void> {
    return this.enqueue(async () => {
      if (this.running) return;
      try {
        await this.startInner(opts);
      } catch (e) {
        // при ошибке освобождаем микрофон и AudioContext — иначе индикатор записи горит до закрытия вкладки
        await this.stopNow();
        throw e;
      }
    });
  }

  /**
   * Захват физического микрофона. Виртуальный кабель микрофоном быть не может (получится петля):
   * если выбран он — ошибка; если «по умолчанию» указывает на кабель — берём первый реальный микрофон.
   */
  private async openPhysicalMic(opts: StartOptions): Promise<MediaStream> {
    this.missingMicId = "";
    let stream = await this.openMic(opts);
    const label = () => stream.getAudioTracks()[0]?.label ?? "";
    const remember = () => {
      const st = stream.getAudioTracks()[0]?.getSettings?.() ?? {};
      this.micProcessing = { noiseSuppression: st.noiseSuppression, autoGainControl: st.autoGainControl, echoCancellation: st.echoCancellation };
      const lat = (st as { latency?: number }).latency; // секунды; есть в Chromium
      this.micTrackLatencyMs = typeof lat === "number" && Number.isFinite(lat) && lat > 0 && lat < 1 ? lat * 1000 : 0;
    };
    if (!isUnsuitableMicLabel(label())) {
      this.micLabel = cleanLabel(label());
      remember();
      return stream;
    }
    // Открылось не то: кабель (петля) либо «Стерео микшер» (звук динамиков вместо голоса).
    const speaker = isSpeakerCaptureLabel(label()) && !isVirtualLabel(label());
    // выбранный id устарел и openMic() подставил устройство по умолчанию — это тоже «автоматический» выбор
    const openedId = stream.getAudioTracks()[0]?.getSettings?.().deviceId;
    stream.getTracks().forEach((t) => t.stop());
    const usingDefault =
      !opts.inputId || opts.inputId === "default" || opts.inputId === "communications" || (!!openedId && openedId !== opts.inputId);
    const alt = usingDefault ? firstPhysicalInput((await listDevices()).inputs) : undefined;
    if (!alt) throw new VirtualMicError(speaker ? "speaker" : "loop");
    stream = await this.openMic(opts, alt.deviceId);
    if (isUnsuitableMicLabel(label())) {
      stream.getTracks().forEach((t) => t.stop());
      throw new VirtualMicError(isSpeakerCaptureLabel(label()) && !isVirtualLabel(label()) ? "speaker" : "loop");
    }
    this.micLabel = cleanLabel(label());
    remember();
    return stream;
  }

  /** Определяет итоговое устройство виртуального микрофона и проверяет маршрут (после получения прав — с метками). */
  private async resolveVirtualMic(opts: StartOptions): Promise<string> {
    const virtualOnly = opts.virtualOnly !== false;
    const { outputs } = await listDevices().catch(() => ({ outputs: [] as MediaDeviceInfo[] }));
    let id = opts.outputId;
    if (virtualOnly) {
      const known = outputs.find((d) => d.deviceId === id);
      // сохранены обычные динамики, а кабель есть — строгий режим означает именно кабель
      const notCable = !!known?.label && !isVirtualLabel(known.label) && !!findVirtualSink(outputs);
      if (!id || id === "default" || id === "communications" || (outputs.length > 0 && !known) || notCable) {
        id = findVirtualSink(outputs)?.deviceId ?? "";
      }
    } else if (id && outputs.some((d) => d.label) && !outputs.some((d) => d.deviceId === id)) {
      // выбранного выхода нет: голос всё равно уйдёт в системный — так и записываем, а не держим «призрак» устройства
      id = "";
    }
    assertVirtualRoute({ virtualOnly, virtualMicId: id }, outputs);
    // пустой id — системный выход: называем его по имени, иначе кабель по умолчанию выдавался бы за «динамики»
    this.defaultSinkLabel = cleanLabel(outputs.find((d) => d.deviceId === "default")?.label ?? "");
    this.virtualMicLabel = id ? cleanLabel(outputs.find((d) => d.deviceId === id)?.label ?? "") : this.defaultSinkLabel;
    return id;
  }

  private async startInner(opts: StartOptions) {
    const preview = opts.preview === true;
    const virtualOnly = !preview && opts.virtualOnly !== false;
    this.preview = preview;
    this.strictRoute = virtualOnly;
    this.requestedOutputId = opts.outputId;
    const stream = await this.openPhysicalMic(opts);
    this.stream = stream; // сразу запоминаем — stop() освободит микрофон, даже если проверка маршрута упадёт
    this.micDeviceId = stream.getAudioTracks()[0]?.getSettings?.().deviceId ?? "";
    this.defaultMicLabel = defaultMicOf((await listDevices().catch(() => null))?.inputs ?? []);
    this.virtualMicId = preview ? "" : await this.resolveVirtualMic(opts);
    // обработанный микрофон программы (VoiceMeeter Output и т. п.) + выход в ту же программу = петля
    if (wouldLoop(this.micLabel, this.virtualMicLabel)) throw new VirtualMicError("loop");
    this.engineNote = "";
    if (await this.startLive(opts, stream)) return;
    void liveForget(); // голос идёт через веб-движок — прежний прямой запуск из трея поднимать нельзя
    stream.getAudioTracks().forEach((t) =>
      t.addEventListener("ended", () => {
        if (!this.running || this.stream !== stream) return;
        void this.stop().then(() => this.onEnded?.());
        // (stop() ставится в очередь — не пересекается с перезапуском)
      })
    );

    // latencyHint: 0 — «как можно меньше». В Chromium это 128 отсчётов (≈ 2,9 мс) вместо 10 мс у "interactive" там, где звуковое
    // устройство это умеет; где не умеет (обычный WASAPI в Windows — период устройства 10 мс), Chromium сам поднимает значение до
    // минимума железа, так что хуже не становится. Реально полученное значение — в ctx.baseLatency (попадает в индикатор задержки).
    const ctx: SinkContext = new AudioContext({ latencyHint: 0 });
    this.ctx = ctx;
    this.actualSampleRate = ctx.sampleRate;
    this.baseLatencyMs = (ctx.baseLatency || 0) * 1000;
    // После сна Windows / смены устройства вывода контекст может застрять в «suspended» — голос в трее тихо пропал бы
    ctx.addEventListener("statechange", () => {
      if (this.running && this.ctx === ctx && ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    });

    await addWorkletModule(ctx, WORKLET_SOURCE, CLICK_GATE_SOURCE, MONITOR_SOURCE);

    this.source = await this.createMicSource(ctx, stream, opts);
    this.inputGain = ctx.createGain();
    this.inputGain.gain.value = Math.pow(10, this.inputGainDb / 20);
    this.inAnalyser = ctx.createAnalyser();
    this.inAnalyser.fftSize = ANALYSER_FFT;

    this.pitch = new AudioWorkletNode(ctx, WORKLET_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: "explicit",
    });

    // подавитель щелчков клавиатуры и мыши: между усилением микрофона и остальным трактом (его слышит и «чистый» режим).
    // Выключен — сигнал идёт напрямую, без задержки; включён — через STFT-процессор (+≈11 мс).
    this.gateNode = new AudioWorkletNode(ctx, GATE_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: "explicit",
    });
    this.gateClicks = 0;
    this.gateNode.port.onmessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; clicks?: number } | null;
      if (d && d.type === "stats" && typeof d.clicks === "number") this.gateClicks = d.clicks;
    };
    this.gateSend = ctx.createGain();
    this.gateDirect = ctx.createGain();
    this.cleanBus = ctx.createGain();
    // Что сказано при выключенном микрофоне или эффектах, не должно копиться в эхе и реверберации: раньше глушился только
    // выход, и после включения «хвост» доносил эти слова до собеседников. Значения выставляются сразу, без «въезда».
    this.voiceGate = ctx.createGain();
    this.voiceGate.gain.value = this.muted ? 0 : 1;
    this.fxSend = ctx.createGain();
    this.fxSend.gain.value = this.bypass ? 0 : 1;

    // кольцевая модуляция (робот)
    this.ringOsc = ctx.createOscillator();
    this.ringOsc.type = "sine";
    this.ringMul = ctx.createGain();
    this.ringMul.gain.value = 0;
    this.ringOsc.connect(this.ringMul.gain);
    this.ringOsc.start();
    this.ringWet = ctx.createGain();
    this.ringDry = ctx.createGain();
    this.ringSum = ctx.createGain();

    // дисторшн
    this.shaper = ctx.createWaveShaper();
    // Без передискретизации: «4x» добавлял 192 отсчёта (4 мс) задержки. Пока искажение выключено, кривой нет (сигнал идёт как есть).
    this.shaper.oversample = "none";

    // «рация»: полоса 400–2800 Гц (две ступени по краям — крутой срез), пик на средних, сильное сжатие.
    // При radioBand = 0 идёт только прямая ветка, сигнал не меняется.
    this.radioDry = ctx.createGain();
    this.radioWet = ctx.createGain();
    this.radioWet.gain.value = 0;
    this.radioSum = ctx.createGain();
    this.radioHp = ctx.createBiquadFilter();
    this.radioHp.type = "highpass";
    this.radioHp.frequency.value = 420;
    this.radioHp.Q.value = 0.9;
    this.radioHp2 = ctx.createBiquadFilter();
    this.radioHp2.type = "highpass";
    this.radioHp2.frequency.value = 380;
    this.radioHp2.Q.value = 0.7;
    this.radioLp2 = ctx.createBiquadFilter();
    this.radioLp2.type = "lowpass";
    this.radioLp2.frequency.value = 3000;
    this.radioLp2.Q.value = 0.7;
    this.radioLp = ctx.createBiquadFilter();
    this.radioLp.type = "lowpass";
    this.radioLp.frequency.value = 2700;
    this.radioLp.Q.value = 1.1;
    this.radioPeak = ctx.createBiquadFilter();
    this.radioPeak.type = "peaking";
    this.radioPeak.frequency.value = 1500;
    this.radioPeak.Q.value = 1.2;
    this.radioPeak.gain.value = 4;
    // мягкий клиппер вместо компрессора: тихая речь подтягивается, громкая «режется» — как АРУ рации,
    // но без встроенного опережения компрессора (≈6 мс), которое рассинхронизировало бы прямую и обработанную ветки
    this.radioSat = ctx.createWaveShaper();
    this.radioSat.curve = makeRadioClipCurve();
    this.radioMakeup = ctx.createGain();
    this.radioMakeup.gain.value = 0.5;

    // шум эфира подмешивается после эха и реверберации — он не должен «эхать»
    // сам источник (и его буфер) создаётся лениво — см. syncNoise()
    this.noiseSrc = null;
    this.noiseBand = ctx.createBiquadFilter();
    this.noiseBand.type = "bandpass";
    this.noiseBand.frequency.value = 1700;
    this.noiseBand.Q.value = 0.35;
    this.noiseGain = ctx.createGain();
    this.noiseGain.gain.value = 0;

    // эхо
    this.echoDelay = ctx.createDelay(1); // эхо ≤ 1 с (см. PARAM_RANGES.echoTime) — линия на 2 с держала лишнюю память
    this.echoIn = ctx.createGain();
    this.echoIn.gain.value = 0;
    this.echoFb = ctx.createGain();
    this.echoWet = ctx.createGain();
    this.echoDry = ctx.createGain();
    this.echoSum = ctx.createGain();

    // реверб
    this.reverb = ctx.createConvolver();
    this.revWet = ctx.createGain();
    this.revDry = ctx.createGain();
    this.revSum = ctx.createGain();

    this.wetGain = ctx.createGain();
    this.dryGain = ctx.createGain();
    this.master = ctx.createGain();
    // Защита от перегрузки без задержки: DynamicsCompressor добавлял ≈ 6 мс на опережение, мягкий клиппер — 0 мс.
    // Выше −2 дБ (≈ 0.8) сигнал плавно прижимается к 1.0; ниже — проходит без изменений.
    this.limiterPre = ctx.createGain();
    this.limiterPre.gain.value = 1 / LIMITER_RANGE;
    this.limiter = ctx.createWaveShaper();
    this.limiter.curve = makeLimiterCurve(0.8, 4097, LIMITER_RANGE);
    this.limiter.oversample = "none";
    this.outAnalyser = ctx.createAnalyser();
    this.outAnalyser.fftSize = ANALYSER_FFT;
    this.outAnalyser.smoothingTimeConstant = 0.8;

    // Граф
    this.source.connect(this.inputGain);
    this.inputGain.connect(this.inAnalyser);
    this.inputGain.connect(this.gateSend);
    this.gateSend.connect(this.gateNode);
    this.gateNode.connect(this.cleanBus);
    this.inputGain.connect(this.gateDirect);
    this.gateDirect.connect(this.cleanBus);
    this.cleanBus.connect(this.voiceGate);
    this.voiceGate.connect(this.fxSend);
    this.fxSend.connect(this.pitch);
    // ring
    this.pitch.connect(this.ringMul);
    this.pitch.connect(this.ringDry);
    this.ringMul.connect(this.ringWet);
    this.ringDry.connect(this.ringSum);
    this.ringWet.connect(this.ringSum);
    // distortion
    this.ringSum.connect(this.shaper);
    // radio
    this.shaper.connect(this.radioDry);
    this.shaper.connect(this.radioHp);
    this.radioHp.connect(this.radioHp2);
    this.radioHp2.connect(this.radioSat);
    this.radioSat.connect(this.radioLp);
    this.radioLp.connect(this.radioLp2);
    this.radioLp2.connect(this.radioPeak);
    this.radioPeak.connect(this.radioMakeup);
    this.radioMakeup.connect(this.radioWet);
    this.radioDry.connect(this.radioSum);
    this.radioWet.connect(this.radioSum);
    // echo
    this.radioSum.connect(this.echoDry);
    this.radioSum.connect(this.echoIn);
    this.echoIn.connect(this.echoDelay);
    this.echoDelay.connect(this.echoFb);
    this.echoFb.connect(this.echoDelay);
    this.echoDelay.connect(this.echoWet);
    this.echoDry.connect(this.echoSum);
    this.echoWet.connect(this.echoSum);
    // reverb
    this.echoSum.connect(this.revDry);
    this.echoSum.connect(this.reverb);
    this.reverb.connect(this.revWet);
    this.revDry.connect(this.revSum);
    this.revWet.connect(this.revSum);
    // static noise
    this.noiseBand.connect(this.noiseGain);
    this.noiseGain.connect(this.revSum);
    // Эквалайзера здесь нет намеренно: тембр и шумы обрабатывают внешние программы
    this.revSum.connect(this.wetGain);
    this.wetGain.connect(this.master);
    // чистый сигнал (bypass)
    this.voiceGate.connect(this.dryGain);
    this.dryGain.connect(this.master);
    this.master.connect(this.limiterPre);
    this.limiterPre.connect(this.limiter);
    this.limiter.connect(this.outAnalyser);

    // Основной выход = виртуальный микрофон. В строгом режиме отказ setSinkId — ошибка запуска:
    // молча играть в динамики по умолчанию нельзя (голос не дошёл бы до приложений, а в колонках был бы слышен).
    const sinkFail = (e: unknown) =>
      new Error(`Не удалось направить звук в виртуальный микрофон «${this.virtualMicLabel || this.virtualMicId}»: ${(e as Error)?.message ?? e}`);
    if (preview) {
      // тестовый режим: граф должен дойти до destination, чтобы часы контекста шли, но громкость нулевая —
      // голос не уходит ни в динамики по умолчанию, ни в виртуальный кабель
      const silent = ctx.createGain();
      silent.gain.value = 0;
      this.outAnalyser.connect(silent);
      silent.connect(ctx.destination);
    } else if (typeof ctx.setSinkId === "function") {
      if (this.virtualMicId) {
        try {
          await ctx.setSinkId(this.virtualMicId);
        } catch (e) {
          if (virtualOnly) throw sinkFail(e);
          this.forgetSink(); // звук остался на системном выходе — не называем его выбранным устройством
        }
      }
      this.outAnalyser.connect(ctx.destination);
    } else {
      this.fallbackDest = ctx.createMediaStreamDestination();
      this.outAnalyser.connect(this.fallbackDest);
      const el: SinkAudio = new Audio();
      el.srcObject = this.fallbackDest.stream;
      if (this.virtualMicId) {
        if (!el.setSinkId) {
          if (virtualOnly) throw sinkFail(new Error("браузер не умеет выбирать устройство вывода"));
          this.forgetSink();
        } else {
          try {
            await el.setSinkId(this.virtualMicId);
          } catch (e) {
            if (virtualOnly) throw sinkFail(e);
            this.forgetSink();
          }
        }
      }
      await el.play().catch(() => undefined);
      this.fallbackEl = el;
    }

    // Мониторинг (прослушивание себя) на отдельном устройстве
    // Свой AudioContext наушников открывается позже, при первом включении прослушивания (см. openMonitor): через <audio> звук шёл с
    // лишними десятками мс (AudioShifter в Chromium). Здесь — только передатчик в основном контексте.
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = 0;
    this.monitorTx = new AudioWorkletNode(ctx, MONITOR_TX_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
      channelCountMode: "explicit",
    });
    // у узла должен быть путь к выходу, иначе браузер его не вызывает; громкость нулевая — в основной выход (кабель) ничего не попадает
    const txMute = ctx.createGain();
    txMute.gain.value = 0;
    this.monitorTx.connect(txMute);
    txMute.connect(ctx.destination);
    this.outAnalyser.connect(this.monitorGain);
    this.monitorGain.connect(this.monitorTx);
    this.monitorBlocked = false;
    this.monitorError = "";
    this.monitorDeviceId = opts.monitorId;
    await this.routeMonitor(opts.monitorId);

    // Захват результата внешней обработки: отдельный вход на CABLE Output (читается в обычном, не raw-режиме)
    this.postError = "";
    if (opts.postCaptureId) await this.openPostCapture(ctx, opts);

    this.running = true;
    this.applyClickGate(true);
    this.applyParams();
    this.applyBypass();
    this.applyMonitor();
    if (ctx.state === "suspended") await resumeOrFail(ctx);
  }

  /**
   * Источник голоса для графа. Предпочтительно — микрофон, прочитанный Windows-оболочкой в обычном режиме:
   * тогда на нём работает Equalizer APO (и прочие системные обработчики). Если это невозможно — getUserMedia
   * (там WebView2 открывает микрофон в raw-режиме, и системная обработка обходится), причина — в `captureNote`.
   */
  private async createMicSource(ctx: SinkContext, stream: MediaStream, opts: StartOptions): Promise<AudioNode> {
    this.captureMode = "browser";
    this.captureNote = "";
    this.nativeDevice = "";
    this.feedStats = null;
    const viaBrowser = () => ctx.createMediaStreamSource(stream);
    if (opts.nativeCapture === false) {
      this.captureNote = "Захват через Windows выключен: микрофон читает браузерная часть (raw-режим) — Equalizer APO на нём не применяется.";
      return viaBrowser();
    }
    if (!(await nativeMicAvailable())) return viaBrowser(); // обычный браузер — выбора нет
    if (opts.noiseSuppression) {
      this.captureNote = "Включено шумоподавление браузера — оно работает только при чтении микрофона браузером (raw-режим), поэтому Equalizer APO на микрофоне не применяется. Выключите шумоподавление браузера.";
      return viaBrowser();
    }

    // Сначала минимальный период; если драйвер открылся, но звук не пошёл, — обычный способ, и только потом браузер
    let failure: unknown;
    for (const lowLatency of [true, false]) {
      try {
        const native = await this.openNativeFeed(ctx, stream, lowLatency);
        if (!native) return viaBrowser(); // голос остановили, пока открывался микрофон
        return native;
      } catch (e) {
        failure = e;
      }
    }
    this.captureNote = `Не удалось прочитать микрофон средствами Windows (${(failure as Error)?.message ?? failure}). Микрофон читает браузерная часть (raw-режим) — Equalizer APO на нём не применяется.`;
    return viaBrowser();
  }

  /** Один захват через Windows. `null` — контекст за это время закрыли; ошибка — звук не пошёл. */
  private async openNativeFeed(ctx: SinkContext, stream: MediaStream, lowLatency: boolean): Promise<AudioNode | null> {
    let node: AudioWorkletNode | null = null;
    const pending: Float32Array[] = [];
    let pendingLen = 0;
    let chunks = 0;
    let session: number | null = null;
    let onFirst: () => void = () => undefined;
    const first = new Promise<void>((res) => (onFirst = res));
    try {
      const label = stream.getAudioTracks()[0]?.label ?? "";
      const info = await startNativeMic(
        nativeDeviceName((await listDevices()).inputs, this.micDeviceId) || label,
        (chunk) => {
          chunks++;
          onFirst();
          if (node) node.port.postMessage(chunk, [chunk.buffer]);
          else if (pendingLen < 96000) {
            pending.push(chunk);
            pendingLen += chunk.length;
          }
        },
        { lowLatency, onLost: () => this.captureLost(ctx, session) },
      );
      session = info.session;
      if (ctx.state === "closed" || this.ctx !== ctx) {
        await stopNativeMic(info.session);
        return null;
      }
      const blockMs = info.periodFrames > 0 ? (info.periodFrames / info.sampleRate) * 1000 : 0;
      node = new AudioWorkletNode(ctx, NATIVE_FEED_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: { sourceRate: info.sampleRate, ...nativeFeedTuning(blockMs) },
      });
      // отчёты приёмника: реальная глубина очереди для индикатора задержки (сглаживаем, чтобы цифра не дёргалась)
      node.port.onmessage = (e: MessageEvent) => {
        const d = e.data as { type?: string; depthMs?: number; targetMs?: number; underruns?: number } | null;
        if (!d || d.type !== "stats" || !Number.isFinite(d.depthMs) || !(d.depthMs! > 0)) return;
        const prev = this.feedStats;
        this.feedStats = {
          depthMs: prev ? prev.depthMs * 0.7 + d.depthMs! * 0.3 : d.depthMs!,
          targetMs: d.targetMs ?? 0,
          underruns: d.underruns ?? 0,
        };
      };
      for (const c of pending.splice(0)) node.port.postMessage(c, [c.buffer]);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([first, new Promise<void>((res) => (timeout = setTimeout(res, 2500)))]);
      clearTimeout(timeout);
      if (!chunks) {
        throw new Error("Windows не отдаёт звук с микрофона. Проверьте «Параметры → Конфиденциальность → Микрофон → Разрешить классическим приложениям доступ к микрофону».");
      }
      this.nativeSession = info.session;
      this.captureBlockMs = blockMs;
      this.captureMode = "native";
      this.nativeDevice = info.device;
      if (info.device) this.micLabel = cleanLabel(info.device);
      // браузерные фильтры к такому звуку не применяются — их просто нет
      this.micProcessing = { noiseSuppression: false, autoGainControl: false, echoCancellation: false };
      // Браузерный поток нужен был только для выбора устройства: дальше микрофон не читается дважды
      stream.getTracks().forEach((t) => t.stop());
      this.watchCapture(ctx, info.session, () => chunks);
      return node;
    } catch (e) {
      node?.disconnect();
      node?.port.close();
      node = null; // поздние блоки от закрываемого захвата больше не уходят в отключённый узел
      if (session !== null) await stopNativeMic(session);
      throw e;
    }
  }

  /** Захват Windows умер: честно останавливаем голос (раньше интерфейс продолжал показывать «В эфире» в тишине). */
  private captureLost(ctx: SinkContext, session: number | null) {
    if (!this.running || this.ctx !== ctx || session === null || session !== this.nativeSession) return;
    void this.stop().then(() => this.onEnded?.());
  }

  /** Сторож: три секунды подряд без единого блока — захват умер, даже если Windows об этом не сообщила. */
  private watchCapture(ctx: SinkContext, session: number, count: () => number) {
    if (this.captureWatchdog) clearInterval(this.captureWatchdog);
    let seen = count();
    let quiet = 0;
    // считаются такты, а не время: после сна компьютера один «длинный» такт не выглядит обрывом
    this.captureWatchdog = setInterval(() => {
      const now = count();
      quiet = now === seen ? quiet + 1 : 0;
      seen = now;
      if (quiet >= 3) this.captureLost(ctx, session);
    }, 1000);
  }

  /**
   * Приложение отдаёт звук в CABLE Input; сторонняя программа (Equalizer APO, VoiceMeeter…) обрабатывает его на CABLE Output.
   * Чтобы приложение «видело» эту обработку, CABLE Output открывается как второй вход.
   * Сбой не критичен для основного сигнала — просто запоминаем причину.
   */
  private async openPostCapture(ctx: SinkContext, opts: StartOptions) {
    const id = opts.postCaptureId!;
    if (id === opts.inputId || this.micDeviceId === id) {
      this.postError = `Устройство «после обработки» совпадает с микрофоном — выберите ${cableMicName(this.virtualMicLabel)}.`;
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: id },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (ctx.state === "closed" || this.ctx !== ctx) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      // алиас «Default - …» мог указывать на сам микрофон — сверяем реально открытое устройство
      const openedId = stream.getAudioTracks()[0]?.getSettings?.().deviceId;
      const micId = this.micDeviceId;
      if (openedId && micId && openedId === micId) {
        stream.getTracks().forEach((t) => t.stop());
        this.postError = `Устройство «после обработки» совпадает с микрофоном — выберите ${cableMicName(this.virtualMicLabel)}.`;
        return;
      }
      this.postStream = stream;
      this.postSource = ctx.createMediaStreamSource(stream);
      this.postAnalyser = ctx.createAnalyser();
      this.postAnalyser.fftSize = ANALYSER_FFT;
      this.postAnalyser.smoothingTimeConstant = 0.8;
      this.postMonGain = ctx.createGain();
      this.postMonGain.gain.value = 0;
      this.postSource.connect(this.postAnalyser);
      this.postSource.connect(this.postMonGain);
      if (this.monitorTx) this.postMonGain.connect(this.monitorTx);
      this.postActive = true;
      stream.getAudioTracks().forEach((t) =>
        t.addEventListener("ended", () => {
          if (this.postStream !== stream) return;
          this.postActive = false;
          // без причины карточка писала лишь «не активно», а само чтение не возобновится, когда устройство вернётся
          this.postError = "Устройство «после обработки» отключено. Подключите его и заново включите «Читать сигнал после кабеля».";
          void this.applyMonitor();
        })
      );
    } catch (e) {
      const name = (e as { name?: string })?.name;
      this.postError =
        name === "NotFoundError" || name === "OverconstrainedError"
          ? "Устройство «после обработки» не найдено."
          : name === "NotAllowedError"
          ? "Нет доступа к устройству «после обработки»."
          : `Не удалось открыть устройство «после обработки»: ${(e as Error)?.message ?? e}`;
    }
  }

  // --- Прямой тракт (Rust) ----------------------------------------------------------------------------------------

  /** `true` — голос запущен по прямому тракту; `false` — нужен веб-движок. */
  private async startLive(opts: StartOptions, stream: MediaStream): Promise<boolean> {
    if (opts.directEngine === false || opts.nativeCapture === false || opts.noiseSuppression) return false;
    if (!(await nativeMicAvailable())) return false;
    // старая оболочка без прямого тракта
    if (!(await liveState())) return false;
    const { inputs, outputs } = await listDevices();
        const output = this.virtualMicId ? nativeDeviceName(outputs, this.virtualMicId) : "";
    if (this.virtualMicId && !output) return false;
    const trackLabel = stream.getAudioTracks()[0]?.label ?? "";
    const isDefault = !opts.inputId || opts.inputId === "default";
    // «по умолчанию», который указывает на кабель, заменён физическим микрофоном — берём его по названию
    const input = isDefault && /^default\b|^по умолчанию/i.test(trackLabel) ? "" : nativeDeviceName(inputs, this.micDeviceId) || cleanLabel(trackLabel);
    let post = "";
    this.postError = "";
    if (opts.postCaptureId) {
      if (opts.postCaptureId === opts.inputId || opts.postCaptureId === this.micDeviceId) {
        this.postError = `Устройство «после обработки» совпадает с микрофоном — выберите ${cableMicName(this.virtualMicLabel)}.`;
      } else {
        post = nativeDeviceName(inputs, opts.postCaptureId);
        if (!post) this.postError = "Устройство «после обработки» не найдено.";
      }
    }
    this.liveMonitorDevice = opts.monitorId;
    this.monitorBlocked = false;
    this.monitorError = "";
    this.checkLiveMonitor(outputs);
    // браузерный поток больше не нужен: микрофон читает сама оболочка
    stream.getTracks().forEach((t) => t.stop());
    try {
      const controls = this.liveControls(outputs);
      const stats = await liveStart(
        { input, output, post, strict: opts.virtualOnly !== false && opts.preview !== true, preview: opts.preview === true, speakers: opts.preview !== true && opts.virtualOnly === false && !isVirtualLabel(this.virtualMicLabel), meta: this.liveMeta() },
        controls,
      );
      this.live = true;
      this.running = true;
      this.captureMode = "native";
      this.micProcessing = {};
      this.nativeDevice = stats.inputDevice;
      this.actualSampleRate = stats.sampleRate || 48000;
      this.liveStats = { ...stats, input: 0, output: 0, post: 0, spectrum: null, config: { input, output, post, strict: false, preview: false, speakers: false, meta: "" } };
      this.postActive = stats.postActive;
      this.pollLive();
      return true;
    } catch (e) {
      // дорожки уже остановлены — веб-движок откроет микрофон заново
      this.stream = null;
      await this.startInner({ ...opts, directEngine: false });
        this.engineNote = `Прямой тракт не запустился (${(e as Error)?.message ?? e}) — голос идёт через веб-движок с большей задержкой.`;
      return true;
    }
  }

  private forgetSink() {
    this.virtualMicId = "";
    this.virtualMicLabel = this.defaultSinkLabel;
  }

  /** Веб-движок следует за системным выходом по умолчанию — обновляем его название. `true` — название изменилось. */
  refreshDefaultSink(outputs: MediaDeviceInfo[]): boolean {
    if (!this.running || this.live || this.preview || this.virtualMicId || !outputs.some((d) => d.label)) return false;
    const label = cleanLabel(outputs.find((d) => d.deviceId === "default")?.label ?? "");
    if (label === this.virtualMicLabel) return false;
    this.defaultSinkLabel = label;
    this.virtualMicLabel = label;
    return true;
  }

  /**
   * Прямой тракт без строгого режима держит то устройство, которое открыл при запуске. `true` — пора перезапуститься:
   * вернулось выбранное устройство (а голос идёт в системный выход) или сменился сам системный выход по умолчанию.
   * Веб-движок делает это на лету (см. setOutputDevice и refreshDefaultSink).
   */
  liveOutputOutdated(outputs: MediaDeviceInfo[]): boolean {
    if (!this.running || !this.live || this.preview || this.strictRoute || !outputs.some((d) => d.label)) return false;
    if (this.virtualMicId && this.virtualMicId !== "default") return false;
    const wanted = this.requestedOutputId;
    if (wanted && wanted !== "default" && outputs.some((d) => d.deviceId === wanted)) return true;
    const label = cleanLabel(outputs.find((d) => d.deviceId === "default")?.label ?? "");
    return !!label && label !== this.virtualMicLabel;
  }

  private checkLiveMonitor(outputs: MediaDeviceInfo[]) {
    const ref = sinkRef(this.virtualMicId, this.virtualMicLabel);
    if (ref && monitorHitsVirtualMic(this.liveMonitorDevice, ref, outputs)) {
      this.monitorBlocked = true;
      this.monitorError = "Прослушивание совпадает с виртуальным микрофоном — это петля, мониторинг отключён. Выберите наушники.";
    } else if (monitorLeaksToCable(this.liveMonitorDevice, this.virtualMicLabel, outputs)) {
      this.monitorBlocked = true;
      this.monitorError = MONITOR_LEAK_MESSAGE;
    }
  }

  private liveMonitorLabel = "";
  private liveControls(outputs?: MediaDeviceInfo[]): LiveControls {
    if (outputs) {
      const id = this.liveMonitorDevice;
      // выбранного устройства нет — передаём заведомо несуществующее имя: в динамики по умолчанию уходить нельзя
      // (не id: он попал бы в сообщение об ошибке длинной строкой из букв и цифр)
      this.liveMonitorLabel = id && id !== "default" ? nativeDeviceName(outputs, id) || "выбранное ранее (не подключено)" : "";
    }
    return {
      params: this.params,
      inputGainDb: this.inputGainDb,
      bypass: this.bypass,
      muted: this.muted,
      monitor: this.monitorOn && !this.monitorBlocked,
      monitorDevice: this.liveMonitorLabel,
      monitorPost: this.monitorPost,
      gate: this.clickGate,
    };
  }

  private liveMeta(): string {
    return JSON.stringify({
      virtualMicId: this.virtualMicId,
      virtualMicLabel: this.virtualMicLabel,
      requestedOutputId: this.requestedOutputId,
      missingMicId: this.missingMicId,
      micLabel: this.micLabel,
      defaultMic: this.defaultMicLabel,
      strict: this.strictRoute,
      preview: this.preview,
      monitor: this.monitorOn,
      monitorDevice: this.liveMonitorDevice,
      bypass: this.bypass,
      muted: this.muted,
    });
  }

  /** Несколько изменений за один проход интерфейса уходят в оболочку одним сообщением. */
  private pushLive() {
    if (!this.live || this.livePushQueued) return;
    this.livePushQueued = true;
    queueMicrotask(() => {
      this.livePushQueued = false;
      if (!this.live) return;
      void liveUpdate(this.liveControls());
      void liveSetMeta(this.liveMeta());
    });
  }

  private pollLive() {
    if (this.livePoll) clearTimeout(this.livePoll);
    const hidden = typeof document !== "undefined" && document.hidden;
    this.livePoll = setTimeout(
      async () => {
        if (!this.live) return;
        const s = await liveState(performance.now() - this.spectrumAt < 500);
        if (!this.live) return;
        if (s) {
          if (!s.running) {
            // голос остановили из трея или устройства не удалось открыть заново
            const failed = !!s.error;
            await this.stop();
            if (failed) this.onEnded?.();
            else this.onStopped?.();
            return;
          }
          const wasRecovering = this.recovering;
          this.recovering = s.recovering;
          const note = s.recovering ? `Устройство звука пропало (${s.error}) — восстанавливаю…` : "";
          const before = `${this.monitorError}|${this.postError}|${this.captureNote}|${this.postActive}`;
          this.captureNote = note;
          this.liveStats = s;
          this.gateClicks = s.gateClicks;
          this.postActive = s.postActive;
          if (s.postError) this.postError = s.postError;
          else if (s.postActive) this.postError = ""; // чтение после кабеля снова идёт — прежняя причина устарела
          if (!this.monitorBlocked) this.monitorError = s.monitorError;
          if (wasRecovering !== this.recovering || before !== `${this.monitorError}|${this.postError}|${this.captureNote}|${this.postActive}`) this.onStatus?.();
        }
        this.pollLive();
      },
      hidden ? 1000 : 60,
    );
  }

  /**
   * Интерфейс открыт заново (окно выгружалось из памяти), а голос в оболочке всё это время шёл — подхватываем его.
   * Возвращает сохранённые переключатели или null, если прямой тракт не запущен.
   */
  attach(): Promise<{ preview: boolean; monitor: boolean; bypass: boolean; muted: boolean } | null> {
    return this.enqueue(async () => {
      if (this.running) return null;
      const s = await liveState();
      if (!s?.running) return null;
      let m: Record<string, unknown> = {};
      try {
        m = JSON.parse(s.config.meta) as Record<string, unknown>;
      } catch {
        /* мета повреждена — берём значения по умолчанию */
      }
      this.virtualMicId = String(m.virtualMicId ?? "");
      this.virtualMicLabel = String(m.virtualMicLabel ?? "");
      this.requestedOutputId = String(m.requestedOutputId ?? this.virtualMicId);
      this.micLabel = String(m.micLabel ?? "");
      this.defaultMicLabel = String(m.defaultMic ?? "");
      this.missingMicId = String(m.missingMicId ?? "");
      // пока окно было выгружено, «по умолчанию» переехало и оболочка перешла сама — прежние названия уже неправда
      if (s.inputFollowed && s.inputDevice) this.micLabel = this.defaultMicLabel = cleanLabel(s.inputDevice);
      if (s.outputFollowed && s.outputDevice) this.virtualMicLabel = cleanLabel(s.outputDevice);
      this.strictRoute = m.strict === true;
      this.preview = m.preview === true;
      this.monitorOn = m.monitor === true;
      this.bypass = m.bypass === true;
      this.muted = m.muted === true;
      this.liveMonitorDevice = String(m.monitorDevice ?? "");
      const { outputs } = await listDevices();
      this.monitorBlocked = false;
      this.monitorError = "";
      this.checkLiveMonitor(outputs);
      this.liveControls(outputs);
      this.live = true;
      this.running = true;
      this.captureMode = "native";
      this.nativeDevice = s.inputDevice;
      this.actualSampleRate = s.sampleRate || 48000;
      this.liveStats = s;
      this.recovering = s.recovering;
      this.postActive = s.postActive;
      this.pollLive();
      return { preview: this.preview, monitor: this.monitorOn, bypass: this.bypass, muted: this.muted };
    });
  }

  stop(): Promise<void> {
    return this.enqueue(() => this.stopNow());
  }

  /** Освобождение ресурсов без очереди (вызывается уже изнутри очереди). */
  private async stopNow() {
    if (this.live) {
      // сразу: пока оболочка останавливает звук, индикаторы не должны читать несуществующий веб-граф
      this.running = false;
      this.live = false;
      this.liveStats = null;
      if (this.livePoll) clearTimeout(this.livePoll);
      this.livePoll = null;
      await liveStop();
      // тест из трея заново не поднимается; запуск на запасном микрофоне тоже не запоминаем — свой мог уже вернуться
      if (this.preview || this.missingMicId) await liveForget();
    }
    this.running = false;
    this.preview = false;
    this.recovering = false;
    if (this.reverbTimer) {
      clearTimeout(this.reverbTimer);
      this.reverbTimer = null;
    }
    if (this.reverbIdleTimer) {
      clearTimeout(this.reverbIdleTimer);
      this.reverbIdleTimer = null;
    }
    if (this.gateSleepTimer) {
      clearTimeout(this.gateSleepTimer);
      this.gateSleepTimer = null;
    }
    if (this.noiseIdleTimer) {
      clearTimeout(this.noiseIdleTimer);
      this.noiseIdleTimer = null;
    }
    this.noiseSrc = null;
    this.gateAsleep = false;
    this.postActive = false;
    this.gateNode?.port.close();
    this.gateNode = null;
    this.gateClicks = 0;
    this.virtualMicId = "";
    this.virtualMicLabel = "";
    this.micLabel = "";
    this.defaultMicLabel = "";
    this.missingMicId = "";
    this.micProcessing = {};
    this.captureMode = "browser";
    this.captureNote = "";
    this.nativeDevice = "";
    this.feedStats = null;
    this.micTrackLatencyMs = 0;
    this.monitorBlocked = false;
    this.monitorError = "";
    const postStream = this.postStream;
    this.postStream = null;
    this.postSource = null;
    this.postAnalyser = null;
    this.postMonGain = null;
    postStream?.getTracks().forEach((t) => t.stop());
    const stream = this.stream;
    const ctx = this.ctx;
    const fallbackEl = this.fallbackEl;
    this.stream = null;
    this.ctx = null;
    this.fallbackEl = null;
    const monitorClosed = this.closeMonitor();
    this.fallbackDest = null;
    stream?.getTracks().forEach((t) => t.stop());
    const session = this.nativeSession;
    this.nativeSession = null;
    this.captureBlockMs = 0;
    this.micDeviceId = "";
    if (this.captureWatchdog) {
      clearInterval(this.captureWatchdog);
      this.captureWatchdog = null;
    }
    // останавливаем только свой захват: чужой (запись образцов щелчков) не трогаем
    if (session !== null) await stopNativeMic(session);
    if (fallbackEl) {
      fallbackEl.pause();
      fallbackEl.srcObject = null;
    }
    await monitorClosed;
    if (ctx && ctx.state !== "closed") await ctx.close().catch(() => undefined);
    this.releaseGraph();
    this.lastReverbSize = -1;
    this.lastDistortion = -1;
  }

  /**
   * Отпускает ссылки на узлы остановленного графа. Движок живёт всё время работы программы, а поля с узлами раньше
   * оставались заполненными и после остановки: закрытый AudioContext, импульс реверберации (до 4 с стерео), буфер шума
   * эфира и воркеты висели в памяти до следующего запуска — а при смене микрофона/кабеля граф пересоздаётся.
   */
  private releaseGraph() {
    try {
      this.source?.disconnect();
    } catch {
      /* уже отключён */
    }
    for (const w of [this.pitch, this.gateNode]) {
      try {
        w?.port.close();
      } catch {
        /* ignore */
      }
    }
    this.source = null;
    this.gateNode = null;
    const g = this as unknown as Record<string, unknown>;
    g.inputGain = undefined;
    g.gateSend = undefined;
    g.gateDirect = undefined;
    g.cleanBus = undefined;
    g.voiceGate = undefined;
    g.fxSend = undefined;
    g.inAnalyser = undefined;
    g.pitch = undefined;
    g.ringOsc = undefined;
    g.ringMul = undefined;
    g.ringWet = undefined;
    g.ringDry = undefined;
    g.ringSum = undefined;
    g.shaper = undefined;
    g.radioDry = undefined;
    g.radioHp = undefined;
    g.radioHp2 = undefined;
    g.radioLp = undefined;
    g.radioLp2 = undefined;
    g.radioPeak = undefined;
    g.radioSat = undefined;
    g.radioMakeup = undefined;
    g.radioWet = undefined;
    g.radioSum = undefined;
    g.noiseSrc = undefined;
    g.noiseBand = undefined;
    g.noiseGain = undefined;
    g.echoIn = undefined;
    g.echoDelay = undefined;
    g.echoFb = undefined;
    g.echoWet = undefined;
    g.echoDry = undefined;
    g.echoSum = undefined;
    g.reverb = undefined;
    g.revWet = undefined;
    g.revDry = undefined;
    g.revSum = undefined;
    g.wetGain = undefined;
    g.dryGain = undefined;
    g.master = undefined;
    g.limiter = undefined;
    g.limiterPre = undefined;
    g.outAnalyser = undefined;
    g.monitorGain = undefined;
    this.monitorTx = null;
    this.tdBuf = new Float32Array(ANALYSER_FFT);
  }

  setParams(p: VoiceParams) {
    this.params = sanitizeParams(p);
    this.pushLive();
    if (this.running) this.applyParams();
  }

  /**
   * Задержка голоса «микрофон → кабель» с разбивкой по частям. Берутся измеренные значения: глубина очереди приёмника
   * (отчёт воркета), задержка захвата браузера, `outputLatency` контекста. Не измеряется только блок чтения WASAPI (≈ 5 мс в среднем).
   * Не входит: путь прослушивания себя (отдельный AudioContext наушников: запас приёмника ≈ 8 мс + буфер устройства) и обработка внешними программами (Equalizer APO, VoiceMeeter).
   */
  getLatency(): LatencyInfo | null {
    const l0 = this.liveStats;
    if (this.live && l0) {
      const parts = { capture: l0.captureMs, queue: 0, pitch: l0.pitchMs, gate: l0.gateMs, base: 0, output: l0.renderMs };
      const total = Math.round(Object.values(parts).reduce((a, b) => a + b, 0));
      return { total, parts, outputKnown: l0.renderMs > 0, underruns: l0.underruns };
    }
    const ctx = this.ctx;
    if (!this.running || !ctx) return null;
    const effects = !this.bypass; // в «Оригинале» звук идёт мимо питч-шифтера и шейпера
    const pitch = this.params.pitch;
    const out = typeof ctx.outputLatency === "number" && Number.isFinite(ctx.outputLatency) ? ctx.outputLatency * 1000 : 0;
    const l = computeLatency({
      baseMs: this.baseLatencyMs,
      outputMs: out,
      captureMode: this.captureMode,
      queueMs: this.feedStats ? this.feedStats.depthMs : null,
      trackMs: this.micTrackLatencyMs,
      pitchMs: effects && pitchShifterActive(pitch) ? pitchLatencyMs(pitch) : 0,
      gateMs: this.clickGate.enabled ? (GATE_LATENCY_SAMPLES / ctx.sampleRate) * 1000 : 0,
      blockMs: this.captureBlockMs,
      queueFallbackMs: nativeFeedTuning(this.captureBlockMs).prebufferMs,
    });
    return { ...l, underruns: this.feedStats?.underruns ?? 0 };
  }

  /**
   * Шум эфира «по требованию»: пока уровень нулевой, источника нет вовсе (раньше 3-секундный буфер создавался на каждом
   * запуске и крутился по кругу, даже когда рация не используется). При выключении источник снимается после того, как
   * усилитель шума плавно затих (≈ 200 мс).
   */
  private syncNoise(ctx: SinkContext, on: boolean) {
    if (on) {
      if (this.noiseIdleTimer) {
        clearTimeout(this.noiseIdleTimer);
        this.noiseIdleTimer = null;
      }
      if (!this.noiseSrc) {
        const src = ctx.createBufferSource();
        src.buffer = makeStaticNoise(ctx);
        src.loop = true;
        src.connect(this.noiseBand);
        src.start();
        this.noiseSrc = src;
      }
    } else if (this.noiseSrc && !this.noiseIdleTimer) {
      this.noiseIdleTimer = setTimeout(() => {
        this.noiseIdleTimer = null;
        const src = this.noiseSrc;
        if (!src || this.ctx !== ctx || !this.running || this.params.radioNoise > NOISE_OFF_EPS) return;
        this.noiseSrc = null;
        try {
          src.stop();
          src.disconnect();
        } catch {
          /* граф уже разобран */
        }
      }, 250);
    }
  }

  private applyParams() {
    const ctx = this.ctx;
    if (!ctx) return;
    const p = this.params;
    const t = ctx.currentTime;
    const sm = (param: AudioParam, v: number) => param.setTargetAtTime(v, t, 0.02);

    sm(this.pitch.parameters.get("ratio")!, Math.pow(2, p.pitch / 12));
    // для сильного занижения тона нужно длиннее окно
    this.pitch.parameters.get("window")!.value = pitchWindowSec(p.pitch);

    sm(this.ringOsc.frequency, p.robotFreq);
    sm(this.ringWet.gain, p.robot);
    sm(this.ringDry.gain, 1 - p.robot);
    sm(this.ringSum.gain, ringMakeup(p.robot));

    if (Math.abs(p.distortion - this.lastDistortion) > 0.001) {
      this.lastDistortion = p.distortion;
      this.shaper.curve = p.distortion < 0.001 ? null : makeDistortionCurve(p.distortion);
    }
    sm(this.radioWet.gain, p.radioBand);
    sm(this.radioDry.gain, 1 - p.radioBand);
    sm(this.noiseGain.gain, p.radioNoise * 0.15);
    this.syncNoise(ctx, p.radioNoise > NOISE_OFF_EPS);

    sm(this.echoDelay.delayTime, p.echoTime);
    // Пока эхо выключено, линия задержки пуста: раньше голос копился в ней и при выключенном эхе, и включение эхового
    // пресета проигрывало в эфир только что сказанные слова (прямой тракт на Rust линию освобождает).
    const echoOn = p.echoMix > ECHO_OFF_EPS;
    sm(this.echoIn.gain, echoOn ? 1 : 0);
    sm(this.echoFb.gain, echoOn ? Math.min(0.9, p.echoFeedback) : 0);
    sm(this.echoWet.gain, p.echoMix);
    sm(this.echoDry.gain, 1);

    // Реверб «ленивый»: пока он выключен (reverbMix ≈ 0), импульс не создаётся, а свёртка без буфера почти ничего не стоит.
    // Раньше многосекундный стерео-импульс и свёртка жили в памяти и считались постоянно, даже на пресете «Оригинал».
    if (p.reverbMix > REVERB_OFF_EPS) {
      if (this.reverbIdleTimer) {
        clearTimeout(this.reverbIdleTimer);
        this.reverbIdleTimer = null;
      }
      if (Math.abs(p.reverbSize - this.lastReverbSize) > 0.01) {
        if (this.lastReverbSize < 0) {
          // реверб только что включили — буфер нужен сразу
          this.lastReverbSize = p.reverbSize;
          this.reverb.buffer = makeImpulse(ctx, p.reverbSize);
        } else {
          // при движении ползунка не пересоздаём многосекундный импульс на каждый шаг (нагрузка и щелчки) — ждём паузу
          if (this.reverbTimer) clearTimeout(this.reverbTimer);
          this.reverbTimer = setTimeout(() => {
            this.reverbTimer = null;
            if (this.ctx !== ctx || !this.running || this.params.reverbMix <= REVERB_OFF_EPS) return;
            const size = this.params.reverbSize;
            this.lastReverbSize = size;
            this.reverb.buffer = makeImpulse(ctx, size);
          }, 150);
        }
      }
    } else if (this.lastReverbSize >= 0 && !this.reverbIdleTimer) {
      // реверб выключили — после затухания «мокрой» ветки освобождаем импульс
      if (this.reverbTimer) {
        clearTimeout(this.reverbTimer);
        this.reverbTimer = null;
      }
      this.reverbIdleTimer = setTimeout(() => {
        this.reverbIdleTimer = null;
        if (this.ctx !== ctx || !this.running || this.params.reverbMix > REVERB_OFF_EPS) return;
        try {
          this.reverb.buffer = null;
        } catch {
          /* граф уже разобран */
        }
        this.lastReverbSize = -1;
      }, 1500);
    }
    sm(this.revWet.gain, p.reverbMix * 1.4);
    sm(this.revDry.gain, 1 - p.reverbMix * 0.35);

    sm(this.voiceGate.gain, this.muted ? 0 : 1);
    sm(this.master.gain, this.muted ? 0 : Math.pow(10, p.outGain / 20));
  }

  /** Настройки подавителя щелчков клавиатуры и мыши (включение, сила, чувствительность, записанные профили). */
  setClickGate(s: ClickGateSettings) {
    this.clickGate = s;
    this.pushLive();
    if (this.running) this.applyClickGate(false);
  }

  private applyClickGate(instant: boolean) {
    const ctx = this.ctx;
    if (!ctx || !this.gateNode) return;
    const on = this.clickGate.enabled;
    const t = ctx.currentTime;
    const tc = instant ? 0.001 : 0.012;
    if (this.gateSleepTimer) {
      clearTimeout(this.gateSleepTimer);
      this.gateSleepTimer = null;
    }
    // Спящий обработчик сначала будим (ему нужно ≈ 11 мс, чтобы заполнить окно), и только потом плавно переключаем ветки —
    // иначе при включении был бы провал звука. Выключенный подавитель засыпает: его БПФ не считается впустую.
    const wasAsleep = this.gateAsleep;
    const startAt = on && wasAsleep && !instant ? t + 0.05 : t;
    if (on) this.gateAsleep = false;
    this.gateSend.gain.setTargetAtTime(on ? 1 : 0, startAt, tc);
    this.gateDirect.gain.setTargetAtTime(on ? 0 : 1, startAt, tc);
    this.gateNode.port.postMessage({ ...gateMessage(this.clickGate), ...(on ? { sleep: false } : {}) });
    if (!on && !this.gateAsleep) {
      const node = this.gateNode;
      this.gateSleepTimer = setTimeout(() => {
        this.gateSleepTimer = null;
        if (this.gateNode !== node || this.clickGate.enabled) return;
        this.gateAsleep = true;
        try { node.port.postMessage({ sleep: true }); } catch { /* порт закрыт */ }
      }, 250);
    }
  }

  /**
   * «Тап» на микрофонный сигнал (после усиления, до подавителя): блоки по 1024 отсчёта уходят в `onChunk`.
   * Нужен для записи образцов щелчков, когда голос уже запущен. Если голос не запущен — null.
   */
  async openTap(onChunk: (c: Float32Array) => void): Promise<{ sampleRate: number; close: () => void } | null> {
    if (this.live) return liveTap(onChunk);
    const ctx = this.ctx;
    if (!this.running || !ctx || !this.inputGain) return null;
    const tap = new AudioWorkletNode(ctx, TAP_NAME, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit" });
    // у узла должен быть путь к выходу, иначе браузер его не вызывает; громкость нулевая — звука нет
    const mute = ctx.createGain();
    mute.gain.value = 0;
    tap.port.onmessage = (e: MessageEvent) => {
      if (e.data instanceof Float32Array) onChunk(e.data);
    };
    this.inputGain.connect(tap);
    tap.connect(mute);
    mute.connect(ctx.destination);
    return {
      sampleRate: ctx.sampleRate,
      close: () => {
        tap.port.onmessage = null;
        try { this.inputGain?.disconnect(tap); } catch { /* граф уже разобран */ }
        try { tap.disconnect(); mute.disconnect(); } catch { /* ignore */ }
        try { tap.port.close(); } catch { /* ignore */ }
      },
    };
  }

  setBypass(b: boolean) {
    this.bypass = b;
    this.pushLive();
    if (this.running) this.applyBypass();
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.pushLive();
    if (this.running) this.applyParams();
  }

  private applyBypass() {
    if (!this.ctx || this.live) return;
    const t = this.ctx.currentTime;
    this.fxSend.gain.setTargetAtTime(this.bypass ? 0 : 1, t, 0.015);
    this.wetGain.gain.setTargetAtTime(this.bypass ? 0 : 1, t, 0.015);
    this.dryGain.gain.setTargetAtTime(this.bypass ? 1 : 0, t, 0.015);
  }

  setInputGain(db: number) {
    this.inputGainDb = Number.isFinite(db) ? Math.max(-12, Math.min(24, db)) : 0;
    this.pushLive();
    if (this.running && this.ctx) this.inputGain.gain.setTargetAtTime(Math.pow(10, this.inputGainDb / 20), this.ctx.currentTime, 0.02);
  }

  /** Включить/выключить прослушивание себя. Промис завершается, когда тракт наушников открыт (или не удалось — см. `monitorError`). */
  setMonitor(on: boolean): Promise<void> {
    // выключили и включили после сбоя — это просьба попробовать ещё раз (прямой тракт повторяет попытки сам)
    const retry = on && !this.monitorOn && this.monitorBlocked && this.running && !this.live;
    this.monitorOn = on;
    this.pushLive();
    if (!this.running) return Promise.resolve();
    // routeMonitor заново проверяет петлю и наличие устройства: опасное направление останется заблокированным
    return retry ? this.routeMonitor(this.monitorDeviceId).then(() => this.applyMonitor()) : this.applyMonitor();
  }

  /** Что слушать в наушниках: свой выход или результат после внешней обработки. */
  setMonitorPost(post: boolean) {
    this.monitorPost = post;
    this.pushLive();
    if (this.running) void this.applyMonitor();
  }

  private applyMonitor(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.monitorGain) return Promise.resolve();
    const post = this.monitorPost && this.postActive && !!this.postMonGain;
    const t = ctx.currentTime;
    const on = this.monitorOn && !this.monitorBlocked;
    this.monitorGain.gain.setTargetAtTime(on && !post ? 1 : 0, t, 0.02);
    this.postMonGain?.gain.setTargetAtTime(on && post ? 1 : 0, t, 0.02);
    // передатчик шлёт блоки только пока прослушивание включено — иначе 375 сообщений в секунду впустую
    this.monitorTx?.port.postMessage({ on: this.monitorOn && !this.monitorBlocked });
    if (this.monitorIdleTimer) {
      clearTimeout(this.monitorIdleTimer);
      this.monitorIdleTimer = null;
    }
    if (this.monitorOn && !this.monitorBlocked) return this.openMonitor();
    // выключено давно — освобождаем второй AudioContext (память и поток звука); включится снова за ≈ 100 мс
    if (this.monitorCtx) {
      this.monitorIdleTimer = setTimeout(() => {
        this.monitorIdleTimer = null;
        if (this.monitorOn && !this.monitorBlocked) return;
        void this.closeMonitor();
      }, 15000);
    }
    return this.monitorOpening ?? Promise.resolve();
  }

  /**
   * Открывает тракт наушников: отдельный AudioContext (latencyHint 0) на выбранном устройстве + приёмник, соединённый с передатчиком
   * основного контекста напрямую через MessageChannel. Сбой (устройства нет, браузер не умеет выбирать устройство) блокирует
   * прослушивание и объясняется в `monitorError` — звук не уходит в динамики по умолчанию.
   */
  private openMonitor(): Promise<void> {
    if (this.monitorCtx) return Promise.resolve();
    if (this.monitorOpening) return this.monitorOpening;
    const main = this.ctx;
    const tx = this.monitorTx;
    if (!main || !tx) return Promise.resolve();
    const opening = (async () => {
      let mctx: SinkContext | null = null;
      try {
        mctx = new AudioContext({ latencyHint: 0 });
        await addWorkletModule(mctx, MONITOR_SOURCE);
        const id = this.monitorDeviceId;
        if (id) {
          if (typeof mctx.setSinkId !== "function") throw new Error("браузер не умеет выбирать устройство вывода");
          await mctx.setSinkId(id);
        }
        const rx = new AudioWorkletNode(mctx, MONITOR_RX_NAME, {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          processorOptions: { sourceRate: main.sampleRate },
        });
        if (!this.running || this.ctx !== main || this.monitorTx !== tx) throw new Error("остановлено");
        const ch = new MessageChannel();
        tx.port.postMessage({ dst: ch.port1 }, [ch.port1]);
        rx.port.postMessage({ listen: ch.port2 }, [ch.port2]);
        rx.connect(mctx.destination);
        const opened = mctx;
        opened.addEventListener("statechange", () => {
          if (this.monitorCtx === opened && opened.state === "suspended") void opened.resume().catch(() => undefined);
        });
        this.monitorCtx = mctx;
        this.monitorRx = rx;
        this.monitorBaseMs = (mctx.baseLatency || 0) * 1000;
        if (mctx.state === "suspended") await mctx.resume().catch(() => undefined);
      } catch (e) {
        if (mctx && mctx.state !== "closed") void mctx.close().catch(() => undefined);
        if (this.running && this.ctx === main) {
          this.monitorBlocked = true;
          this.monitorError = `Не удалось направить прослушивание на выбранное устройство (${(e as Error)?.message ?? e}) — мониторинг отключён.`;
          this.applyMonitorGainsOnly();
        }
      }
    })().finally(() => {
      this.monitorOpening = null;
    });
    this.monitorOpening = opening;
    return opening;
  }

  /** После сбоя открытия: заглушить ветки прослушивания (без повторной попытки открыть). */
  private applyMonitorGainsOnly() {
    const ctx = this.ctx;
    if (!ctx || !this.monitorGain) return;
    this.monitorGain.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
    this.postMonGain?.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
    this.monitorTx?.port.postMessage({ on: false });
  }

  /** Закрывает тракт наушников (устройство и поток звука освобождаются). Передатчик в основном контексте остаётся. */
  private async closeMonitor() {
    if (this.monitorIdleTimer) {
      clearTimeout(this.monitorIdleTimer);
      this.monitorIdleTimer = null;
    }
    if (this.monitorOpening) await this.monitorOpening.catch(() => undefined);
    const mctx = this.monitorCtx;
    const rx = this.monitorRx;
    this.monitorCtx = null;
    this.monitorRx = null;
    this.monitorBaseMs = 0;
    try {
      this.monitorTx?.port.postMessage({ close: true });
    } catch {
      /* порт уже закрыт */
    }
    try {
      rx?.disconnect();
      rx?.port.close();
    } catch {
      /* ignore */
    }
    if (mctx && mctx.state !== "closed") await mctx.close().catch(() => undefined);
  }

  /**
   * Переключить устройство виртуального микрофона на лету. Бросает ошибку, если не удалось —
   * раньше сбой глотался, а в интерфейсе оставалось «выбранное» (но не работающее) устройство.
   */
  async setOutputDevice(id: string, remember = true) {
    if (remember) {
      this.requestedOutputId = id;
      // оболочка помнит выбор вместе с голосом: по нему окно после выгрузки и запуск из трея решают, было ли устройство заменено
      this.pushLive();
    }
    if (!this.running || this.preview || id === this.virtualMicId) return;
    // прямой тракт меняет устройство вывода только перезапуском — его делает интерфейс со всеми своими настройками
    if (this.live) return;
    // Пустой id = «системный выход по умолчанию». В строгом режиме голос туда уходить не может; в обычном выбор нужно
    // выполнить: раньше он молча игнорировался — в списке стояло «по умолчанию», а голос продолжал идти в кабель.
    if (!id && this.strictRoute) return;
    if (id && this.strictRoute) {
      const { outputs } = await listDevices().catch(() => ({ outputs: [] as MediaDeviceInfo[] }));
      const label = outputs.find((d) => d.deviceId === id)?.label ?? "";
      if (label && !isVirtualLabel(label)) throw new Error("это не виртуальный кабель");
    }
    // та же защита от петли, что и при запуске: раньше смена выхода на лету пускала «VoiceMeeter Output» обратно в VoiceMeeter
    const before = await listDevices().catch(() => ({ outputs: [] as MediaDeviceInfo[] }));
    if (wouldLoop(this.micLabel, cleanLabel(before.outputs.find((d) => d.deviceId === (id || "default"))?.label ?? ""))) {
      throw new VirtualMicError("loop");
    }
    if (this.ctx?.setSinkId && !this.fallbackEl) await this.ctx.setSinkId(id);
    else if (this.fallbackEl?.setSinkId) await this.fallbackEl.setSinkId(id);
    else throw new Error("браузер не умеет выбирать устройство вывода");
    this.virtualMicId = id;
    const { outputs } = await listDevices().catch(() => ({ outputs: [] as MediaDeviceInfo[] }));
    if (!id) this.defaultSinkLabel = cleanLabel(outputs.find((d) => d.deviceId === "default")?.label ?? "");
    this.virtualMicLabel = id ? cleanLabel(outputs.find((d) => d.deviceId === id)?.label ?? "") : this.defaultSinkLabel;
    // кабель сменился — прослушивание могло оказаться на нём (или, наоборот, освободиться)
    const tx = this.monitorTx;
    if (tx && this.running) {
      await this.routeMonitor(this.monitorDeviceId);
      if (this.running && this.monitorTx === tx) await this.applyMonitor();
    }
  }

  /**
   * Направить мониторинг на устройство. Раньше сбой глотался, и «прослушивание» играло в динамики по умолчанию
   * (обратная связь с микрофоном). Теперь при сбое мониторинг блокируется, а причина попадает в `monitorError`.
   */
  private async routeMonitor(id: string) {
    this.monitorDeviceId = id;
    // Прослушивание на сам виртуальный кабель = петля: голос в «наушниках» слышит Discord. Блокируем до setSinkId.
    const { outputs } = await listDevices().catch(() => ({ outputs: [] as MediaDeviceInfo[] }));
    const ref = sinkRef(this.virtualMicId, this.virtualMicLabel);
    if (ref && monitorHitsVirtualMic(id, ref, outputs)) {
      this.monitorBlocked = true;
      this.monitorError = "Прослушивание направлено в виртуальный микрофон — вас услышат в Discord. Выберите наушники или динамики — мониторинг отключён.";
      return;
    }
    if (monitorLeaksToCable(id, this.virtualMicLabel, outputs)) {
      this.monitorBlocked = true;
      this.monitorError = MONITOR_LEAK_MESSAGE;
      return;
    }
    // Наушники отключили во время работы. Повторный setSinkId с тем же id браузер подтверждает без проверки (так велит
    // спецификация), поэтому пропажу видно только по списку. Старый тракт закрываем: вернувшееся устройство откроется заново.
    if (id && outputs.some((d) => d.label) && !outputs.some((d) => d.deviceId === id)) {
      await this.closeMonitor();
      // прослушивание выключено — предупреждать не о чем; включат — сбой покажет само открытие тракта
      this.monitorBlocked = this.monitorOn;
      this.monitorError = this.monitorOn ? MONITOR_GONE_MESSAGE : "";
      return;
    }
    const mctx = this.monitorCtx;
    if (id && !(mctx ? typeof mctx.setSinkId === "function" : typeof (AudioContext.prototype as SinkContext).setSinkId === "function")) {
      this.monitorBlocked = true;
      this.monitorError = "Браузер не умеет выбирать устройство для прослушивания — мониторинг отключён.";
      return;
    }
    if (!mctx) {
      // тракт наушников ещё не открыт — устройство применится при открытии (сбой там блокирует мониторинг)
      this.monitorBlocked = false;
      this.monitorError = "";
      return;
    }
    try {
      await mctx.setSinkId?.(id); // пустой id — системное устройство по умолчанию
      this.monitorBlocked = false;
      this.monitorError = "";
    } catch (e) {
      this.monitorBlocked = true;
      this.monitorError = `Не удалось направить прослушивание на выбранное устройство (${(e as Error)?.message ?? e}) — мониторинг отключён.`;
    }
  }

  /**
   * Прямой тракт: список устройств изменился. Название наушников для оболочки вычисляется заново — иначе
   * подключённые после запуска (или переподключённые под другим номером) так и остались бы «не найденными».
   */
  refreshLiveMonitor(outputs: MediaDeviceInfo[]) {
    if (!this.live) return;
    if (this.monitorBlocked) {
      this.monitorBlocked = false;
      this.monitorError = "";
    }
    this.checkLiveMonitor(outputs);
    this.liveControls(outputs);
    this.pushLive();
    this.onStatus?.();
  }

  async setMonitorDevice(id: string) {
    if (this.live) {
      if (id === this.liveMonitorDevice) return;
      const { outputs } = await listDevices();
      this.liveMonitorDevice = id;
      this.monitorBlocked = false;
      this.monitorError = "";
      this.checkLiveMonitor(outputs);
      this.liveControls(outputs);
      this.pushLive();
      return;
    }
    const tx = this.monitorTx;
    if (!this.running || !tx) return;
    await this.routeMonitor(id);
    if (this.running && this.monitorTx === tx) await this.applyMonitor();
  }

  /** Последний посчитанный срез уровней (см. getLevels). */
  private levels = { input: 0, output: 0, post: 0 };
  private levelsAt = -Infinity;

  /**
   * Уровень входа/выхода 0..1 (RMS).
   * Каждый индикатор (вход, выход, «после кабеля») раньше звал это по отдельности, и каждый вызов заново читал все три
   * анализатора (по 2048 отсчётов) и создавал новый объект — десятки чтений и тысячи объектов в секунду впустую.
   * Теперь в пределах одного кадра (< 8 мс) возвращается один и тот же посчитанный срез. Возвращаемый объект — общий:
   * читать, не изменять.
   */
  getLevels() {
    if (this.recovering) return ZERO_LEVELS; // в оболочке остались уровни до обрыва
    if (this.live && this.liveStats) return this.liveStats;
    if (!this.running) {
      this.levelsAt = -Infinity;
      return ZERO_LEVELS;
    }
    const now = performance.now();
    if (now - this.levelsAt < 8) return this.levels;
    this.levelsAt = now;
    const rms = (a: AnalyserNode) => {
      // буфер ровно под окно анализатора: иначе читается только часть окна (старейшие отсчёты)
      const n = a.fftSize;
      if (this.tdBuf.length < n) this.tdBuf = new Float32Array(n);
      a.getFloatTimeDomainData(this.tdBuf as Float32Array<ArrayBuffer>);
      let s = 0;
      for (let i = 0; i < n; i++) s += this.tdBuf[i] * this.tdBuf[i];
      return Math.sqrt(s / n);
    };
    this.levels = {
      input: rms(this.inAnalyser),
      output: rms(this.outAnalyser),
      post: this.postActive && this.postAnalyser ? rms(this.postAnalyser) : 0,
    };
    return this.levels;
  }

  /** Спектр сигнала после внешней обработки (если захват включён). */
  getPostSpectrum(): Uint8Array | null {
    if (!this.running || !this.postActive || !this.postAnalyser) return null;
    const n = this.postAnalyser.frequencyBinCount;
    if (this.postFdBuf.length !== n) this.postFdBuf = new Uint8Array(n);
    this.postAnalyser.getByteFrequencyData(this.postFdBuf as Uint8Array<ArrayBuffer>);
    return this.postFdBuf;
  }

  getSpectrum(): Uint8Array | null {
    if (!this.running || this.recovering) return null; // при обрыве в оболочке остался старый спектр
    if (this.live) {
      this.spectrumAt = performance.now();
      const s = this.liveStats?.spectrum;
      if (!s) return null;
      if (this.fdBuf.length !== s.length) this.fdBuf = new Uint8Array(s.length);
      this.fdBuf.set(s);
      return this.fdBuf;
    }
    const n = this.outAnalyser.frequencyBinCount;
    if (this.fdBuf.length !== n) this.fdBuf = new Uint8Array(n);
    this.outAnalyser.getByteFrequencyData(this.fdBuf as Uint8Array<ArrayBuffer>);
    return this.fdBuf;
  }
}
