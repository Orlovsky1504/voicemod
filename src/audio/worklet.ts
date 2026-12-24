// Код AudioWorklet-процессора. Загружается через Blob URL, поэтому сборка остаётся одним HTML-файлом.
// Алгоритм: питч-шифтер на двух плавающих линиях задержки с окном Ханна (time-domain granular).

export const WORKLET_NAME = "voicemod-pitch-shifter";
/** Источник звука, который приходит не из getUserMedia, а из Windows-оболочки (см. utils/nativeMic.ts). */
export const NATIVE_FEED_NAME = "voicemod-native-feed";
/**
 * Минимальный запас звука перед воспроизведением (мс). Приёмник сам увеличивает его (до NATIVE_FEED_MAX_PREBUFFER_MS),
 * если очередь опустела (окно подтормозило), и медленно возвращает обратно, пока всё стабильно.
 */
export const NATIVE_FEED_PREBUFFER_MS = 10;
/** Верхняя граница адаптивного запаса (мс). */
export const NATIVE_FEED_MAX_PREBUFFER_MS = 60;
/**
 * Нижняя граница адаптивного запаса (мс). Запас снижается сам, пока очередь за последнюю секунду ни разу не опускалась
 * ближе чем на NATIVE_FEED_HEADROOM_MS к опустошению; на «ровном» ПК он ниже стартовых 10 мс, на «рваном» остаётся выше.
 */
export const NATIVE_FEED_FLOOR_MS = 6;
/** Сколько мс звука должно оставаться в очереди в самый «глубокий» момент, чтобы запас можно было снижать дальше. */
export const NATIVE_FEED_HEADROOM_MS = 2;
/** После обрыва запас не снижается столько секунд — иначе на «рваном» ПК обрывы повторялись бы по кругу. */
export const NATIVE_FEED_HOLD_SEC = 30;
/** Обрыв «запоминается»: ниже уровня, на котором он случился (+2 мс), запас не опускается. Забывается по 1 мс за столько спокойных секунд. */
export const NATIVE_FEED_FORGET_SEC = 60;
/** Избыток очереди (мс), который не уходит целую секунду, отрезается сразу: подстройка скорости убирала бы его слишком долго. */
export const NATIVE_FEED_TRIM_MS = 15;
/** Как часто приёмник сообщает окну реальную глубину очереди (мс). */
export const NATIVE_FEED_STATS_MS = 250;

/**
 * Настройки приёмника под фактический период захвата (мс). При периоде 10 мс — прежние значения; при малом периоде
 * звук приходит чаще и мелкими порциями, поэтому и запас, и его нижняя граница, и прибавка после обрыва меньше.
 */
export function nativeFeedTuning(blockMs: number): { prebufferMs: number; floorMs: number; stepMs: number } {
  if (!(blockMs > 0) || blockMs >= 8) return { prebufferMs: NATIVE_FEED_PREBUFFER_MS, floorMs: NATIVE_FEED_FLOOR_MS, stepMs: 10 };
  return {
    prebufferMs: Math.min(NATIVE_FEED_PREBUFFER_MS, blockMs + 4),
    floorMs: Math.min(NATIVE_FEED_FLOOR_MS, blockMs + 1),
    stepMs: 4,
  };
}

/**
 * Порог, ниже которого питч-шифтер не нужен: при |ratio − 1| < PITCH_BYPASS_EPS звук идёт напрямую, без линии задержки.
 * Одно значение для процессора (WORKLET_SOURCE) и для индикатора задержки — иначе индикатор приписывал бы шифтеру ≈ 10 мс там,
 * где он уже выключен (сдвиг около 0,01 полутона).
 */
export const PITCH_BYPASS_EPS = 0.001;
/** Работает ли питч-шифтер (а значит, и его задержка) при данном сдвиге тона. */
export function pitchShifterActive(pitchSemitones: number): boolean {
  return Math.abs(Math.pow(2, pitchSemitones / 12) - 1) >= PITCH_BYPASS_EPS;
}

