// AI-голоса (RVC): команды Windows-оболочки (src-tauri/src/rvc.rs) и разбор ответов сервера MMVCServerSIO.
import { getInvoke } from "@/utils/desktop";
import { isRecord } from "@/utils/safe";

export interface RvcStatus {
  exePath: string | null;
  owned: boolean;
  reachable: boolean;
  port: number;
  logTail: string;
  directml?: boolean;
}

export interface RvcModel { slot: number; name: string; hasIndex: boolean; isOnnx: boolean; samplingRate: number }
export interface RvcGpu { id: number; name: string; memory: number }
export interface RvcDevice { index: number; name: string; hostAPI: string }

export interface RvcInfo {
  models: RvcModel[];
  gpus: RvcGpu[];
  inputs: RvcDevice[];
  outputs: RvcDevice[];
  activeSlot: number | null;
  streaming: boolean;
}

export const F0_DETECTORS = [
  { id: "rmvpe_onnx", label: "rmvpe (ONNX) — рекомендуется" },
  { id: "rmvpe", label: "rmvpe (PyTorch)" },
  { id: "fcpe", label: "fcpe — быстрый" },
  { id: "harvest", label: "harvest — мягкий, нагружает CPU" },
  { id: "dio", label: "dio — самый лёгкий" },
  { id: "crepe", label: "crepe" },
  { id: "crepe_full", label: "crepe full (ONNX)" },
  { id: "crepe_tiny", label: "crepe tiny (ONNX)" },
] as const;

/** Размер блока в единицах по 128 отсчётов на 48 кГц. */
export const CHUNKS = [32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024];
export const EXTRAS = [4096, 8192, 16384, 32768, 65536, 131072];
export const chunkMs = (chunk: number): number => (chunk * 128) / 48;

export interface RvcSettings {
  gpu: number;
  f0Detector: string;
  tran: number;
  indexRatio: number;
  protect: number;
  serverInputAudioGain: number;
  serverOutputAudioGain: number;
  serverReadChunkSize: number;
  extraConvertSize: number;
  silentThreshold: number;
  passThrough: boolean;
}

export const DEFAULT_RVC: RvcSettings = {
  gpu: -1,
  f0Detector: "rmvpe_onnx",
  tran: 0,
  indexRatio: 0,
  protect: 0.5,
  serverInputAudioGain: 1,
  serverOutputAudioGain: 1,
  serverReadChunkSize: 192,
  extraConvertSize: 4096,
  silentThreshold: 0.00001,
  passThrough: false,
};

/**
 * Порядок важен: при смене GPU сервер пересоздаёт модель и сбрасывает тон, индекс и protect на значения модели,
 * поэтому они отправляются после неё.
 */
export const APPLY_ORDER: (keyof RvcSettings)[] = [
  "gpu", "f0Detector", "tran", "indexRatio", "protect", "serverInputAudioGain", "serverOutputAudioGain",
  "serverReadChunkSize", "extraConvertSize", "silentThreshold", "passThrough",
];

const num = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

export function sanitizeSettings(raw: unknown): RvcSettings {
  const r = isRecord(raw) ? raw : {};
  const d = DEFAULT_RVC;
  return {
    gpu: Math.round(num(r.gpu, -1, 63, d.gpu)),
    f0Detector: F0_DETECTORS.some((f) => f.id === r.f0Detector) ? (r.f0Detector as string) : d.f0Detector,
    tran: Math.round(num(r.tran, -24, 24, d.tran)),
    indexRatio: num(r.indexRatio, 0, 1, d.indexRatio),
    protect: num(r.protect, 0, 0.5, d.protect),
    serverInputAudioGain: num(r.serverInputAudioGain, 0, 4, d.serverInputAudioGain),
    serverOutputAudioGain: num(r.serverOutputAudioGain, 0, 4, d.serverOutputAudioGain),
    serverReadChunkSize: CHUNKS.includes(r.serverReadChunkSize as number) ? (r.serverReadChunkSize as number) : d.serverReadChunkSize,
    extraConvertSize: EXTRAS.includes(r.extraConvertSize as number) ? (r.extraConvertSize as number) : d.extraConvertSize,
    silentThreshold: num(r.silentThreshold, 0, 0.01, d.silentThreshold),
    passThrough: r.passThrough === true,
  };
}

