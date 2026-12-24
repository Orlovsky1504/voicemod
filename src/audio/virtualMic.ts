// Виртуальный микрофон.
//
// Приложение само не создаёт аудио-устройство (для этого нужен драйвер ядра Windows), поэтому
// «виртуальный микрофон» — это пара устройств виртуального аудиокабеля (VB-CABLE, Hi-Fi Cable,
// VoiceMeeter, VAC, BlackHole…):
//
//   физический микрофон ──► Voicemod Studio (эффекты) ──► CABLE Input (воспроизведение)
//                                                              │
//                      Discord / OBS / игра ◄── CABLE Output (запись = «виртуальный микрофон»)
//
// Здесь — чистые функции для распознавания этих устройств по названию (без доступа к Web Audio),
// чтобы их можно было покрыть тестами.

import { isProcessedSourceLabel } from "./external";
import { ALIAS_PREFIX_RE, isAliasLike } from "./deviceAlias";

export interface DeviceLike {
  deviceId: string;
  label: string;
}

// Раньше здесь стояло голое «cable»: «Колонки (Cable Matters USB Audio)», «Headphones (USB-C Cable Audio)» принимались за
// виртуальный кабель, и голос «в кабель» на деле шёл в них. Теперь «cable» считается только в названиях самих кабелей:
// «CABLE Input/Output», «CABLE In 16ch», «CABLE-A Input», «Hi-Fi Cable», «VB-Cable», «Virtual Cable», «Virtual Audio Cable».
const VIRTUAL_RE = new RegExp(
  [
    "\\bcable[\\s-]*(?:in|out|input|output)\\b", // CABLE Input, CABLE Output, CABLE In 16ch
    "\\bcable[\\s-]+[a-d]\\b", // CABLE-A / CABLE B Input
    "hi-?fi\\s+cable",
    "vb-?\\s?cable",
    "virtual\\s+(?:audio\\s+)?cable",
    "vb-audio",
    "voicemeeter",
    "\\bvac\\b",
    "virtual audio",
    "virtual mic",
    "blackhole",
    "loopback",
    "soundflower",
  ].join("|"),
  "i"
);

/** Название без префикса «Default - » и без хвоста «(046d:0825)». */
export function cleanLabel(label: string): string {
  return String(label ?? "")
    .replace(ALIAS_PREFIX_RE, "")
    .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, "")
    .trim();
}

export function isAliasDevice(d: DeviceLike): boolean {
  return isAliasLike(d);
}

/** Разделитель, после которого идёт порядковый номер среди одноимённых устройств (тот же, что `OCCURRENCE_SEP` в оболочке). */
export const OCCURRENCE_SEP = "\u0001";

/**
 * Название устройства для оболочки Windows, которая ищет его по имени. Если одноимённых несколько (два одинаковых USB-микрофона),
 * к названию добавляется порядковый номер среди них — раньше оболочка всегда брала первое. Алиасы («Default - …») —
 * это «устройство по умолчанию», их порядок не учитывается. Пусто — устройство не найдено или без названия.
 */
export function deviceRef(list: readonly DeviceLike[], id: string): string {
  const dev = list.find((d) => d.deviceId === id);
  const name = dev ? cleanLabel(dev.label) : "";
  if (!dev || !name) return "";
  if (isAliasDevice(dev)) return name;
  const same = list.filter((d) => !isAliasDevice(d) && cleanLabel(d.label).toLowerCase() === name.toLowerCase());
  const nth = same.findIndex((d) => d.deviceId === id);
  return nth > 0 ? `${name}${OCCURRENCE_SEP}${nth}` : name;
}

/** Похоже ли устройство на виртуальный кабель (по названию). */
export function isVirtualLabel(label: string): boolean {
  return VIRTUAL_RE.test(String(label ?? ""));
}

/** Виртуальное устройство воспроизведения («CABLE Input») — сюда приложение отдаёт голос. */
export function isVirtualSink(d: DeviceLike): boolean {
  return isVirtualLabel(d.label);
}

/** Виртуальное устройство записи («CABLE Output») — брать его микрофоном нельзя (петля). */
export function isVirtualSource(d: DeviceLike): boolean {
  return isVirtualLabel(d.label);
}

/**
 * Вход, который записывает не микрофон, а звук динамиков: «Стерео микшер» / «Stereo Mix», «What U Hear»,
 * «Wave Out Mix», loopback, «Speakers/Динамики» в названии входа. Если взять такой вход «микрофоном»,
 * приложение будет обрабатывать звук колонок вместо голоса.
 */
const SPEAKER_STRONG_RE =
  /stereo\s*mix|стерео\s*микшер|what\s*u\s*hear|what\s*you\s*hear|wave\s*out|loop-?back|monitor of|смешанн|mixage\s*stéréo|mezcla\s*est[eé]reo|stereo-?mix/i;
/** «Speakers / Динамики / Колонки» без слова «микрофон»: запись динамиков. Если слово «микрофон» есть («Conference Speaker Mic»), это настоящий микрофон. */
const SPEAKER_WEAK_RE = /speakers?\b|динамик|колонк/i;

