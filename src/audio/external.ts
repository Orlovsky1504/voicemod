import { isAliasLike } from "./deviceAlias";
import { cleanLabel, isVirtualLabel, pairedMicName, cableMicName } from "./virtualMic";
import { cableGuide, hostOs, osName } from "@/utils/platform";
import { ruNumber } from "@/utils/format";

/**
 * Сторонняя обработка микрофона.
 *
 * Голос часто обрабатывают другие программы: Equalizer APO, NVIDIA Broadcast / RTX Voice, Krisp,
 * VoiceMeeter, Elgato Wave Link / SteelSeries Sonar, эффекты драйвера звуковой карты и т. д.
 * Voicemod Studio их не заменяет, а учитывает:
 *
 *  - находит «обработанные» микрофоны по названию устройства (NVIDIA Broadcast, Krisp…) и не считает
 *    их виртуальным кабелем;
 *  - знает, что именно делает каждая программа (шумоподавление, эквалайзер, АРУ, эхо…) и стоит ли она
 *    до или после приложения;
 *  - не дублирует обработку: если шумы уже убирает внешняя программа, шумоподавление браузера
 *    отключается автоматически;
 *  - проверяет результат — сравнивает уровень на выходе приложения и на выходе кабеля («после»).
 */

/** Что умеет делать программа с голосом. */
export type Capability = "noise" | "eq" | "agc" | "echo" | "gate";

/** Где обработка стоит относительно приложения. */
export type Stage = "pre" | "post";

export type ProcessorId = "apo" | "nvidia" | "krisp" | "denoise" | "voicemeeter" | "mixer" | "driver" | "other";

export interface ProcessorInfo {
  id: ProcessorId;
  name: string;
  /** Короткое описание для интерфейса. */
  hint: string;
  emoji: string;
  caps: Capability[];
  /** Допустимые положения. */
  stages: Stage[];
  defaultStage: Stage;
  /** Узнаётся по названию устройства записи (программа создаёт своё «обработанное» устройство). */
  deviceRe?: RegExp;
}

export const CAPABILITY_LABELS: Record<Capability, string> = {
  noise: "шумоподавление",
  eq: "эквалайзер",
  agc: "автоусиление",
  echo: "эхоподавление",
  gate: "шумовой гейт",
};

export const PROCESSORS: ProcessorInfo[] = [
  {
    id: "apo",
    name: "Equalizer APO",
    emoji: "📈",
    hint: "Системный эквалайзер. На CABLE Output работает после приложения, на микрофоне — до него.",
    caps: ["eq"],
    stages: ["pre", "post"],
    defaultStage: "post",
  },
  {
    id: "nvidia",
    name: "NVIDIA Broadcast / RTX Voice",
    emoji: "🟢",
    hint: "Нейросетевое шумо- и эхоподавление. Создаёт свой микрофон «Microphone (NVIDIA Broadcast)».",
    caps: ["noise", "echo"],
    stages: ["pre"],
    defaultStage: "pre",
    deviceRe: /nvidia\s*broadcast|rtx\s*voice/i,
  },
  {
    id: "krisp",
    name: "Krisp",
    emoji: "🔇",
    hint: "Шумоподавление. Создаёт виртуальный микрофон «Krisp Microphone».",
    caps: ["noise", "echo"],
    stages: ["pre"],
    defaultStage: "pre",
    deviceRe: /krisp/i,
  },
  {
    id: "denoise",
    name: "Другой шумодав (NoiseTorch, RNNoise…)",
    emoji: "🧹",
    hint: "Любая программа, которая убирает шум до приложения.",
    caps: ["noise"],
    stages: ["pre"],
    defaultStage: "pre",
    // «Noise Cancelling Microphone» — обычное название железа, а не программы: само по себе «noise cancel» не признак
    deviceRe: /noisetorch|rnnoise|nvafx|clean\s*mic|noise[\s-]*(cancell?(ing|ation|ed)|suppress(ion|ed|ing)?)\s+(source|virtual)/i,
  },
  {
    id: "voicemeeter",
    name: "VoiceMeeter",
    emoji: "🎚️",
    hint: "Микшер с эквалайзером, гейтом и компрессором. Подходит и до, и после приложения.",
    caps: ["eq", "gate", "noise"],
    stages: ["pre", "post"],
    defaultStage: "pre",
    deviceRe: /voicemeeter.*\b(out|output|aux)\b/i,
  },
  {
    id: "mixer",
    name: "Микшер (Wave Link, Sonar, GoXLR)",
    emoji: "🎛️",
    hint: "Программные и аппаратные микшеры с обработкой микрофона. Создают свой виртуальный микрофон.",
    caps: ["eq", "gate"],
    stages: ["pre", "post"],
    defaultStage: "pre",
    // только виртуальные устройства микшеров: обычные микрофоны и гарнитуры Elgato (Wave:3) и SteelSeries (Arctis) — не «обработка»
    deviceRe: /wave\s*link|elgato\s*virtual|sonar|goxlr|streamlabs\s*(mic|audio)/i,
  },
  {
    id: "driver",
    // читается при показе: в macOS и Linux «Windows» в названии и описании была бы неправдой
    get name() {
      return `Эффекты драйвера / ${osName()}`;
    },
    emoji: "🔧",
    get hint() {
      return hostOs() === "windows"
        ? "Realtek / Waves MaxxAudio, «Улучшения» и «Улучшение речи» Windows — часто включают своё шумоподавление и АРУ."
        : "Обработка микрофона драйвером или самой системой — часто включает своё шумоподавление и АРУ.";
    },
    caps: ["noise", "agc", "echo"],
    stages: ["pre"],
    defaultStage: "pre",
  },
  {
    id: "other",
    name: "Другая программа",
    emoji: "🧩",
    hint: "Любая обработка, о которой приложению стоит знать. Настройки приложения она не меняет.",
    caps: [],
    stages: ["pre", "post"],
    defaultStage: "pre",
  },
];