/**
 * Окно питч-шифтера (с). Средняя задержка шифтера ≈ половина окна.
 *
 * Раньше окно было фиксированным (20 мс, для сильного занижения 32 мс), то есть 10–16 мс задержки при ЛЮБОМ сдвиге.
 * Но задержка отвода меняется со скоростью |1 − ratio| отсчёта на отсчёт, поэтому «зерно» звука, которое слышно с одного отвода,
 * длится окно / |1 − ratio|. Для малых сдвигов зерно и так длинное, и окно можно сильно сократить, не ухудшая звук: достаточно,
 * чтобы зерно было ≈ 100 мс (в окне стенда: «Диктор −1,5», «SCP-049 −2», «Далек +1» — задержка 10 → ≈ 4–5 мс при том же качестве).
 * Для больших сдвигов действует верхняя граница (18 мс вверх, 28 мс при занижении ниже −5 полутонов): это на 1–2 мс короче
 * прежних 20/32 мс при небольшой потере чистоты (измерено на синтетическом голосе, см. CHANGELOG v1.14.0).
 */
export const PITCH_WINDOW_MIN_SEC = 0.008;
export const PITCH_WINDOW_MAX_UP_SEC = 0.018;
export const PITCH_WINDOW_MAX_DOWN_SEC = 0.028;
const PITCH_GRAIN_SEC = 0.1;
export function pitchWindowSec(pitchSemitones: number): number {
  const spread = Math.abs(Math.pow(2, pitchSemitones / 12) - 1);
  const cap = pitchSemitones < -5 ? PITCH_WINDOW_MAX_DOWN_SEC : PITCH_WINDOW_MAX_UP_SEC;
  return Math.min(cap, Math.max(PITCH_WINDOW_MIN_SEC, PITCH_GRAIN_SEC * spread));
}
/** Средняя задержка питч-шифтера (мс) при данном сдвиге тона. */
export function pitchLatencyMs(pitchSemitones: number): number {
  return (pitchWindowSec(pitchSemitones) * 1000) / 2;
}

