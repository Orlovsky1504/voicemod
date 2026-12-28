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
import { cableGuide, hostOs } from "@/utils/platform";
import { ALIAS_PREFIX_RE, isAliasLike } from "./deviceAlias";

export interface DeviceLike {
  deviceId: string;
  label: string;
}

/**
 * Только названия виртуальных устройств. Одного слова «cable» мало: колонки и звуковые карты «… USB Audio Cable»,
 * «Cable Matters …» — обычное железо, и голос в них не должен считаться ушедшим «в кабель».
 */
const VIRTUAL_RE =
  /\bcable(-[a-z])?\s+(input|output|in\s+\d+)|vb-?audio|vb-?cable|hi-?fi\s*cable|voicemeeter|\bvac\b|virtual\s+(audio|cable|mic)|blackhole|loopback|soundflower/i;

/**
 * Конец воспроизведения VB-CABLE: «CABLE Input» или 16-канальный «CABLE In 16 Ch» того же драйвера (есть в Pack46).
 * Это два входа одного кабеля — звук из обоих выходит в «CABLE Output». Hi-Fi Cable — другой драйвер.
 */
const VB_PLAYBACK_RE = /(?<!hi-?fi\s*)\bcable(-[a-z])?\s+(?:input\b|in\s+\d+\s*ch\b)/i;

/** Какому кабелю VB-CABLE принадлежит устройство воспроизведения («» — это не он). */
function vbCableKey(label: string): string {
  const m = VB_PLAYBACK_RE.exec(String(label ?? ""));
  return m ? `cable${(m[1] ?? "").toLowerCase()}` : "";
}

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

/**
 * «Virtual Audio» в названии есть и у устройств, которые кабелем не являются: всё, что в них уходит, ни одна программа
 * не получит микрофоном. NVIDIA Virtual Audio (ставится с драйвером видеокарты), Oculus / Meta Quest (там это ещё и
 * настоящий микрофон шлема), игровые и чат-каналы SteelSeries Sonar. Без VB-CABLE они принимались за кабель, и
 * приложение писало «голос идёт в Discord», хотя туда не доходило ничего.
 */
const NOT_A_CABLE_RE = /nvidia\s+virtual\s+audio|oculus\s+virtual\s+audio|steelseries\s+sonar/i;
/** Официальный Voicemod: его выход — не кабель, а его «микрофон» брать источником по-прежнему нельзя (двойная обработка). */
const VOICEMOD_RE = /voicemod\s+virtual/i;

/** Похоже ли устройство на виртуальный кабель (по названию). */
export function isVirtualLabel(label: string): boolean {
  const l = String(label ?? "");
  if (NOT_A_CABLE_RE.test(l)) return false;
  if (VOICEMOD_RE.test(l) && !/микрофон|microphone|\bmic\b/i.test(l)) return false;
  return VIRTUAL_RE.test(l);
}

/**
 * Имя устройства для Windows-части. Она ищет устройства по названию, поэтому для второго и следующих одноимённых
 * (два одинаковых USB-микрофона) добавляется номер: «Название|vm-nth=1» (разбирает `split_nth` в native_mic.rs).
 * `devices` — полный список одного вида (только входы или только выходы) в порядке браузера.
 */
export function nativeDeviceName(devices: readonly (DeviceLike & { groupId?: string })[], id: string): string {
  let target = devices.find((d) => d.deviceId === id);
  if (!target) return "";
  const key = (d: DeviceLike) => cleanLabel(d.label).toLowerCase();
  const real = devices.filter((d) => !isAliasDevice(d));
  if (isAliasDevice(target)) {
    // «Default - …» указывает на конкретное устройство — находим его по группе, иначе взяли бы первое из одноимённых
    const alias = target;
    target = real.find((d) => !!alias.groupId && d.groupId === alias.groupId && key(d) === key(alias)) ?? alias;
  }
  const nth = real.filter((d) => key(d) === key(target!)).findIndex((d) => d.deviceId === target!.deviceId);
  return cleanLabel(target.label) + (nth > 0 ? `|vm-nth=${nth}` : "");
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
// Одно слово «микшер» — не признак: так называют и настоящие микрофоны («Микрофон (USB-микшер)»). Записью динамиков
// считаются «стерео микшер», «микшер воспроизведения» и вход, который называется просто «Микшер» (возможно, с картой Realtek).
const SPEAKER_STRONG_RE =
  /stereo[\s-]*mix|стерео[\s-]*микшер|микшер\s+(стерео|воспроизвед)|^\s*микшер\s*(\((realtek|high definition)[^)]*\))?\s*$|what\s*u\s*hear|what\s*you\s*hear|wave\s*out|loop-?back|monitor of|смешанн|mixage\s*stéréo|mezcla\s*est[eé]reo/i;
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
  // другое устройство того же кабеля («CABLE In 16 Ch» рядом с «CABLE Input») — тоже попадает в Discord
  const cable = vbCableKey(virt.label);
  if (cable && cable === vbCableKey(target.label)) return true;
  // алиасы указывают на реальное устройство: сравниваем его группу и название (алиасом может быть любая из двух сторон)
  if (isAliasDevice(target) || isAliasDevice(virt)) {
    if (target.groupId && virt.groupId && target.groupId === virt.groupId) return true;
    const a = cleanLabel(target.label).toLowerCase();
    return !!a && a === cleanLabel(virt.label).toLowerCase();
  }
  return false;
}