export const PROCESSOR_IDS = PROCESSORS.map((p) => p.id) as ProcessorId[];

export function getProcessor(id: ProcessorId): ProcessorInfo {
  return PROCESSORS.find((p) => p.id === id) ?? PROCESSORS[PROCESSORS.length - 1];
}

export function isProcessorId(v: unknown): v is ProcessorId {
  return typeof v === "string" && (PROCESSOR_IDS as string[]).includes(v);
}

export interface ExternalEntry {
  id: ProcessorId;
  stage: Stage;
}

export type MergedEntry = ExternalEntry & { auto: boolean };

/** Программа, которая создаёт «обработанный» микрофон, определяется по названию устройства записи. */
export function detectProcessor(label: string): ProcessorInfo | undefined {
  const l = String(label ?? "");
  if (!l) return undefined;
  return PROCESSORS.find((p) => p.deviceRe?.test(l));
}

/** Это микрофон, который программа уже обработала (а не «сырой» и не кабель). */
export function isProcessedSourceLabel(label: string): boolean {
  return !!detectProcessor(label);
}

/** Очистка списка из localStorage: неизвестные id, дубли, неверные положения. */
export function sanitizeExternal(raw: unknown): ExternalEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ExternalEntry[] = [];
  for (const r of raw.slice(0, 32)) {
    if (typeof r !== "object" || r === null) continue;
    const id = (r as { id?: unknown }).id;
    if (!isProcessorId(id) || out.some((e) => e.id === id)) continue;
    const info = getProcessor(id);
    const st = (r as { stage?: unknown }).stage;
    const stage: Stage = (st === "pre" || st === "post") && info.stages.includes(st) ? st : info.defaultStage;
    out.push({ id, stage });
  }
  return out;
}

/**
 * Итоговый список: то, что отметил пользователь, плюс найденное автоматически по названию микрофона
 * (автоматически найденное всегда стоит «до» приложения).
 */
export function mergeExternal(manual: readonly ExternalEntry[], detected?: ProcessorInfo): MergedEntry[] {
  const list: MergedEntry[] = manual.map((e) => ({ ...e, auto: false }));
  if (detected) {
    const i = list.findIndex((e) => e.id === detected.id);
    const auto: MergedEntry = { id: detected.id, stage: "pre", auto: true };
    if (i >= 0) list[i] = auto;
    else list.push(auto);
  }
  return list;
}

/** Что уже делают внешние программы. */
export function externalCaps(entries: readonly ExternalEntry[], stage?: Stage): Set<Capability> {
  const set = new Set<Capability>();
  for (const e of entries) {
    if (stage && e.stage !== stage) continue;
    for (const c of getProcessor(e.id).caps) set.add(c);
  }
  return set;
}