export const WORKLET_SOURCE = /* js */ `
class PitchShifter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "ratio", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" },
      { name: "window", defaultValue: 0.02, minValue: 0.004, maxValue: 0.12, automationRate: "k-rate" },
    ];
  }
  constructor() {
    super();
    this.size = 1 << 15;
    this.mask = this.size - 1;
    this.buf = new Float32Array(this.size);
    this.w = 0;
    this.phase = 0;
    // доля «прямого» сигнала: 1 — звук идёт напрямую без задержки (нулевой сдвиг тона), 0 — через питч-шифтер
    this.dry = 1;
    // Рабочее окно (с) плавно подтягивается к заданному: раньше окно менялось скачком (смена пресета −4 → −8 переставляла
    // отводы на ≈ 10 мс — слышный щелчок), теперь оно «едет» с постоянной времени ≈ 40 мс, отводы смещаются почти незаметно.
    this.win = 0;
  }
  read(pos) {
    const i0 = Math.floor(pos);
    const f = pos - i0;
    const a = this.buf[i0 & this.mask];
    const b = this.buf[(i0 + 1) & this.mask];
    return a + (b - a) * f;
  }
  process(inputs, outputs, parameters) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const inp = inputs[0] && inputs[0][0];
    const o = out[0];
    const ratio = parameters.ratio[0];
    const winTarget = Math.min(this.size / 2 - 4, Math.max(96, sampleRate * parameters.window[0]));
    if (!(this.win > 0)) this.win = winTarget;
    const winK = 1 / Math.max(1, sampleRate * 0.04); // посэмпловое сглаживание: блочное давало ступеньки отводов (щелчок)
    const TWO_PI = Math.PI * 2;
    // при нулевом сдвиге тон не меняется — шифтер не нужен, а его линия задержки добавляла бы ~25 мс на ровном месте
    const target = Math.abs(ratio - 1) < ${PITCH_BYPASS_EPS} ? 1 : 0;
    const dStep = 1 / Math.max(1, sampleRate * 0.02); // плавный переход 20 мс, без щелчков
    for (let i = 0; i < o.length; i++) {
      const x = inp ? inp[i] : 0;
      this.buf[this.w] = x;
      this.win += (winTarget - this.win) * winK;
      if (this.dry < target) this.dry = Math.min(target, this.dry + dStep);
      else if (this.dry > target) this.dry = Math.max(target, this.dry - dStep);
      if (this.dry >= 1) {
        o[i] = x;
        this.w = (this.w + 1) & this.mask;
        continue;
      }
      const win = this.win;
      let p1 = this.phase;
      let p2 = p1 + 0.5;
      if (p2 >= 1) p2 -= 1;
      // окна Ханна сдвинуты на пол-периода: cos(2π·(p + 0,5)) = −cos(2π·p), поэтому g2 = 1 − g1 (второй косинус не нужен)
      const g1 = 0.5 - 0.5 * Math.cos(TWO_PI * p1);
      const g2 = 1 - g1;
      const s1 = this.read(this.w - (p1 * win + 2));
      const s2 = this.read(this.w - (p2 * win + 2));
      const wet = s1 * g1 + s2 * g2;
      o[i] = this.dry > 0 ? x * this.dry + wet * (1 - this.dry) : wet;
      this.w = (this.w + 1) & this.mask;
      this.phase += (1 - ratio) / win;
      if (this.phase >= 1) this.phase -= 1;
      else if (this.phase < 0) this.phase += 1;
    }
    for (let c = 1; c < out.length; c++) out[c].set(o);
    return true;
  }
}
registerProcessor("${WORKLET_NAME}", PitchShifter);
// Приёмник звука из оболочки: блоки сэмплов приходят через port.postMessage(Float32Array), здесь они ставятся в очередь,
// пересчитываются в частоту AudioContext (линейная интерполяция) и играют с небольшим запасом (prebuffer).
// Скорость чтения чуть подстраивается под наполнение очереди, чтобы часы микрофона и звуковой карты не «расходились».
class NativeFeed extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.srcRate = o.sourceRate > 0 ? o.sourceRate : sampleRate;
    this.base = this.srcRate / sampleRate;
    this.minTarget = Math.round(this.srcRate * (o.prebufferMs > 0 ? o.prebufferMs : ${NATIVE_FEED_PREBUFFER_MS}) / 1000);
    this.maxTarget = Math.max(this.minTarget, Math.round(this.srcRate * ${NATIVE_FEED_MAX_PREBUFFER_MS} / 1000));
    this.floor = Math.min(this.minTarget, Math.round(this.srcRate * (o.floorMs > 0 ? o.floorMs : ${NATIVE_FEED_FLOOR_MS}) / 1000));
    this.step = Math.round(this.srcRate * (o.stepMs > 0 ? o.stepMs : 10) / 1000); // прибавка запаса после обрыва
    this.warmup = 0; // обрывы первых 3 с (прогрев) в отчёт не идут: это не щелчки в разговоре
    this.headroom = Math.round(this.srcRate * ${NATIVE_FEED_HEADROOM_MS} / 1000);
    this.target = this.minTarget; // адаптивный запас: растёт при обрывах, снижается по измеренному зазору очереди
    // окно наблюдения 1 с: самая малая глубина очереди за секунду показывает, сколько запаса реально лишнее
    this.winLen = Math.max(1, Math.round(sampleRate));
    this.winN = 0;
    this.winMin = 1e9;
    this.winSum = 0;
    this.hold = 0; // осталось окон (секунд), в которые снижать запас нельзя
    this.safe = this.floor; // выученный нижний предел: растёт после обрывов, медленно «забывается»
    this.calm = 0; // секунд без обрывов
    this.age = 0; // секунд с запуска: обрывы прогрева (первые 3 с) «безопасный предел» не поднимают
    this.firstFill = Math.round(this.srcRate * 0.005); // при самом первом старте ждём на 5 мс больше (дальше они сами рассасываются)
    // отчёт для индикатора задержки: средняя глубина очереди и число обрывов
    this.statEvery = Math.max(1, Math.round(sampleRate * ${NATIVE_FEED_STATS_MS} / 1000));
    this.statN = 0;
    this.depthSum = 0;
    this.depthCnt = 0;
    this.underruns = 0;
    // Кольцо на 32768 отсчётов (≈ 0,7 с при 48 кГц): запас максимум 60 мс, «зависшая» очередь обрезается на 120 мс, так что больше не нужно.
    // Индекс — побитовая маска вместо «%»: счётчики растут бесконечно (дробные числа), а остаток от деления дробных в V8 медленный.
    this.size = 1 << 15;
    this.mask = this.size - 1;
    this.buf = new Float32Array(this.size);
    this.w = 0;
    this.r = 0;
    this.ready = false;
    this.block = 32768; // самый мелкий из пришедших блоков: один блок сверх запаса — нормальная фаза доставки
    this.port.onmessage = (e) => {
      const d = e.data;
      if (!d || typeof d.length !== "number") return;
      if (d.length > 0 && d.length < this.block) this.block = d.length;
      const buf = this.buf;
      const mask = this.mask;
      let w = this.w;
      for (let i = 0; i < d.length; i++) buf[(w++) & mask] = d[i];
      this.w = w;
    };
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const o = out[0];
    for (let i = 0; i < o.length; i++) {
      let avail = this.w - this.r;
      if (!this.ready) {
        if (avail < this.target + this.firstFill) {
          o[i] = 0;
          continue;
        }
        this.firstFill = 0;
        // всё, что скопилось сверх запаса (пока строился граф или «висело» окно), — чистая задержка: начинаем с запаса,
        // а не проигрываем хвост, рассасывая его по 5 мс в секунду
        if (avail > this.target + this.firstFill + this.block) {
          this.r = this.w - (this.target + this.firstFill);
          avail = this.target + this.firstFill;
        }
        this.ready = true;
      }
      if (avail < 2) {
        // очередь опустела — ждём, пока снова накопится запас, и на будущее делаем запас больше
        this.ready = false;
        this.underruns++;
        if (this.age < 3) this.warmup++;
        if (this.age >= 3) this.safe = Math.min(this.maxTarget, Math.max(this.safe, this.target + Math.round(this.srcRate * 0.002)));
        this.calm = 0;
        if (this.age >= 3) this.hold = ${NATIVE_FEED_HOLD_SEC}; // обрывы прогрева запас не «замораживают»
        this.winN = 0;
        this.winMin = 1e9;
        this.winSum = 0;
        this.target = Math.min(this.maxTarget, this.target + this.step);
        o[i] = 0;
        continue;
      }
      if (avail > this.srcRate * 0.12) {
        // окно «зависло» и прислало много звука разом — не копим задержку (порог 120 мс: больше максимального запаса 60 мс с двукратным резервом)
        this.r = this.w - this.target;
        avail = this.target;
      }
      // Окно наблюдения 1 с. Очередь «пилит»: блок пришёл — глубина подскочила, потом убывает. Размах пилы (среднее минус минимум)
      // — это то, сколько звука нужно держать «про запас» при нынешней неровности прихода блоков. Нужный запас = размах + HEADROOM:
      // тогда самая мелкая точка очереди остаётся на HEADROOM от опустошения. Снижаем не быстрее 1 мс в секунду, не ниже
      // выученного предела; после обрыва HOLD секунд не снижаем.
      if (avail < this.winMin) this.winMin = avail;
      this.winSum += avail;
      if (++this.winN >= this.winLen) {
        this.age++;
        if (++this.calm % ${NATIVE_FEED_FORGET_SEC} === 0) this.safe = Math.max(this.floor, this.safe - Math.round(this.srcRate * 0.001));
        if (this.hold > 0) this.hold--;
        else {
          const need = this.headroom + (this.winSum / this.winN - this.winMin);
          if (need < this.target && this.target > this.safe) {
            this.target = Math.max(this.safe, Math.max(Math.ceil(need), this.target - Math.round(this.srcRate * 0.001)));
          }
        }
        // даже в самый «глубокий» момент секунды в очереди оставалось намного больше запаса — это накопившаяся задержка
        const excess = this.winMin - this.target;
        if (excess > this.srcRate * ${NATIVE_FEED_TRIM_MS} / 1000) this.r += excess;
        this.winN = 0;
        this.winMin = 1e9;
        this.winSum = 0;
      }
      const dev = (avail - this.target) / this.srcRate;
      const adj = 1 + Math.max(-0.005, Math.min(0.005, dev * 0.3));
      const i0 = Math.floor(this.r);
      const f = this.r - i0;
      const a = this.buf[i0 & this.mask];
      const b = this.buf[(i0 + 1) & this.mask];
      o[i] = a + (b - a) * f;
      this.r += this.base * adj;
    }
    // отчёт для индикатора задержки: считаем по одному замеру на квант, шлём раз в NATIVE_FEED_STATS_MS
    if (this.ready) {
      this.depthSum += (this.w - this.r) / this.srcRate;
      this.depthCnt++;
    }
    this.statN += o.length;
    if (this.statN >= this.statEvery) {
      this.statN = 0;
      if (this.port && typeof this.port.postMessage === "function") {
        this.port.postMessage({
          type: "stats",
          depthMs: this.depthCnt ? (this.depthSum / this.depthCnt) * 1000 : 0,
          targetMs: (this.target / this.srcRate) * 1000,
          underruns: this.underruns - this.warmup,
        });
      }
      this.depthSum = 0;
      this.depthCnt = 0;
    }
    for (let c = 1; c < out.length; c++) out[c].set(o);
    return true;
  }
}
registerProcessor("${NATIVE_FEED_NAME}", NativeFeed);
`;

