// Запись образцов щелчков: микрофон + события нажатий в окне приложения.
//
// Пока идёт запись, пользователь нажимает клавиши (или кликает мышью) — приложение слушает микрофон и запоминает
// момент каждого события. Анализ (clickProfile.analyzeClicks) находит рядом с событием реальный звук удара.
// Звук берётся из уже запущенного голоса (тот же тракт, что услышит подавитель) либо — если голос выключен —
// из отдельного короткого захвата микрофона.

import { addWorkletModule } from "./addWorklet";
import { nativeDeviceName, VirtualMicError, firstPhysicalInput, isSpeakerCaptureLabel, isUnsuitableMicLabel, isVirtualLabel } from "./virtualMic";
import { analyzeClicks, ClickAnalysis, ClickEvent, ClickKind } from "./clickProfile";
import { CLICK_GATE_SOURCE, TAP_NAME } from "./clickGateWorklet";
import { NATIVE_FEED_NAME, WORKLET_SOURCE } from "./worklet";
import { nativeMicAvailable, startNativeMic, stopNativeMic } from "@/utils/nativeMic";
import { resumeOrFail, type VoiceEngine } from "./engine";

export interface TapSource {
  sampleRate: number;
  close: () => void;
  /** Как прочитан микрофон: через Windows (системная обработка, Equalizer APO) или браузером (raw). */
  via?: "native" | "browser";
  /** Выбранного микрофона не оказалось — открыт другой. */
  fallback?: boolean;
}

export interface RecorderStatus {
  /** Сколько событий (нажатий/кликов) поймано. */
  events: number;
  /** Из них нажатий (без отпусканий). */
  presses: number;
  /** Секунд записано. */
  seconds: number;
  /** Громкость микрофона 0..1 (RMS последнего блока). */
  level: number;
}

export interface RecorderOptions {
  kind: ClickKind;
  engine: VoiceEngine;
  /** Микрофон для отдельного захвата, когда голос не запущен. */
  inputId: string;
  /**
   * Когда голос не запущен, читать микрофон так же, как это делает голос: средствами Windows (там работает Equalizer APO).
   * Иначе образец снимется «сырым» (raw), а подавитель потом будет работать со звуком после эквалайзера — формы не совпадут.
   */
  native?: boolean;
  /** Шумоподавление браузера, с которым читается голос. */
  noiseSuppression?: boolean;
  onStatus: (s: RecorderStatus) => void;
}

/** Максимальная длина записи — страховка от забытой записи. */
export const MAX_RECORD_SECONDS = 120;

/** Узел-«тап» с нулевой громкостью на выходе (без пути к выходу браузер узел не вызывает). */
function attachTap(ctx: AudioContext, source: AudioNode, onChunk: (c: Float32Array) => void) {
  const tap = new AudioWorkletNode(ctx, TAP_NAME, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit" });
  const mute = ctx.createGain();
  mute.gain.value = 0;
  tap.port.onmessage = (e: MessageEvent) => {
    if (e.data instanceof Float32Array) onChunk(e.data);
  };
  source.connect(tap);
  tap.connect(mute);
  mute.connect(ctx.destination);
  return () => {
    tap.port.onmessage = null;
    try {
      source.disconnect(tap);
      tap.disconnect();
      mute.disconnect();
      tap.port.close();
    } catch {
      /* контекст уже закрыт */
    }
  };
}

const loadModule = (ctx: AudioContext) => addWorkletModule(ctx, WORKLET_SOURCE, CLICK_GATE_SOURCE);

/** Микрофон средствами Windows (обычный режим: Equalizer APO и системные эффекты применяются). Не вышло — null. */
async function openNativeTap(label: string, onChunk: (c: Float32Array) => void): Promise<TapSource | null> {
  if (!(await nativeMicAvailable())) return null;
  const ctx = new AudioContext({ latencyHint: "interactive" });
  let node: AudioWorkletNode | null = null;
  const pending: Float32Array[] = [];
  let got = false;
  let session: number | null = null;
  let onFirst: () => void = () => undefined;
  const first = new Promise<void>((res) => (onFirst = res));
  try {
    await loadModule(ctx);
    const info = await startNativeMic(label, (chunk) => {
      got = true;
      onFirst();
      if (node) node.port.postMessage(chunk, [chunk.buffer]);
      else if (pending.length < 200) pending.push(chunk);
    });
    session = info.session;
    node = new AudioWorkletNode(ctx, NATIVE_FEED_NAME, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { sourceRate: info.sampleRate },
    });
    for (const c of pending.splice(0)) node.port.postMessage(c, [c.buffer]);
    await Promise.race([first, new Promise<void>((res) => setTimeout(res, 2500))]);
    if (!got) throw new Error("Windows не отдаёт звук с микрофона");
    const detach = attachTap(ctx, node, onChunk);
    if (ctx.state === "suspended") await resumeOrFail(ctx);
    return {
      sampleRate: ctx.sampleRate,
      via: "native",
      close: () => {
        detach();
        if (session !== null) void stopNativeMic(session);
        void ctx.close().catch(() => undefined);
      },
    };
  } catch {
    if (session !== null) await stopNativeMic(session); // захват открылся — закрываем, на чём бы ни споткнулись дальше
    void ctx.close().catch(() => undefined);
    return null;
  }
}