/**
 * Куда на самом деле уходит голос, когда id пуст: это системный выход по умолчанию. Если он сам является виртуальным
 * кабелем (установщик VB-CABLE нередко назначает его таким), для проверок петли это устройство «default».
 */
export function sinkRef(sinkId: string, sinkLabel: string): string {
  return sinkId || (isVirtualLabel(sinkLabel) ? "default" : "");
}

/**
 * Голос идёт не в кабель (тест или динамики), а прослушивание — в кабель: тогда Discord всё равно услышит,
 * хотя интерфейс обещает обратное. `sinkLabel` — устройство основного выхода (в тесте пусто).
 */
export function monitorLeaksToCable(monitorId: string, sinkLabel: string, outputs: readonly DeviceLike[]): boolean {
  if (isVirtualLabel(sinkLabel)) return false;
  const target = outputs.find((d) => d.deviceId === (monitorId || "default"));
  return !!target && isVirtualLabel(target.label);
}

export const MONITOR_LEAK_MESSAGE =
  "Прослушивание направлено в виртуальный кабель — вас услышали бы в Discord / OBS. Выберите наушники — мониторинг отключён.";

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
  // у «CABLE In 16 Ch» нет одноимённой записи: его звук выходит в обычный «CABLE Output»
  if (vbCableKey(name)) return name.replace(/\b(?:input\b|in\s+\d+\s*ch\b)/i, "Output");
  if (/\binput\b/i.test(name)) return name.replace(/\binput\b/i, "Output");
  if (/\bвход\b/i.test(name)) return name.replace(/\bвход\b/i, "выход");
  return name;
}

/** Что выбирать микрофоном при данном выходе: пара найденного кабеля, иначе — обычное название для этой системы. */
export function cableMicName(sinkLabel = ""): string {
  return (isVirtualLabel(sinkLabel) && pairedMicName(sinkLabel)) || cableGuide().mic;
}

export type VirtualMicProblem = "no-virtual" | "not-selected" | "loop" | "speaker";

export const VIRTUAL_MIC_MESSAGES: Record<VirtualMicProblem, string> = {
  "no-virtual":
    "Виртуальный микрофон не найден. Установите виртуальный аудиокабель — в Windows-приложении он встроен и ставится из окна «Создать виртуальный микрофон», иначе скачайте VB-CABLE: vb-audio.com/Cable. Затем нажмите «Запустить» — перезапускать программу не нужно (если устройство так и не появилось, перезагрузите компьютер). Либо отключите режим «Только через виртуальный микрофон».",
  "not-selected":
    "Не выбрано устройство виртуального микрофона. Выберите «CABLE Input» в карточке «Виртуальный микрофон».",
  loop:
    "Выбранный микрофон — это сам виртуальный кабель (CABLE Output) или выход той же программы, в которую приложение отдаёт голос: получилась бы петля. Выберите физический микрофон или микрофон другой программы.",
  speaker:
    "Выбранный вход записывает звук динамиков («Стерео микшер» / loopback), а не микрофон, и другого микрофона не найдено. Подключите микрофон или выберите его в разделе «Маршрут» → «Устройство записи».",
};