/** Имена процессоров «прослушивания себя» (см. MONITOR_SOURCE). */
export const MONITOR_TX_NAME = "voicemod-monitor-tx";
export const MONITOR_RX_NAME = "voicemod-monitor-rx";
/** Стартовый запас приёмника прослушивания (мс). Растёт сам после обрывов, потом медленно возвращается. */
export const MONITOR_PREBUFFER_MS = 8;
/** Верхняя граница запаса приёмника прослушивания (мс). */
export const MONITOR_MAX_PREBUFFER_MS = 40;

/**
 * Прослушивание себя без `<audio>`. Раньше голос шёл «MediaStreamDestination → <audio>», а Chromium проигрывает такой поток через
 * TrackAudioRenderer с AudioShifter (запас под неточность часов 20 мс + пересчёт частоты) — это десятки миллисекунд лишней задержки именно
 * в том тракте, который человек слышит в наушниках. Теперь у наушников свой AudioContext (с выбранным устройством), а звук доходит до него
 * напрямую из потока звука основного контекста по MessagePort — без главного потока и без AudioShifter.
 *  • MonitorTx стоит в основном контексте: каждый квант (128 отсчётов) отправляет стерео-блок (чередование L,R) в порт;
 *  • MonitorRx стоит в контексте наушников: ставит блоки в очередь, пересчитывает частоту (если у устройств разные), держит небольшой
 *    адаптивный запас и слегка подстраивает скорость чтения под наполнение очереди (часы двух устройств не совпадают).
 */