export interface RvcPreset { name: string; model: string; settings: RvcSettings }
export interface RvcSaved {
  settings: RvcSettings;
  presets: RvcPreset[];
  /** Имена устройств (номера PortAudio меняются после переподключения). */
  input: string;
  output: string;
  monitor: string;
  /** Видеокарта уже выбрана (автоматически или вручную). */
  gpuChosen: boolean;
}

export function sanitizeRvcSaved(raw: unknown): RvcSaved {
  const r = isRecord(raw) ? raw : {};
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 300) : "");
  const presets = (Array.isArray(r.presets) ? r.presets : [])
    .filter(isRecord)
    .map((p) => ({ name: str(p.name).slice(0, 40), model: str(p.model), settings: sanitizeSettings(p.settings) }))
    .filter((p) => p.name)
    .slice(0, 50);
  return {
    settings: sanitizeSettings(r.settings),
    presets,
    input: str(r.input),
    output: str(r.output),
    monitor: str(r.monitor),
    gpuChosen: r.gpuChosen === true,
  };
}

export function parseInfo(raw: unknown): RvcInfo {
  const r = isRecord(raw) ? raw : {};
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : []);
  const devices = (v: unknown): RvcDevice[] =>
    list(v).map((d) => ({ index: Number(d.index), name: String(d.name ?? ""), hostAPI: String(d.hostAPI ?? "") }));
  const models = list(r.modelSlots)
    .filter((s) => s.voiceChangerType === "RVC" && typeof s.slotIndex === "number")
    .map((s) => ({
      slot: s.slotIndex as number,
      name: String(s.name || `Модель ${s.slotIndex}`),
      hasIndex: !!s.indexFile,
      isOnnx: s.isONNX === true,
      samplingRate: Number(s.samplingRate) || 0,
    }));
  const active = Number(r.modelSlotIndex);
  return {
    models,
    gpus: list(r.gpus).map((g) => ({ id: Number(g.id), name: String(g.name ?? ""), memory: Number(g.memory) || 0 })),
    inputs: devices(r.serverAudioInputDevices),
    outputs: devices(r.serverAudioOutputDevices),
    activeSlot: models.some((m) => m.slot === active) ? active : null,
    streaming: Number(r.serverAudioStated) === 1,
  };
}

/** Самая «большая» CUDA-видеокарта; -1 — считать на процессоре. */
export function bestGpu(gpus: RvcGpu[]): number {
  return gpus.reduce<RvcGpu | null>((best, g) => (!best || g.memory > best.memory ? g : best), null)?.id ?? -1;
}

/**
 * Список видеокарт сервер берёт из CUDA. В сборке с DirectML он пуст, хотя считать на видеокарте можно:
 * тогда предлагаются номера адаптеров DirectX (на ноутбуках дискретная карта часто вторая).
 */
export function serverGpus(gpus: RvcGpu[], directml: boolean): RvcGpu[] {
  if (gpus.length || !directml) return gpus;
  return [0, 1].map((id) => ({ id, name: `Видеокарта ${id + 1} (DirectML)`, memory: 0 }));
}

/** Устойчивое имя устройства: одно и то же имя встречается в MME, DirectSound и WASAPI. */
export const deviceKey = (d: RvcDevice): string => `[${d.hostAPI}] ${d.name}`;

const VIRTUAL = /cable|virtual|voicemeeter|vb-audio|blackhole/i;
/** MME надёжнее всего: не требует от устройства ровно 48 кГц (иначе сервер молча не запускает поток). */
const API_ORDER = ["MME", "Windows DirectSound", "Windows WASAPI"];
const byApi = (list: RvcDevice[]) =>
  [...list].sort((a, b) => ((API_ORDER.indexOf(a.hostAPI) + 9) % 9) - ((API_ORDER.indexOf(b.hostAPI) + 9) % 9));