/** Текст ошибки для системы пользователя: в macOS и Linux нет ни VB-CABLE, ни «CABLE Input». */
export function virtualMicMessage(problem: VirtualMicProblem, cable = ""): string {
  // кабель уже найден, но не выбран: называем именно его, а не «CABLE Input», которого в системе может не быть
  if (problem === "not-selected" && cable) return `Не выбрано устройство виртуального микрофона. Выберите «${cable}» в карточке «Виртуальный микрофон».`;
  if (hostOs() === "windows") return VIRTUAL_MIC_MESSAGES[problem];
  const g = cableGuide();
  if (problem === "no-virtual")
    return `Виртуальный микрофон не найден. Установите ${g.name}${g.url ? ` (${g.url.replace(/^https:\/\//, "")})` : ""} и нажмите «Запустить» (если устройство не появилось, перезагрузите компьютер). Либо отключите режим «Только через виртуальный микрофон».`;
  if (problem === "not-selected") return `Не выбрано устройство виртуального микрофона. Выберите «${g.sink}» в карточке «Виртуальный микрофон».`;
  if (problem === "loop") return VIRTUAL_MIC_MESSAGES.loop.replace("CABLE Output", g.mic);
  return "Выбранный вход записывает звук динамиков (loopback / monitor), а не микрофон, и другого микрофона не найдено. Подключите микрофон или выберите его в разделе «Маршрут» → «Устройство записи».";
}

/** Ошибка маршрутизации виртуального микрофона — текст можно показывать пользователю как есть. */
export class VirtualMicError extends Error {
  readonly problem: VirtualMicProblem;
  constructor(problem: VirtualMicProblem, cable = "") {
    super(virtualMicMessage(problem, cable));
    this.name = "VirtualMicError";
    this.problem = problem;
  }
}

function routeProblem(outputs: readonly DeviceLike[]): VirtualMicError {
  const sink = findVirtualSink(outputs);
  return sink ? new VirtualMicError("not-selected", cleanLabel(sink.label)) : new VirtualMicError("no-virtual");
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
    throw routeProblem(outputs);
  }
  if (outputs.length > 0 && !outputs.some((d) => d.deviceId === id)) {
    throw new VirtualMicError("no-virtual");
  }
  // выбраны обычные динамики/наушники: раньше такой запуск проходил, а интерфейс писал «голос идёт в кабель»
  const label = outputs.find((d) => d.deviceId === id)?.label ?? "";
  if (label && !isVirtualLabel(label)) {
    throw routeProblem(outputs);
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
    // приоритет VB-CABLE — только для самого VB-CABLE: к VoiceMeeter Input «CABLE Output» не относится
    if (/cable output/i.test(d.label) && (!sinkLabel || /cable/i.test(sinkLabel))) s += 10;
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

/**
 * Что делать мастеру «Создать виртуальный микрофон» при текущем списке устройств.
 * `preferredId` — кабель, который пользователь уже выбрал: мастер («показать настройки») не должен молча менять его
 * на основной CABLE Input и называть для Discord чужой микрофон.
 */
export function planVirtualMicSetup<T extends DeviceLike>(outputs: readonly T[], inputs: readonly T[], preferredId = ""): VirtualMicPlan<T> {
  if (!outputs.some((d) => d.label)) return { state: "no-labels" };
  const chosen = outputs.find((d) => d.deviceId === preferredId && isVirtualSink(d) && !isAliasDevice(d));
  const sink = chosen ?? findVirtualSink(outputs);
  if (!sink) return { state: "missing" };
  const source = findVirtualSource(inputs, sink.label);
  return { state: "ready", sink, source, micForApps: source ? cleanLabel(source.label) : pairedMicName(sink.label) };
}

/** Страница загрузки бесплатного виртуального кабеля. */
export const VIRTUAL_CABLE_URL = "https://vb-audio.com/Cable/";

const LOUDSPEAKER_RE = /speakers?\b|динамик|колонк/i;
const HEADPHONES_RE = /науш|гарнитур|head[\s-]?phone|head[\s-]?set|ear[\s-]?(?:phone|bud)|air\s?pods|\bbuds\b/i;

/**
 * Предупреждение, когда «Слушать свой голос» уходит в устройство, названное динамиками или колонками: микрофон услышит
 * сам себя — эхо или свист. Только по названию, поэтому с оговоркой: «Динамиками» Windows называет и выход, в который
 * воткнуты наушники. Пустая строка — предупреждать не о чем (или устройство неизвестно).
 */
export function monitorSpeakerHint(outputs: readonly DeviceLike[], monitorId: string): string {
  const label = cleanLabel(outputs.find((d) => d.deviceId === (monitorId || "default"))?.label ?? "");
  if (!LOUDSPEAKER_RE.test(label) || HEADPHONES_RE.test(label) || isVirtualLabel(label)) return "";
  return `Для прослушивания выбрано «${label}». Если это колонки, а не наушники, будет эхо или свист — выберите наушники или выключите прослушивание.`;
}