export const MONITOR_SOURCE = /* js */ `
class MonitorTx extends AudioWorkletProcessor {
  constructor() {
    super();
    this.dst = null;
    this.on = false;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (!d) return;
      if (d.dst) {
        if (this.dst) { try { this.dst.close(); } catch (err) {} }
        this.dst = d.dst;
      }
      if (typeof d.on === "boolean") this.on = d.on;
      if (d.close && this.dst) {
        try { this.dst.close(); } catch (err) {}
        this.dst = null;
      }
    };
  }
  process(inputs) {
    if (!this.on || !this.dst) return true;
    const inp = inputs[0];
    const l = inp && inp[0];
    if (!l) return true;
    const r = inp[1] || l;
    const n = l.length;
    const a = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      a[2 * i] = l[i];
      a[2 * i + 1] = r[i];
    }
    this.dst.postMessage(a, [a.buffer]);
    return true;
  }
}
registerProcessor("${MONITOR_TX_NAME}", MonitorTx);

class MonitorRx extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.srcRate = o.sourceRate > 0 ? o.sourceRate : sampleRate;
    this.base = this.srcRate / sampleRate;
    const ms = (v) => Math.round(this.srcRate * v / 1000);
    this.minTarget = ms(o.prebufferMs > 0 ? o.prebufferMs : ${MONITOR_PREBUFFER_MS});
    this.maxTarget = Math.max(this.minTarget, ms(${MONITOR_MAX_PREBUFFER_MS}));
    this.target = this.minTarget;
    this.size = 1 << 15; // ≈ 0,7 с при 48 кГц: запас максимум 40 мс, «зависшая» очередь обрезается на 120 мс
    this.mask = this.size - 1;
    this.bl = new Float32Array(this.size);
    this.br = new Float32Array(this.size);
    this.w = 0;
    this.r = 0;
    this.ready = false;
    this.calm = 0;
    this.underruns = 0;
    const push = (d) => {
      if (!d || typeof d.length !== "number") return;
      for (let i = 0; i + 1 < d.length; i += 2) {
        this.bl[this.w & this.mask] = d[i];
        this.br[this.w & this.mask] = d[i + 1];
        this.w++;
      }
    };
    this.push = push;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d && d.listen) d.listen.onmessage = (m) => push(m.data);
      else push(d);
    };
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const ol = out[0];
    const or = out[1] || out[0];
    const n = ol.length;
    for (let i = 0; i < n; i++) {
      let avail = this.w - this.r;
      if (!this.ready) {
        if (avail < this.target) { ol[i] = 0; or[i] = 0; continue; }
        this.ready = true;
      }
      if (avail < 2) {
        // очередь опустела: ждём, пока снова накопится запас, и на будущее делаем его больше
        this.ready = false;
        this.underruns++;
        this.calm = 0;
        this.target = Math.min(this.maxTarget, this.target + Math.round(this.srcRate * 0.004));
        ol[i] = 0;
        or[i] = 0;
        continue;
      }
      if (avail > this.srcRate * 0.12) {
        // поток «зависал» и прислал много звука разом — задержку не копим
        this.r = this.w - this.target;
        avail = this.target;
      }
      const dev = (avail - this.target) / this.srcRate;
      const adj = 1 + Math.max(-0.005, Math.min(0.005, dev * 0.3));
      const i0 = Math.floor(this.r);
      const f = this.r - i0;
      const j0 = i0 & this.mask;
      const j1 = (i0 + 1) & this.mask;
      ol[i] = this.bl[j0] + (this.bl[j1] - this.bl[j0]) * f;
      or[i] = this.br[j0] + (this.br[j1] - this.br[j0]) * f;
      this.r += this.base * adj;
    }
    // спокойно уже ~2 с — запас можно уменьшить на 1 мс (но не ниже стартового)
    this.calm += n;
    if (this.calm >= sampleRate * 2) {
      this.calm = 0;
      if (this.target > this.minTarget) this.target = Math.max(this.minTarget, this.target - Math.round(this.srcRate * 0.001));
    }
    for (let c = 2; c < out.length; c++) out[c].set(ol);
    return true;
  }
}
registerProcessor("${MONITOR_RX_NAME}", MonitorRx);
`;