export interface NoiseDecision {
  /** Что реально передаётся браузеру (getUserMedia). */
  effective: boolean;
  /** Пользователь включил, но внешняя программа уже делает то же самое — отключено, чтобы не обрабатывать дважды. */
  suppressedByExternal: boolean;
  /** Кто именно подавляет шум. */
  by: string[];
}

/**
 * Шумоподавление браузера не включается, если шумы уже убирает внешняя программа (двойная обработка портит голос).
 * Учитываются только программы «до» приложения: стоящая «после» (на CABLE Output) сырой микрофон не видит,
 * поэтому фильтр браузера ей не дублирует.
 */
export function decideNoiseSuppression(userWants: boolean, entries: readonly ExternalEntry[]): NoiseDecision {
  const by = entries
    .filter((e) => e.stage === "pre" && getProcessor(e.id).caps.includes("noise"))
    .map((e) => getProcessor(e.id).name);
  const external = by.length > 0;
  return { effective: userWants && !external, suppressedByExternal: userWants && external, by };
}

/** Предупреждения о возможной двойной обработке. */
export function processingWarnings(entries: readonly ExternalEntry[], opts: { micGainDb: number; clickGate?: boolean }): string[] {
  const w: string[] = [];
  const names = (cap: Capability) => entries.filter((e) => getProcessor(e.id).caps.includes(cap)).map((e) => getProcessor(e.id).name);
  const noisy = names("noise");
  if (noisy.length > 1) {
    w.push(`Шумы подавляют сразу несколько программ (${noisy.join(", ")}) — голос может звучать «в бочке». Оставьте одну.`);
  }
  const agc = names("agc");
  if (agc.length > 0 && opts.micGainDb > 6) {
    w.push(`Автоусиление может быть включено во внешней обработке (${agc.join(", ")}), а усиление микрофона в приложении +${ruNumber(opts.micGainDb, 1)} дБ — тогда уровень будет «качаться» и клиппировать.`);
  }
  const eq = names("eq");
  if (eq.length > 1) {
    w.push(`Тембр правят сразу несколько программ (${eq.join(", ")}) — следите, чтобы эквалайзеры не усиливали одни и те же частоты.`);
  }
  if (opts.clickGate) {
    const pre = entries.filter((e) => e.stage === "pre");
    const denoisers = pre.filter((e) => getProcessor(e.id).caps.includes("noise") && e.id !== "driver").map((e) => getProcessor(e.id).name);
    if (denoisers.length > 0) {
      w.push(`${denoisers.join(", ")} уже подавляет шум (часто и стук клавиш) до приложения — подавитель щелчков поверх может быть лишним. Если оставляете оба, запишите образцы клавиатуры и мыши при включённом шумодаве: он меняет звук удара.`);
    }
    const agcPre = pre.filter((e) => getProcessor(e.id).caps.includes("agc")).map((e) => getProcessor(e.id).name);
    if (agcPre.length > 0) {
      w.push(`Автоусиление (${agcPre.join(", ")}), если оно включено, подтягивает тишину после каждого щелчка и меняет его форму — подавитель щелчков хуже узнаёт удары. Отключите АРУ в драйвере или в ${osName()}.`);
    }
  }
  return w;
}

/** Обработка «до» прямо на устройстве (не отдельный виртуальный микрофон) может быть обойдена raw-захватом Chromium. */
export function isDeviceLevelPre(e: ExternalEntry): boolean {
  return e.stage === "pre" && (e.id === "apo" || e.id === "driver");
}

/**
 * Найти среди устройств записи «возврат» виртуального кабеля — то, что слышат Discord/OBS после обработки.
 * Алиасы «Default - …» никогда не выбираются: они могут указывать на сам микрофон. Предпочитается «CABLE Output».
 */
export function findPostCapture<T extends { label: string; deviceId?: string }>(inputs: readonly T[], sinkLabel = ""): T | undefined {
  // пара к тому кабелю, в который реально идёт голос: иначе при VoiceMeeter предлагался бы молчащий «CABLE Output»
  const paired = pairedMicName(sinkLabel).toLowerCase();
  if (paired && isVirtualLabel(sinkLabel)) {
    const exact = inputs.find((d) => !isAliasLike(d) && cleanLabel(d.label).toLowerCase() === paired);
    if (exact) return exact;
  }
  const score = (d: T) => {
    const l = d.label ?? "";
    let s = 0;
    if (/cable output/i.test(l)) s += 10;
    else if (/voicemeeter.*\bout/i.test(l)) s += 6;
    else if (/vb-audio/i.test(l)) s += 2;
    else return -1;
    if (/cable-[a-z]/i.test(l)) s -= 1; // «CABLE-A/B» — дополнительные кабели, основной стоит первым
    return s;
  };
  let best: T | undefined;
  let bestScore = -1;
  for (const d of inputs) {
    if (isAliasLike(d)) continue;
    const sc = score(d);
    if (sc > bestScore) { best = d; bestScore = sc; }
  }
  return best;
}