/** Отдельный захват микрофона (голос не запущен): через Windows, если можно, иначе сырой сигнал браузера (без обработки). */
export async function openStandaloneTap(inputId: string, onChunk: (c: Float32Array) => void, preferNative = false, noiseSuppression = false): Promise<TapSource> {
  const base: MediaTrackConstraints = { echoCancellation: false, noiseSuppression, autoGainControl: false, channelCount: 1 };
  let stream: MediaStream;
  let fallback = false;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: inputId ? { exact: inputId } : undefined } });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (inputId && (name === "OverconstrainedError" || name === "NotFoundError")) {
      stream = await navigator.mediaDevices.getUserMedia({ audio: base });
      fallback = true;
    } else throw e;
  }
  // «По умолчанию» после установки VB-CABLE нередко указывает на сам кабель или «Стерео микшер»: образец писался бы
  // из собственного выхода или из звука колонок. Голос такие устройства не берёт (см. engine.openPhysicalMic) — запись тоже.
  const unsuitable = () => isUnsuitableMicLabel(stream.getAudioTracks()[0]?.label ?? "");
  if (unsuitable()) {
    const problem = () => {
      const label = stream.getAudioTracks()[0]?.label ?? "";
      return new VirtualMicError(isSpeakerCaptureLabel(label) && !isVirtualLabel(label) ? "speaker" : "loop");
    };
    const refused = problem();
    stream.getTracks().forEach((t) => t.stop());
    const all = (await navigator.mediaDevices.enumerateDevices?.().catch(() => []))?.filter((d) => d.kind === "audioinput") ?? [];
    const alt = firstPhysicalInput(all);
    if (!alt) throw refused;
    stream = await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: alt.deviceId } } });
    if (unsuitable()) {
      const err = problem();
      stream.getTracks().forEach((t) => t.stop());
      throw err;
    }
  }
  if (preferNative) {
    // название нужно Windows, чтобы открыть тот же микрофон; браузерный поток после этого не нужен
    const track = stream.getAudioTracks()[0];
    const inputs = (await navigator.mediaDevices.enumerateDevices?.().catch(() => []))?.filter((d) => d.kind === "audioinput") ?? [];
    const label = nativeDeviceName(inputs, track?.getSettings?.().deviceId ?? "") || (track?.label ?? "");
    const nat = await openNativeTap(label, onChunk);
    if (nat) {
      stream.getTracks().forEach((t) => t.stop());
      return { ...nat, fallback };
    }
  }
  const ctx = new AudioContext({ latencyHint: "interactive" });
  try {
    await loadModule(ctx);
    const src = ctx.createMediaStreamSource(stream);
    const detach = attachTap(ctx, src, onChunk);
    if (ctx.state === "suspended") await resumeOrFail(ctx);
    return {
      sampleRate: ctx.sampleRate,
      via: "browser",
      fallback,
      close: () => {
        detach();
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => undefined);
      },
    };
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => undefined);
    throw e;
  }
}

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : 0;
}

