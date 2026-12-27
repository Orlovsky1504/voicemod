export interface VoiceParams {
  pitch: number; // полутоны -12..+12
  robot: number; // 0..1 — кольцевая модуляция
  robotFreq: number; // Hz
  distortion: number; // 0..1
  echoMix: number; // 0..1
  echoTime: number; // сек
  echoFeedback: number; // 0..0.9
  reverbMix: number; // 0..1
  reverbSize: number; // сек 0.3..4
  radioBand: number; // 0..1 — «рация»: узкая полоса 400–2800 Гц, сжатие, пик на средних
  radioNoise: number; // 0..1 — шум эфира: шипение и треск
  outGain: number; // dB -24..+12
}

export const DEFAULT_PARAMS: VoiceParams = {
  pitch: 0,
  robot: 0,
  robotFreq: 60,
  distortion: 0,
  echoMix: 0,
  echoTime: 0.25,
  echoFeedback: 0.35,
  reverbMix: 0,
  reverbSize: 1.5,
  radioBand: 0,
  radioNoise: 0,
  outGain: 0,
};

export interface VoicePreset {
  id: string;
  name: string;
  emoji: string;
  hint: string;
  category: PresetCategory;
  params: Partial<VoiceParams>;
}

export type PresetCategory = "voice" | "fun" | "space";

export const PRESET_CATEGORIES: { id: PresetCategory | "all"; name: string }[] = [
  { id: "all", name: "Все" },
  { id: "voice", name: "Тембр" },
  { id: "fun", name: "Персонажи" },
  { id: "space", name: "Атмосфера" },
];

/** Настройки, которые не слышны, пока эффект, к которому они относятся, на нуле. */
const DEPENDS_ON: Partial<Record<keyof VoiceParams, keyof VoiceParams>> = {
  robotFreq: "robot",
  echoTime: "echoMix",
  echoFeedback: "echoMix",
  reverbSize: "reverbMix",
};

/** Ниже этого уровня шум эфира считается выключенным: источник и его буфер не держатся в памяти. */
export const NOISE_OFF_EPS = 0.001;

/**
 * Идёт ли на выход шум эфира. Он не зависит от микрофона (генератор работает и при полной тишине на входе), поэтому
 * «в кабель идёт тишина» в таком случае — неправда. Заглушают его только «Микрофон выкл.», «Эффекты выкл.» и ползунок на нуле.
 */
export function airNoiseOn(params: VoiceParams, bypass: boolean): boolean {
  return !bypass && params.radioNoise > NOISE_OFF_EPS;
}

/** Одинаково ли звучат два набора настроек (неслышимые различия не считаются). */
export function soundsSame(a: VoiceParams, b: VoiceParams): boolean {
  return (Object.keys(a) as (keyof VoiceParams)[]).every((k) => {
    const effect = DEPENDS_ON[k];
    return (effect && a[effect] === 0 && b[effect] === 0) || Math.abs(a[k] - b[k]) < 1e-9;
  });
}

/**
 * Пресет, которому по звучанию соответствуют ползунки (громкость в пресет не входит). `preferred` проверяется первым.
 * null — это действительно свои настройки.
 */
export function matchPreset(params: VoiceParams, preferred: string | null = null): string | null {
  const same = (p: VoicePreset) => soundsSame({ ...DEFAULT_PARAMS, ...p.params, outGain: params.outGain }, params);
  const first = PRESETS.find((p) => p.id === preferred);
  return (first && same(first) ? first : PRESETS.find(same))?.id ?? null;
}

export const PRESETS: VoicePreset[] = [
  { id: "original", category: "voice", name: "Оригинал", emoji: "🎤", hint: "Без эффектов", params: {} },
  { id: "deep", category: "voice", name: "Низкий мужской", emoji: "🧔", hint: "−4 полутона", params: { pitch: -4 } },
  { id: "female", category: "voice", name: "Женский", emoji: "👩", hint: "+4 полутона", params: { pitch: 4 } },
  { id: "kid", category: "voice", name: "Ребёнок", emoji: "🧒", hint: "+7 полутонов", params: { pitch: 7 } },
  { id: "chipmunk", category: "fun", name: "Бурундук", emoji: "🐿️", hint: "+11 полутонов", params: { pitch: 11 } },
  { id: "monster", category: "fun", name: "Монстр", emoji: "👹", hint: "−8, искажение, эхо", params: { pitch: -8, distortion: 0.45, echoMix: 0.2, echoTime: 0.12, echoFeedback: 0.3 } },
  { id: "robot", category: "fun", name: "Робот", emoji: "🤖", hint: "Кольцевая модуляция", params: { robot: 0.9, robotFreq: 55, pitch: -1 } },
  { id: "dalek", category: "fun", name: "Далек", emoji: "👾", hint: "Жёсткий металл", params: { robot: 1, robotFreq: 30, distortion: 0.2, pitch: 1 } },
  { id: "space", category: "space", name: "Космос", emoji: "🚀", hint: "+2 полутона, эхо и реверб", params: { pitch: 2, echoMix: 0.35, echoTime: 0.38, echoFeedback: 0.55, reverbMix: 0.5, reverbSize: 3 } },
  { id: "cave", category: "space", name: "Пещера", emoji: "🕳️", hint: "Большой реверб и эхо", params: { reverbMix: 0.6, reverbSize: 3.6, echoMix: 0.15, echoTime: 0.45, echoFeedback: 0.4 } },
  { id: "radio", category: "voice", name: "Рация", emoji: "📻", hint: "Узкая полоса, сжатие, лёгкий треск", params: { distortion: 0.25, radioBand: 1, radioNoise: 0.15 } },
  { id: "scp049", category: "fun", name: "SCP-049", emoji: "🩺", hint: "Чумной доктор: −2 полутона, чуть хриплый и глуховатый, без треска эфира", params: { pitch: -2, distortion: 0.12, radioBand: 0.25, reverbMix: 0.12, reverbSize: 0.6 } },
  { id: "meme415", category: "fun", name: "«415 база, ответьте»", emoji: "📡", hint: "Мем: глухой голос по рации, треск эфира", params: { pitch: -3.5, distortion: 0.3, radioBand: 1, radioNoise: 0.5, reverbMix: 0.1, reverbSize: 0.5 } },
  { id: "announcer", category: "voice", name: "Диктор", emoji: "🎙️", hint: "−1,5 полутона, лёгкая комната", params: { pitch: -1.5, reverbMix: 0.08, reverbSize: 0.6 } },
  { id: "vader", category: "fun", name: "Тёмный лорд", emoji: "🌑", hint: "−6, робот, реверб", params: { pitch: -6, robot: 0.25, robotFreq: 90, distortion: 0.15, reverbMix: 0.25, reverbSize: 1.2 } },
  { id: "ghost", category: "space", name: "Призрак", emoji: "👻", hint: "+3 полутона, эхо и реверб", params: { pitch: 3, echoMix: 0.5, echoTime: 0.3, echoFeedback: 0.65, reverbMix: 0.55, reverbSize: 3.4 } },
];