export function isSpeakerCaptureLabel(label: string): boolean {
  const l = String(label ?? "");
  return SPEAKER_STRONG_RE.test(l) || (SPEAKER_WEAK_RE.test(l) && !/микрофон|microphone|\bmic\b/i.test(l));
}

/**
 * Не подходит на роль микрофона: виртуальный кабель (петля) или запись звука динамиков.
 * Исключение — «обработанные» микрофоны сторонних программ (NVIDIA Broadcast, Krisp, выходы VoiceMeeter,
 * Wave Link, Sonar…): это законный источник уже обработанного голоса, а не петля.
 */
export function isUnsuitableMicLabel(label: string): boolean {
  if (isSpeakerCaptureLabel(label) && !isProcessedSourceLabel(label)) return true;
  return isVirtualLabel(label) && !isProcessedSourceLabel(label);
}

const FAMILIES = [/voicemeeter/i, /wave\s*link|elgato/i, /sonar|steelseries/i, /goxlr/i, /\bcable\b|vb-audio\s*(hi-?fi|virtual\s*cable)/i];

/**
 * Петля: обработанный виртуальный микрофон (например, «VoiceMeeter Output») и виртуальный микрофон приложения
 * (например, «VoiceMeeter Input») принадлежат одной программе — звук пошёл бы по кругу.
 */
export function wouldLoop(micLabel: string, sinkLabel: string): boolean {
  if (!isVirtualLabel(micLabel) || !sinkLabel) return false;
  return FAMILIES.some((re) => re.test(micLabel) && re.test(sinkLabel));
}

const MIC_WORD_RE = /микрофон|microphone|\bmic\b|headset|гарнитур|webcam|камер|array|usb audio/i;

/** Насколько название похоже на настоящий микрофон (для автоматического выбора). */
export function micScore(d: DeviceLike): number {
  let s = 0;
  if (MIC_WORD_RE.test(d.label ?? "")) s += 10;
  if (!isAliasDevice(d)) s += 2;
  return s;
}

/**
 * Лучший кандидат на роль виртуального микрофона среди устройств воспроизведения.
 * Приоритет: «CABLE Input» (VB-CABLE) → другие кабели; реальные устройства предпочитаются
 * псевдо-записям «Default - …».
 */
export function findVirtualSink<T extends DeviceLike>(outputs: readonly T[]): T | undefined {
  const cands = outputs.filter(isVirtualSink);
  if (!cands.length) return undefined;
  const score = (d: T) => {
    const l = d.label;
    let s = 0;
    if (/cable input/i.test(l)) s += 10;
    if (/vb-audio/i.test(l)) s += 3;
    if (!isAliasDevice(d)) s += 5;
    // «CABLE-A/B» — дополнительные кабели, основной стоит первым
    if (/cable-[a-z]/i.test(l)) s -= 2;
    return s;
  };
  return [...cands].sort((a, b) => score(b) - score(a))[0];
}

/**
 * Прослушивание направлено в тот же виртуальный кабель, в который уходит голос? Тогда ваш голос в «наушниках»
 * превращается в петлю: его слышит Discord. Учитывается и «Default - …», если системный выход по умолчанию — сам кабель.
 * `monitorId` пустой — «устройство по умолчанию».
 */
export function monitorHitsVirtualMic(
  monitorId: string,
  virtualMicId: string,
  outputs: readonly (DeviceLike & { groupId?: string })[]
): boolean {
  if (!virtualMicId) return false;
  const virt = outputs.find((d) => d.deviceId === virtualMicId);
  const target = monitorId ? outputs.find((d) => d.deviceId === monitorId) : outputs.find((d) => d.deviceId === "default");
  if (monitorId && monitorId === virtualMicId) return true;
  if (!virt || !target) return false;
  if (target.deviceId === virt.deviceId) return true;
  // алиасы указывают на реальное устройство: сравниваем его группу и название
  if (isAliasDevice(target) && !isAliasDevice(virt)) {
    if (target.groupId && virt.groupId && target.groupId === virt.groupId) return true;
    const a = cleanLabel(target.label).toLowerCase();
    return !!a && a === cleanLabel(virt.label).toLowerCase();
  }
  return false;
}

/** Физические микрофоны: без виртуальных кабелей и без «Стерео микшера» (записи динамиков). */
export function physicalInputs<T extends DeviceLike>(inputs: readonly T[]): T[] {
  return inputs.filter((d) => !isUnsuitableMicLabel(d.label));
}

/**
 * Лучший реальный микрофон (когда «по умолчанию» указывает на кабель или на запись динамиков).
 * Предпочитаются устройства с «Микрофон / Microphone / Headset» в названии, затем — любые не-алиасы.
 */
export function firstPhysicalInput<T extends DeviceLike>(inputs: readonly T[]): T | undefined {
  const phys = physicalInputs(inputs);
  let best: T | undefined;
  let bestScore = -1;
  for (const d of phys) {
    const sc = micScore(d);
    if (sc > bestScore) { best = d; bestScore = sc; }
  }
  return best;
}