/** «Переназначение звуковых устройств» и «первичный драйвер» — не настоящие устройства. */
const ALIAS = /sound mapper|primary sound|переназначение|первичный/i;

export function pickInput(inputs: RvcDevice[], saved: string): RvcDevice | undefined {
  return inputs.find((d) => deviceKey(d) === saved)
    ?? byApi(inputs).find((d) => !VIRTUAL.test(d.name) && !ALIAS.test(d.name));
}

export function pickOutput(outputs: RvcDevice[], saved: string): RvcDevice | undefined {
  // по умолчанию — только кабель: молча пустить голос в колонки значит получить свист
  return outputs.find((d) => deviceKey(d) === saved)
    ?? byApi(outputs).find((d) => /cable input/i.test(d.name));
}

/** Название того же устройства в браузере (MME обрезает имена до 31 знака). */
export function browserDeviceId(devices: { deviceId: string; label: string }[], name: string): string | undefined {
  const n = name.trim().toLowerCase();
  if (!n) return undefined;
  return devices.find((d) => d.deviceId !== "default" && d.deviceId !== "communications" && d.label.toLowerCase().startsWith(n))?.deviceId;
}

// ---- Socket.IO поверх обычного WebSocket: нужно только событие с временем обработки ----

export const socketUrl = (port: number): string => `ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`;

export type SocketStep = { reply?: string; inferenceMs?: number };

/** Сервер шлёт `response` = [timestamp, звук (бинарный вложением), [время, ...]], время — в секундах. */
export function readSocketFrame(data: unknown): SocketStep {
  if (typeof data !== "string") return {};
  if (data.startsWith("0")) return { reply: "40/test," };
  if (data === "2") return { reply: "3" };
  const m = /^4(?:2|5\d+-)\/test,\d*(\[.*)$/s.exec(data);
  if (!m) return {};
  try {
    const event: unknown = JSON.parse(m[1]);
    if (!Array.isArray(event) || event[0] !== "response" || !Array.isArray(event[1])) return {};
    const perf: unknown = event[1][2];
    const seconds = Array.isArray(perf) ? Number(perf[0]) : NaN;
    return Number.isFinite(seconds) && seconds >= 0 ? { inferenceMs: seconds * 1000 } : {};
  } catch {
    return {};
  }
}

/** Название текущей долгой операции, общее для всех появлений панели (для useSyncExternalStore). */
export function createBusyStore() {
  let label = "";
  const listeners = new Set<() => void>();
  return {
    get: () => label,
    set: (next: string) => {
      label = next;
      listeners.forEach((l) => l());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

// ---- команды оболочки ----

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const invoke = getInvoke();
  if (!invoke) throw new Error("AI-голоса доступны только в Windows-приложении");
  return (await invoke(cmd, args)) as T;
}

export const rvcStatus = () => call<RvcStatus>("rvc_status");
export const rvcPickServer = () => call<boolean>("rvc_pick_server");
export const rvcStart = () => call<void>("rvc_start");
export const rvcStop = () => call<void>("rvc_stop");
export const rvcInfo = async () => parseInfo(await call("rvc_info"));
export const rvcSet = async (key: string, val: string | number | boolean) => parseInfo(await call("rvc_set", { key, val: String(val) }));
export const rvcImportModel = async () => {
  const raw = await call<unknown>("rvc_import_model");
  return raw ? parseInfo(raw) : null;
};
export const rvcExportOnnx = () => call<string | null>("rvc_export_onnx");

/** Перед запуском встроенного голоса AI-поток выключается: иначе в кабель пойдут оба голоса сразу. */
export async function stopAiStream(): Promise<void> {
  try {
    await rvcSet("serverAudioStated", 0);
  } catch {
    // сервер не запущен — выключать нечего
  }
}

/** Выбор модели: время в старших разрядах заставляет сервер перечитать слот (так делает и его родной клиент). */
export const slotSwitchValue = (slot: number, now = Date.now()): number => Math.floor(now / 1000) * 1000 + slot;