/**
 * Идёт запись: `finish()` завершает её и возвращает анализ, `cancel()` — отбрасывает.
 * Для вычисления позиции события в записи используется общая «линейка» время↔отсчёты по приходу блоков
 * (медиана смещений — устойчива к задержкам главного потока).
 */
export class ClickRecording {
  private chunks: Float32Array[] = [];
  private total = 0;
  private marks: { perf: number; total: number }[] = [];
  private firstPerf = 0;
  private events: { kind: ClickKind; perf: number }[] = [];
  private level = 0;
  /** Только нажатия (без отпусканий) — их и показывает счётчик записи. */
  private presses = 0;
  private lastStatus = 0;
  /** Клавиши и кнопки мыши, нажатие которых мы видели во время записи (отпускание «чужого» нажатия звука не даёт). */
  private readonly downKeys = new Set<string>();
  private readonly downButtons = new Set<number>();
  private tap: TapSource | null = null;
  /** Как читался микрофон во время записи (для подписи профиля). */
  captureVia: "native" | "browser" = "browser";
  /** Образец пишется не с выбранного микрофона (его не оказалось). */
  otherMic = false;
  private done = false;
  /** Начало записи: момент, когда микрофон уже открыт (ожидание разрешения и устройства в длину записи не входит). */
  private started = performance.now();
  /** Когда пришёл последний блок звука — по нему видно, что поток оборвался (голос остановили или перезапустили, микрофон отключили). */
  private lastChunkAt = performance.now();

  private constructor(private readonly opts: RecorderOptions) {}

  static async start(opts: RecorderOptions): Promise<ClickRecording> {
    const rec = new ClickRecording(opts);
    const onChunk = (c: Float32Array) => rec.push(c);
    const viaEngine = await opts.engine.openTap(onChunk);
    rec.tap = viaEngine ?? (await openStandaloneTap(opts.inputId, onChunk, opts.native === true, opts.noiseSuppression === true));
    rec.captureVia = viaEngine ? opts.engine.captureMode : rec.tap.via ?? "browser";
    rec.otherMic = viaEngine ? !!opts.engine.missingMicId : rec.tap.fallback === true;
    rec.started = rec.lastChunkAt = performance.now();
    rec.listen();
    return rec;
  }

  /** Записывается ли звук из запущенного голоса (иначе — из отдельного захвата микрофона). */
  get viaEngine(): boolean {
    return this.opts.engine.running;
  }

  /** Сколько мс не приходит звук. Большое значение — поток источника оборвался, и запись идёт «вхолостую». */
  stalledMs(): number {
    return this.done ? 0 : performance.now() - this.lastChunkAt;
  }

  private push(c: Float32Array) {
    if (this.done) return;
    const now = performance.now();
    this.lastChunkAt = now;
    if (!this.chunks.length) this.firstPerf = now;
    this.chunks.push(c);
    this.total += c.length;
    this.marks.push({ perf: now, total: this.total });
    let s = 0;
    for (let i = 0; i < c.length; i++) s += c[i] * c[i];
    this.level = Math.sqrt(s / c.length);
    if (now - this.lastStatus > 100) this.emit();
  }

  private emit() {
    this.lastStatus = performance.now();
    this.opts.onStatus({ events: this.events.length, presses: this.presses, seconds: this.tap ? (this.lastStatus - this.started) / 1000 : 0, level: this.level });
  }

  private readonly onKey = (e: KeyboardEvent) => {
    if (this.done || this.opts.kind !== "key") return;
    // служебные клавиши: Esc — выход из записи (обрабатывает интерфейс), остальное — удары
    if (e.key === "Escape") return;
    // чтобы пробел/Enter не нажимали кнопки интерфейса во время записи
    e.preventDefault();
    const id = e.code || e.key;
    if (e.type === "keydown") {
      if (e.repeat) return;
      this.downKeys.add(id);
      this.presses++;
    } else {
      // отпускание клавиши, нажатой до начала записи (например, Enter на кнопке «Записать»), звука в записи не оставило
      if (!this.downKeys.delete(id)) return;
    }
    this.events.push({ kind: "key", perf: performance.now() });
    this.emit();
  };