/** Как называется парное устройство записи — то, что нужно выбрать микрофоном в Discord/OBS. */
export function pairedMicName(sinkLabel: string): string {
  const name = cleanLabel(sinkLabel);
  if (!name) return "";
  if (/\binput\b/i.test(name)) return name.replace(/\binput\b/i, "Output");
  if (/\bвход\b/i.test(name)) return name.replace(/\bвход\b/i, "выход");
  return name;
}

export type VirtualMicProblem = "no-virtual" | "not-selected" | "loop" | "speaker";

export const VIRTUAL_MIC_MESSAGES: Record<VirtualMicProblem, string> = {
  "no-virtual":
    "Виртуальный микрофон не найден. Установите виртуальный аудиокабель — в Windows-приложении это один клик в окне «Создать виртуальный микрофон» (VB-CABLE встроен), иначе скачайте VB-CABLE: vb-audio.com/Cable. Затем перезапустите приложение и нажмите «Запустить». Либо отключите режим «Только через виртуальный микрофон».",
  "not-selected":
    "Не выбрано устройство виртуального микрофона. Выберите «CABLE Input» в карточке «Виртуальный микрофон».",
  loop:
    "Выбранный микрофон — это сам виртуальный кабель (CABLE Output) или выход той же программы, в которую приложение отдаёт голос: получилась бы петля. Выберите физический микрофон или микрофон другой программы.",
  speaker:
    "Выбранный вход записывает звук динамиков («Стерео микшер» / loopback), а не микрофон, и другого микрофона не найдено. Подключите микрофон или выберите его в разделе «Маршрут» → «Устройство записи».",
};

/** Ошибка маршрутизации виртуального микрофона — текст можно показывать пользователю как есть. */
export class VirtualMicError extends Error {
  readonly problem: VirtualMicProblem;
  constructor(problem: VirtualMicProblem) {
    super(VIRTUAL_MIC_MESSAGES[problem]);
    this.name = "VirtualMicError";
    this.problem = problem;
  }
}

/**
 * Предстартовая проверка маршрута: в строгом режиме голос обязан уйти в конкретное виртуальное
 * устройство, а не в динамики «по умолчанию». Бросает VirtualMicError.
 * `outputs` — текущий список устройств воспроизведения (пустой — ещё нет прав/меток, проверку id пропускаем).
 */
export function assertVirtualRoute(
  opts: { virtualOnly: boolean; virtualMicId: string },
  outputs: readonly DeviceLike[]
): void {
  if (!opts.virtualOnly) return;
  const id = opts.virtualMicId;
  if (!id || id === "default" || id === "communications") {
    throw new VirtualMicError(findVirtualSink(outputs) ? "not-selected" : "no-virtual");
  }
  if (outputs.length > 0 && !outputs.some((d) => d.deviceId === id)) {
    throw new VirtualMicError("no-virtual");
  }
}

/**
 * Парное устройство записи для выбранного «CABLE Input» — то самое «виртуальное микрофонное» устройство
 * («CABLE Output»), которое нужно выбрать в Discord / OBS / игре.
 */
export function findVirtualSource<T extends DeviceLike>(inputs: readonly T[], sinkLabel = ""): T | undefined {
  const cands = inputs.filter(isVirtualSource);
  if (!cands.length) return undefined;
  const wanted = pairedMicName(sinkLabel).toLowerCase();
  const score = (d: T) => {
    const name = cleanLabel(d.label).toLowerCase();
    let s = 0;
    if (wanted && name === wanted) s += 20;
    if (/cable output/i.test(d.label)) s += 10;
    if (/\boutput\b|выход/i.test(d.label)) s += 3;
    if (!isAliasDevice(d)) s += 5;
    if (/cable-[a-z]/i.test(d.label) && !/cable-[a-z]/i.test(sinkLabel)) s -= 2;
    return s;
  };
  return [...cands].sort((a, b) => score(b) - score(a))[0];
}

export type VirtualMicPlan<T extends DeviceLike = DeviceLike> =
  /** Браузер ещё не выдал названия устройств (нет разрешения на микрофон). */
  | { state: "no-labels" }
  /** Виртуального кабеля нет — нужен драйвер. */
  | { state: "missing" }
  /** Кабель найден: можно настраивать маршрут. */
  | { state: "ready"; sink: T; source?: T; micForApps: string };

/** Что делать мастеру «Создать виртуальный микрофон» при текущем списке устройств. */
export function planVirtualMicSetup<T extends DeviceLike>(outputs: readonly T[], inputs: readonly T[]): VirtualMicPlan<T> {
  if (!outputs.some((d) => d.label)) return { state: "no-labels" };
  const sink = findVirtualSink(outputs);
  if (!sink) return { state: "missing" };
  const source = findVirtualSource(inputs, sink.label);
  return { state: "ready", sink, source, micForApps: source ? cleanLabel(source.label) : pairedMicName(sink.label) };
}

/** Страница загрузки бесплатного виртуального кабеля. */
export const VIRTUAL_CABLE_URL = "https://vb-audio.com/Cable/";