export interface ProcessingVerdict {
  state: "silent" | "waiting" | "unchanged" | "level" | "nosignal";
  text: string;
  /** Разница уровней «после» − «выход приложения», дБ (если измерена). */
  deltaDb?: number;
}

/**
 * Оценка по разнице энергий «выход приложения → CABLE Input» и «CABLE Output после обработки».
 * outDb / postDb — долгосрочные уровни в дБFS (или -Infinity, если тишина).
 */
export function processingVerdict(outDb: number, postDb: number, sinkLabel = ""): ProcessingVerdict {
  if (!Number.isFinite(outDb) || outDb < -55) {
    return { state: "silent", text: "Говорите в микрофон — нужен сигнал для измерения" };
  }
  if (!Number.isFinite(postDb) || postDb < -80) {
    const g = cableGuide();
    const sink = isVirtualLabel(sinkLabel) ? cleanLabel(sinkLabel) : g.sink;
    const mic = cableMicName(sinkLabel);
    const pair = sink === mic ? `«${mic}»` : `${sink} ⇒ ${mic}`;
    return { state: "nosignal", text: `В кабеле тишина: выберите устройство «после» — пару к виртуальному микрофону (${pair})` };
  }
  const delta = postDb - outDb;
  if (Math.abs(delta) < 0.7) {
    return { state: "unchanged", text: "После кабеля сигнал не изменился: внешняя обработка там не включена или не влияет на уровень", deltaDb: delta };
  }
  return {
    // по одному уровню обработку от регулятора громкости не отличить — не утверждаем того, чего не измеряли
    state: "level",
    text: `Уровень после кабеля отличается на ${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(1).replace(".", ",")} дБ. Это может быть внешняя обработка или обычная громкость устройства в ${osName()}.`,
    deltaDb: delta,
  };
}

/** Замеры идут раз в 100 мс: окно сравнения — 8 с, вывод делается не раньше, чем в нём накопится 3 с голоса. */
export const COMPARE_WINDOW_TICKS = 80;
export const COMPARE_MIN_VOICE_TICKS = 30;
/** Ниже этого уровня выхода замер не считается голосом. */
const VOICE_FLOOR_ENERGY = Math.pow(10, -55 / 10);

/**
 * Сравнение уровней «выход приложения» и «после кабеля» по общему окну.
 *
 * Сигнал «после кабеля» отстаёт (буферы кабеля и второго захвата). Два экспоненциальных средних в начале речи из-за этого
 * расходились на 1–3 дБ, и разница показывалась без всякой внешней обработки. Здесь обе суммы берутся по одним и тем же
 * замерам, а вывод делается только по достаточному количеству голоса — вклад отставания на краях окна мал.
 */
export function createLevelComparer() {
  const ring: { out: number; post: number }[] = [];
  return {
    reset() {
      ring.length = 0;
    },
    /** `out` и `post` — RMS 0..1. */
    push(out: number, post: number) {
      ring.push({ out: out * out, post: post * post });
      if (ring.length > COMPARE_WINDOW_TICKS) ring.shift();
    },
    verdict(sinkLabel = ""): ProcessingVerdict {
      let out = 0;
      let post = 0;
      let voice = 0;
      for (const t of ring) {
        out += t.out;
        post += t.post;
        if (t.out >= VOICE_FLOOR_ENERGY) voice++;
      }
      if (voice === 0) return processingVerdict(-Infinity, -Infinity);
      if (voice < COMPARE_MIN_VOICE_TICKS) return { state: "waiting", text: "Измеряю — говорите ещё несколько секунд" };
      // общий делитель не меняет разницу, но паузы в речи не превращают её в «тишину»
      const db = (e: number) => (e > 0 ? 10 * Math.log10(e / voice) : -Infinity);
      return processingVerdict(db(out), db(post), sinkLabel);
    },
  };
}