  private readonly onMouse = (e: MouseEvent) => {
    if (this.done || this.opts.kind !== "mouse") return;
    const target = e.target as Element | null;
    if (target && typeof target.closest === "function" && target.closest("[data-click-ignore]")) {
      this.downButtons.delete(e.button);
      return;
    }
    if (e.type === "mousedown") {
      this.downButtons.add(e.button);
      this.presses++;
      // ползунки и списки реагируют уже на нажатие; средняя кнопка включает автопрокрутку, а она «съедает» следующий клик
      e.preventDefault();
    } else if (!this.downButtons.delete(e.button)) {
      // отпускание кнопки, нажатой вне записи или на кнопке «Готово» (перетащили курсор) — звука нет
      return;
    }
    this.events.push({ kind: "mouse", perf: performance.now() });
    this.emit();
  };

  /**
   * «Кликайте в любом месте окна» — значит, клик не должен ничего нажимать: раньше он мог остановить голос, переключить
   * раздел (запись при этом пропадала) или щёлкнуть переключатель. Кнопки «Готово» и «Отмена» работают как обычно.
   */
  private readonly onClick = (e: MouseEvent) => {
    if (this.done || this.opts.kind !== "mouse") return;
    const target = e.target as Element | null;
    if (target && typeof target.closest === "function" && target.closest("[data-click-ignore]")) return;
    e.preventDefault();
    e.stopPropagation();
  };

  /** Контекстное меню от правой кнопки перехватывает следующие клики — во время записи мыши оно не нужно. */
  private readonly onContextMenu = (e: MouseEvent) => {
    if (this.done || this.opts.kind !== "mouse") return;
    const target = e.target as Element | null;
    if (target && typeof target.closest === "function" && target.closest("[data-click-ignore]")) return;
    e.preventDefault();
  };

  private listen() {
    window.addEventListener("keydown", this.onKey, true);
    window.addEventListener("keyup", this.onKey, true);
    window.addEventListener("mousedown", this.onMouse, true);
    window.addEventListener("mouseup", this.onMouse, true);
    window.addEventListener("contextmenu", this.onContextMenu, true);
    for (const type of ["click", "dblclick", "auxclick"] as const) window.addEventListener(type, this.onClick, true);
  }

  private unlisten() {
    window.removeEventListener("keydown", this.onKey, true);
    window.removeEventListener("keyup", this.onKey, true);
    window.removeEventListener("mousedown", this.onMouse, true);
    window.removeEventListener("mouseup", this.onMouse, true);
    window.removeEventListener("contextmenu", this.onContextMenu, true);
    for (const type of ["click", "dblclick", "auxclick"] as const) window.removeEventListener(type, this.onClick, true);
  }

  cancel() {
    if (this.done) return;
    this.done = true;
    this.unlisten();
    this.tap?.close();
    this.tap = null;
  }

  /** Отмена записи: накопленный звук отбрасывается сразу, а не когда сборщик мусора доберётся до объекта. */
  discard() {
    this.cancel();
    this.chunks = [];
    this.marks = [];
    this.events = [];
    this.total = 0;
  }

  /** Завершить запись и построить профиль. */
  finish(): { analysis: ClickAnalysis; seconds: number; events: number } {
    const sr = this.tap?.sampleRate ?? 48000;
    this.cancel();
    const samples = new Float32Array(this.total);
    let o = 0;
    for (const c of this.chunks) {
      samples.set(c, o);
      o += c.length;
    }
    this.chunks = []; // блоки (до 2 минут звука) больше не нужны — копия уже в `samples`
    // линейка время → отсчёт: index = a + sr·(t − t0)/1000, a — медиана смещений по приходу блоков
    const offsets = this.marks.map((m) => m.total - (sr * (m.perf - this.firstPerf)) / 1000);
    const a = median(offsets);
    const events: ClickEvent[] = this.events
      .map((e) => ({ kind: e.kind, index: Math.round(a + (sr * (e.perf - this.firstPerf)) / 1000) }))
      .filter((e) => e.index > 0 && e.index < samples.length);
    return { analysis: analyzeClicks(samples, sr, events), seconds: samples.length / sr, events: this.events.length };
  }
}
