// Валидация данных из localStorage: любое значение может быть повреждено или подменено.
// Нефинитные числа (NaN/Infinity) в AudioParam бросают исключение и «роняют» движок.

import { DEFAULT_PARAMS, PRESETS, VoiceParams, matchPreset, soundsSame } from "./presets";
import { ExternalEntry, sanitizeExternal } from "./external";
import { ClickGateSettings, DEFAULT_CLICK_GATE, sanitizeClickGate } from "./clickProfile";
import { clampNum, isRecord } from "@/utils/safe";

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
  radioBand: [0, 1],
  radioNoise: [0, 1],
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

export interface SavedState {
  params: VoiceParams;
  presetId: string | null;
  /** Последние настройки, подобранные вручную: пресет или «Сбросить голос» их заменяют, а вернуть их должно быть можно. */
  customParams: VoiceParams | null;
  inputId: string;
  outputId: string;
  monitorId: string;
  /** Шумоподавление браузера (отключается автоматически, если шумы уже убирает внешняя программа). */
  noiseSuppression: boolean;
  inputGain: number;
  /** Внешние программы, которые обрабатывают микрофон (до или после приложения). */
  external: ExternalEntry[];
  /** Захватывать сигнал после внешней обработки со второго входа (CABLE Output). */
  postCaptureOn: boolean;
  postCaptureId: string;
  /** Слушать в мониторе сигнал после внешней обработки, а не свой выход. */
  monitorPost: boolean;
  /** Голос уходит только в виртуальный микрофон (никогда — в динамики по умолчанию). */
  virtualOnly: boolean;
  /** Читать микрофон через Windows (обычный режим), чтобы работал Equalizer APO; в браузере не действует. */
  nativeCapture: boolean;
  /** Windows-приложение: звук идёт прямым трактом в Rust, без Web Audio (меньше задержка и память). */
  directEngine: boolean;
  /** Windows-приложение: запускать голос сразу при старте программы (в том числе при автозапуске с Windows). */
  autoStartVoice: boolean;
  /** Windows-приложение: крестик прячет окно в трей, а не закрывает программу (голос продолжает идти). */
  closeToTray: boolean;
  /** Подавление звуков клавиатуры и мыши: включено ли, сила, чувствительность и записанные профили. */
  clickGate: ClickGateSettings;
}

const str = (v: unknown, max = 512) => (typeof v === "string" ? v.slice(0, max) : "");

export function defaultSaved(): SavedState {
  return {
    params: { ...DEFAULT_PARAMS },
    presetId: "original",
    customParams: null,
    inputId: "",
    outputId: "",
    monitorId: "",
    noiseSuppression: false,
    inputGain: 0,
    external: [],
    postCaptureOn: false,
    postCaptureId: "",
    monitorPost: false,
    virtualOnly: true,
    nativeCapture: true,
    directEngine: true,
    autoStartVoice: false,
    closeToTray: true,
    clickGate: { ...DEFAULT_CLICK_GATE, profiles: { key: null, mouse: null } },
  };
}

export function sanitizeSaved(raw: unknown): SavedState {
  const base = defaultSaved();
  if (!isRecord(raw)) return base;
  let presetId = typeof raw.presetId === "string" && PRESETS.some((p) => p.id === raw.presetId) ? raw.presetId : null;
  const params = sanitizeParams(raw.params);
  // миграция с v1.12.0: тогда «SCP-049» был рацией («415 база»). Сохранённый полностью-радио пресет переезжает в «мем 415»
  if (presetId === "scp049" && params.radioBand >= 0.9) presetId = "meme415";
  // Подпись пресета обязана соответствовать звуку: после обновления программы в настройках остаются прежние значения
  // (например, старого SCP-049), а интерфейс показывал новое описание. Звук не меняем — снимаем только отметку пресета.
  const preset = PRESETS.find((p) => p.id === presetId);
  if (preset && isRecord(raw.params)) {
    const expected: VoiceParams = { ...DEFAULT_PARAMS, ...preset.params, outGain: params.outGain };
    if (!soundsSame(expected, params)) presetId = null;
  }

  let external = sanitizeExternal(raw.external);
  // миграция с версий ≤ 1.6: захват результата Equalizer APO → внешняя обработка «APO»
  if (raw.external === undefined && raw.apoReturnOn === true) {
    external = [{ id: "apo", stage: raw.apoMode === "before" ? "pre" : "post" }];
  }

  return {
    customParams: isRecord(raw.customParams) ? sanitizeParams(raw.customParams) : null,
    params,
    // отметки в старых настройках нет — определяем по звуку: «Оригинал» поверх своих значений был бы неправдой
    presetId: raw.presetId === undefined ? matchPreset(params) : presetId,
    inputId: str(raw.inputId),
    outputId: str(raw.outputId),
    monitorId: str(raw.monitorId),
    noiseSuppression: raw.noiseSuppression === true,
    inputGain: clampNum(raw.inputGain, -12, 24, 0),
    external,
    postCaptureOn: raw.postCaptureOn === true || (raw.postCaptureOn === undefined && raw.apoReturnOn === true),
    postCaptureId: str(raw.postCaptureId ?? raw.apoReturnId),
    monitorPost: raw.monitorPost === true,
    virtualOnly: raw.virtualOnly !== false, // по умолчанию включено
    nativeCapture: raw.nativeCapture !== false, // по умолчанию включено
    directEngine: raw.directEngine !== false, // по умолчанию включено
    autoStartVoice: raw.autoStartVoice === true, // по умолчанию выключено
    closeToTray: raw.closeToTray !== false, // по умолчанию включено
    clickGate: sanitizeClickGate(raw.clickGate),
  };
}
