// Валидация данных из localStorage: любое значение может быть повреждено или подменено.
// Нефинитные числа (NaN/Infinity) в AudioParam бросают исключение и «роняют» движок,
// а неверная структура eq.bands приводит к белому экрану при каждом запуске.

import { DEFAULT_PARAMS, PRESETS, VoiceParams } from "./presets";
import { ApoMode, DEFAULT_APO_MODE, isApoMode } from "./apo";
import { Band, EqState, FILTER_LABELS, FilterType, MAX_BANDS, PREAMP_MAX, PREAMP_MIN, SHELF_Q, flatTenBand, makeBand } from "./eq";
import { clampNum, cleanApoValue, isRecord } from "@/utils/safe";

export const PARAM_RANGES: Record<keyof VoiceParams, [number, number]> = {
  pitch: [-12, 12],
  robot: [0, 1],
  robotFreq: [10, 400],
  distortion: [0, 1],
  echoMix: [0, 1],
  echoTime: [0.05, 1],
  echoFeedback: [0, 0.9],
  reverbMix: [0, 1],
  reverbSize: [0.3, 4],
  outGain: [-24, 12],
};

export function sanitizeParams(raw: unknown): VoiceParams {
  const src = isRecord(raw) ? raw : {};
  const out = { ...DEFAULT_PARAMS };
  for (const key of Object.keys(PARAM_RANGES) as (keyof VoiceParams)[]) {
    const [min, max] = PARAM_RANGES[key];
    out[key] = clampNum(src[key], min, max, DEFAULT_PARAMS[key]);
  }
  return out;
}

const FILTER_TYPES = Object.keys(FILTER_LABELS) as FilterType[];

export function sanitizeBand(raw: unknown): Band | null {
  if (!isRecord(raw)) return null;
  const type = FILTER_TYPES.includes(raw.type as FilterType) ? (raw.type as FilterType) : "PK";
  const shelf = type === "LSC" || type === "HSC";
  const hasGain = type === "PK" || shelf;
  return makeBand({
    enabled: raw.enabled !== false,
    type,
    freq: clampNum(raw.freq, 20, 20000, 1000),
    gain: hasGain ? clampNum(raw.gain, -24, 24, 0) : 0,
    q: shelf ? SHELF_Q : clampNum(raw.q, 0.1, 20, 1),
  });
}

export function sanitizeEq(raw: unknown): EqState {
  if (!isRecord(raw) || !Array.isArray(raw.bands)) {
    return { preamp: 0, autoPreamp: true, bands: flatTenBand() };
  }
  const bands = raw.bands
    .slice(0, MAX_BANDS)
    .map(sanitizeBand)
    .filter((b): b is Band => b !== null);
  return {
    preamp: clampNum(raw.preamp, PREAMP_MIN, PREAMP_MAX, 0),
    autoPreamp: raw.autoPreamp !== false,
    bands,
  };
}

export interface SavedState {
  params: VoiceParams;
  presetId: string | null;
  eq: EqState;
  inputId: string;
  outputId: string;
  monitorId: string;
  noiseSuppression: boolean;
  inputGain: number;
  apoDevice: string;
  apoMode: ApoMode;
  /** Захватывать результат APO со второго входа (CABLE Output). */
  apoReturnOn: boolean;
  apoReturnId: string;
  /** Слушать в мониторе сигнал после APO, а не свой выход. */
  monitorPost: boolean;
  /** Голос уходит только в виртуальный микрофон (никогда — в динамики по умолчанию). */
  virtualOnly: boolean;
}

const str = (v: unknown, max = 512) => (typeof v === "string" ? v.slice(0, max) : "");

export function defaultSaved(): SavedState {
  return {
    params: { ...DEFAULT_PARAMS },
    presetId: "original",
    eq: { preamp: 0, autoPreamp: true, bands: flatTenBand() },
    inputId: "",
    outputId: "",
    monitorId: "",
    noiseSuppression: false,
    inputGain: 0,
    apoDevice: "",
    apoMode: DEFAULT_APO_MODE,
    apoReturnOn: false,
    apoReturnId: "",
    monitorPost: false,
    virtualOnly: true,
  };
}

export function sanitizeSaved(raw: unknown): SavedState {
  const base = defaultSaved();
  if (!isRecord(raw)) return base;
  const presetId = typeof raw.presetId === "string" && PRESETS.some((p) => p.id === raw.presetId) ? raw.presetId : null;
  return {
    params: sanitizeParams(raw.params),
    presetId: raw.presetId === undefined ? base.presetId : presetId,
    eq: sanitizeEq(raw.eq),
    inputId: str(raw.inputId),
    outputId: str(raw.outputId),
    monitorId: str(raw.monitorId),
    noiseSuppression: raw.noiseSuppression === true,
    inputGain: clampNum(raw.inputGain, -12, 24, 0),
    apoDevice: cleanApoValue(raw.apoDevice),
    apoMode: isApoMode(raw.apoMode) ? raw.apoMode : DEFAULT_APO_MODE, // в т.ч. старое значение "off"
    apoReturnOn: raw.apoReturnOn === true,
    apoReturnId: str(raw.apoReturnId),
    monitorPost: raw.monitorPost === true,
    virtualOnly: raw.virtualOnly !== false, // по умолчанию включено
  };
}
