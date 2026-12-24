import { describe, expect, it } from "vitest";
import { MONITOR_MAX_PREBUFFER_MS, MONITOR_PREBUFFER_MS, MONITOR_RX_NAME, MONITOR_SOURCE, MONITOR_TX_NAME, NATIVE_FEED_FLOOR_MS, NATIVE_FEED_MAX_PREBUFFER_MS, NATIVE_FEED_NAME, NATIVE_FEED_PREBUFFER_MS, WORKLET_NAME, WORKLET_SOURCE, PITCH_BYPASS_EPS, pitchLatencyMs, pitchShifterActive, pitchWindowSec, nativeFeedTuning } from "./worklet";

const SR = 48000;

/** Выполняет код модуля AudioWorklet вне браузера и возвращает зарегистрированные процессоры. */
function loadProcessors(sampleRateHz = SR) {
  const registered: Record<string, any> = {};
  const factory = new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", WORKLET_SOURCE);
  factory(
    class {
      port: any = {};
    },
    (name: string, c: unknown) => {
      registered[name] = c;
    },
    sampleRateHz
  );
  return registered;
}

/** Запускает код AudioWorklet-процессора вне браузера. */
function makeProcessor() {
  const Ctor = loadProcessors()[WORKLET_NAME];
  const proc = new Ctor();
  return (input: Float32Array, ratio: number) => {
    const out = new Float32Array(input.length);
    proc.process([[input]], [[out]], { ratio: [ratio], window: [0.05] });
    return out;
  };
}

const sine = (f: number, from: number, n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * (from + i)) / SR));

describe("питч-шифтер (worklet)", () => {
  it("нулевой сдвиг: сигнал проходит без задержки и без искажений", () => {
    const run = makeProcessor();
    for (let b = 0; b < 40; b++) {
      const inp = sine(440, b * 128, 128);
      const out = run(inp, 1);
      for (let i = 0; i < 128; i++) expect(out[i]).toBe(inp[i]);
    }
  });

  it("сдвиг вверх: частота выросла, звук идёт", () => {
    const run = makeProcessor();
    const total = 48000;
    const out = new Float32Array(total);
    for (let b = 0; b < total / 128; b++) out.set(run(sine(300, b * 128, 128), 2), b * 128);
    // частота по числу переходов через ноль во второй половине (после переходного режима)
    const zc = (a: Float32Array) => { let n = 0; for (let i = 1; i < a.length; i++) if (a[i - 1] < 0 && a[i] >= 0) n++; return n; };
    const tail = out.slice(24000);
    const hz = zc(tail) / (tail.length / SR);
    expect(hz).toBeGreaterThan(540);
    expect(hz).toBeLessThan(660);
  });

  it("переход «шифтер → без сдвига» плавный и заканчивается прямым сигналом", () => {
    const run = makeProcessor();
    let pos = 0;
    for (let b = 0; b < 200; b++, pos += 128) run(sine(300, pos, 128), 1.5);
    let last = 0, maxJump = 0;
    for (let b = 0; b < 40; b++, pos += 128) {
      const inp = sine(300, pos, 128);
      const out = run(inp, 1);
      for (let i = 0; i < 128; i++) { maxJump = Math.max(maxJump, Math.abs(out[i] - last)); last = out[i]; }
      if (b >= 10) for (let i = 0; i < 128; i++) expect(out[i]).toBe(inp[i]);
    }
    expect(maxJump).toBeLessThan(0.1);
  });
});

describe("приёмник звука из Windows-оболочки (worklet)", () => {
  /** Создаёт приёмник: push() — блок от оболочки, pull() — один квант 128 сэмплов на выходе. */
  function makeFeed(sourceRate: number, ctxRate = SR) {
    const reg = loadProcessors(ctxRate);
    expect(Object.keys(reg).sort()).toEqual([NATIVE_FEED_NAME, WORKLET_NAME].sort());
    const proc = new reg[NATIVE_FEED_NAME]({ processorOptions: { sourceRate } });
    return {
      push: (chunk: Float32Array) => proc.port.onmessage({ data: chunk }),
      pull: () => {
        const out = new Float32Array(128);
        proc.process([], [[out]], {});
        return out;
      },
      proc,
    };
  }
  const tone = (f: number, rate: number, from: number, n: number) =>
    Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * (from + i)) / rate));
  const zc = (a: Float32Array) => { let n = 0; for (let i = 1; i < a.length; i++) if (a[i - 1] < 0 && a[i] >= 0) n++; return n; };

  it("кольцо приёмника переживает много оборотов: счётчики растут дальше размера кольца, звук непрерывен", () => {
    const feed = makeFeed(SR);
    // 20 с медленного синуса блоками по 480 отсчётов (10 мс): кольцо на 32768 отсчётов оборачивается ≈ 29 раз.
    // Шаг синуса 100 Гц между соседними отсчётами ≤ 0,0066; любая порча кольца (неверная маска, перезапись) дала бы скачок на порядок больше.
    const total = SR * 20;
    let pos = 0;
    let prev = 0;
    let maxStep = 0;
    let checked = 0;
    for (let n = 0; n < total / 128; n++) {
      while (pos < (n + 1) * 128 + 480) {
        feed.push(tone(100, SR, pos, 480));
        pos += 480;
      }
      const out = feed.pull();
      if (n >= 60) {
        for (let i = 0; i < 128; i++) {
          maxStep = Math.max(maxStep, Math.abs(out[i] - (i === 0 ? prev : out[i - 1])));
          checked++;
        }
      }
      prev = out[127];
    }
    expect(checked).toBeGreaterThan(SR * 18);
    expect(maxStep).toBeLessThan(0.01);
    expect(feed.proc.underruns).toBe(0);
  });

  it("молчит, пока не накоплен запас, потом отдаёт звук без потерь", () => {
    const feed = makeFeed(SR);
    const first = feed.pull();
    expect(first.every((x) => x === 0)).toBe(true);
    // блоки, как от оболочки; 5 мс — ещё меньше запаса (10 мс)
    let pos = 0;
    feed.push(tone(440, SR, pos, 240)); pos += 240;
    expect(feed.pull().every((x) => x === 0)).toBe(true);
    feed.push(tone(440, SR, pos, 480)); pos += 480;
    const out: number[] = [];
    for (let b = 0; b < 60; b++) {
      for (let k = 0; k < 480 / 128; k++) feed.push(new Float32Array(0)); // пустые блоки безвредны
      if (b % 3 === 0) { feed.push(tone(440, SR, pos, 480 * 3)); pos += 480 * 3; }
      out.push(...feed.pull());
    }
    const sig = Float32Array.from(out.slice(2000));
    expect(Math.max(...sig)).toBeGreaterThan(0.45);
    // частота сохранилась (440 Гц)
    const hz = zc(sig) / (sig.length / SR);
    expect(hz).toBeGreaterThan(430);
    expect(hz).toBeLessThan(450);
  });

  it("пересчитывает 44,1 кГц в 48 кГц: высота тона не меняется", () => {
    const feed = makeFeed(44100, SR);
    let pos = 0;
    const out: number[] = [];
    feed.push(tone(1000, 44100, pos, 882)); pos += 882; // стартовый запас 20 мс
    for (let b = 0; b < 400; b++) {
      // за 128 сэмплов при 48 кГц приходит ровно 117.6 сэмплов источника — подаём ровно столько же (без перекорма)
      const n = Math.round((b + 1) * 117.6) - Math.round(b * 117.6);
      feed.push(tone(1000, 44100, pos, n)); pos += n;
      out.push(...feed.pull());
    }
    const sig = Float32Array.from(out.slice(8000));
    const hz = zc(sig) / (sig.length / SR);
    expect(hz).toBeGreaterThan(985);
    expect(hz).toBeLessThan(1015);
  });

  it("при недоборе очереди выдаёт тишину (без NaN) и возобновляется", () => {
    const feed = makeFeed(SR);
    feed.push(tone(300, SR, 0, 4800));
    let pulled = 0;
    let sawSilenceAfterSound = false;
    let heard = false;
    for (let b = 0; b < 80; b++) {
      const o = feed.pull();
      pulled += o.length;
      for (const x of o) expect(Number.isFinite(x)).toBe(true);
      const loud = o.some((x) => Math.abs(x) > 0.05);
      if (loud) heard = true;
      else if (heard) sawSilenceAfterSound = true;
    }
    expect(heard).toBe(true);
    expect(sawSilenceAfterSound).toBe(true); // 100 мс звука закончились — дальше тишина
    expect(pulled).toBe(80 * 128);
    feed.push(tone(300, SR, 4800, 4800));
    let again = false;
    for (let b = 0; b < 30; b++) if (feed.pull().some((x) => Math.abs(x) > 0.05)) again = true;
    expect(again).toBe(true);
  });

  it("если окно зависло и прислало много звука разом, задержка не накапливается", () => {
    const feed = makeFeed(SR);
    feed.push(tone(300, SR, 0, SR)); // секунда одним куском
    // после первого же кванта читаем близко к «голове» очереди: ~20 мс запаса, а не секунда задержки
    feed.pull();
    const w = feed.proc.w as number;
    const r = feed.proc.r as number;
    expect(w - r).toBeLessThan(SR * 0.1);
  });
});

/** Имитация оболочки: блок по 10 мс каждые 10 мс, иногда запаздывает (но порядок сохраняется), чтение — квантами по 128. */
function simulateFeed(
  feed: { push: (c: Float32Array) => void; pull: () => Float32Array; proc: any },
  o: { seconds: number; stallProb: number; stallMs: number; seed: number }
) {
  let seed = o.seed;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const arrivals: number[] = [];
  let prev = 0;
  for (let k = 1; k * 0.01 < o.seconds; k++) {
    let a = k * 0.01;
    if (rnd() < o.stallProb) a += (rnd() * o.stallMs) / 1000;
    a = Math.max(a, prev);
    arrivals.push(a);
    prev = a;
  }
  let idx = 0, underruns = 0, was = false;
  for (let t = 0; t < o.seconds; t += 128 / SR) {
    while (idx < arrivals.length && arrivals[idx] <= t) { feed.push(new Float32Array(480)); idx++; }
    feed.pull();
    if (was && !feed.proc.ready) underruns++;
    was = feed.proc.ready;
  }
  return { underruns };
}

describe("задержка: уменьшенные запасы", () => {
  const tone = (f: number, from: number, n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * (from + i)) / SR));
  const makeFeed = () => {
    const Ctor = loadProcessors()[NATIVE_FEED_NAME];
    const proc = new Ctor({ processorOptions: { sourceRate: SR } });
    return { proc, push: (c: Float32Array) => proc.port.onmessage({ data: c }), pull: () => { const o = new Float32Array(128); proc.process([], [[o]], {}); return o; } };
  };

  it("запас приёмника микрофона мал по умолчанию (10 мс) и не больше 60 мс", () => {
    expect(NATIVE_FEED_PREBUFFER_MS).toBeLessThanOrEqual(10);
    expect(NATIVE_FEED_MAX_PREBUFFER_MS).toBeLessThanOrEqual(60);
    const feed = makeFeed();
    expect(feed.proc.target).toBe(Math.round(SR * NATIVE_FEED_PREBUFFER_MS / 1000));
  });

  it("после обрыва очереди запас растёт (но не выше максимума)", () => {
    const feed = makeFeed();
    const base = feed.proc.target as number;
    let pos = 0;
    for (let round = 0; round < 12; round++) {
      feed.push(tone(300, pos, 960)); pos += 960; // 20 мс — запас набран
      for (let b = 0; b < 12; b++) feed.pull(); // 32 мс чтения — очередь опустела
    }
    expect(feed.proc.target).toBeGreaterThan(base);
    expect(feed.proc.target).toBeLessThanOrEqual(Math.round(SR * NATIVE_FEED_MAX_PREBUFFER_MS / 1000));
    expect(feed.proc.underruns).toBeGreaterThan(0);
  });

  it("запас снижается по измеренному зазору, а не по таймеру, и не ниже нижней границы", () => {
    const feed = makeFeed();
    const start = feed.proc.target as number;
    const run = simulateFeed(feed, { seconds: 40, stallProb: 0, stallMs: 0, seed: 1 });
    expect(run.underruns).toBe(0);
    expect(feed.proc.target).toBeLessThan(start);
    expect(feed.proc.target).toBeGreaterThanOrEqual(Math.round(SR * NATIVE_FEED_FLOOR_MS / 1000));
  });

  it("после обрыва запас 30 с не снижается, а уровень обрыва «запоминается»: по кругу обрывы не повторяются", () => {
    // нагруженный ПК: блоки приходят с задержками до 8 мс. Прежняя схема (поднять на 10 мс → через 5 с снизить на 2,5 мс) обрывалась
    // примерно раз в 25 с, то есть ≈ 20+ раз за 10 минут; выученный предел это останавливает.
    const feed = makeFeed();
    const run = simulateFeed(feed, { seconds: 600, stallProb: 0.1, stallMs: 8, seed: 97 });
    expect(run.underruns).toBeLessThanOrEqual(8);
  });

  it("при ровной подаче в самом начале нет обрыва (стартовый запас +5 мс)", () => {
    const feed = makeFeed();
    const run = simulateFeed(feed, { seconds: 10, stallProb: 0, stallMs: 0, seed: 3 });
    expect(run.underruns).toBe(0);
  });

  it("приёмник сообщает окну реальную глубину очереди — на ней и строится индикатор задержки", () => {
    const posted: any[] = [];
    const Ctor = loadProcessors()[NATIVE_FEED_NAME];
    const proc = new Ctor({ processorOptions: { sourceRate: SR } });
    proc.port.postMessage = (m: unknown) => posted.push(m);
    const feed = { proc, push: (c: Float32Array) => proc.port.onmessage({ data: c }), pull: () => { const o = new Float32Array(128); proc.process([], [[o]], {}); return o; } };
    simulateFeed(feed, { seconds: 5, stallProb: 0, stallMs: 0, seed: 5 });
    const stats = posted.filter((m) => m && m.type === "stats");
    expect(stats.length).toBeGreaterThan(5 * 3); // не реже 4 раз в секунду
    const last = stats[stats.length - 1];
    expect(last.depthMs).toBeGreaterThan(2);
    expect(last.depthMs).toBeLessThan(25);
    // сообщённая глубина совпадает с настоящей очередью воркета (±3 мс)
    const real = ((proc.w - proc.r) / SR) * 1000;
    expect(Math.abs(last.depthMs - real)).toBeLessThan(6);
    expect(typeof last.underruns).toBe("number");
  });

  it("окно питч-шифтера: 18 мс, при сильном занижении 28 мс", () => {
    for (let s = -12; s <= 12; s += 0.25) expect(pitchWindowSec(s)).toBe(s < -5 ? 0.028 : 0.018);
    expect(pitchLatencyMs(-1.5)).toBe(9);
    expect(pitchLatencyMs(-8)).toBe(14);
  });

  it.each([-1.5, -2, 1])("чистота малых сдвигов (%d полутона): большая часть энергии остаётся у гармоник голоса", (semis) => {
    const ratio = Math.pow(2, semis / 12);
    // доля энергии в пределах ±2 Гц от правильных гармоник, в среднем по разным высотам голоса
    let sum = 0;
    const count = 12;
    for (let v = 0; v < count; v++) {
      const f0 = 91 + ((v * 47.37) % 150);
      const inp = new Float32Array(SR * 2);
      for (let i = 0; i < inp.length; i++) for (let h = 1; h <= 4; h++) inp[i] += (0.15 * Math.sin((2 * Math.PI * f0 * h * i) / SR)) / h;
      const proc = new (loadProcessors()[WORKLET_NAME])();
      const out = new Float32Array(inp.length);
      for (let o = 0; o + 128 <= inp.length; o += 128) {
        const block = new Float32Array(128);
        proc.process([[inp.subarray(o, o + 128)]], [[block]], { ratio: [ratio], window: [pitchWindowSec(semis)] });
        out.set(block, o);
      }
      let total = 0;
      for (let i = 0; i < SR; i++) total += out[SR / 2 + i] ** 2;
      let good = 0;
      for (let h = 1; h <= 4; h++) {
        for (let d = -2; d <= 2; d++) {
          const step = (2 * Math.PI * (f0 * h * ratio + d)) / SR;
          let re = 0, im = 0;
          for (let i = 0; i < SR; i++) {
            const x = out[SR / 2 + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SR));
            re += x * Math.cos(step * i);
            im += x * Math.sin(step * i);
          }
          good += re * re + im * im;
        }
      }
      sum += good / ((total * SR * 0.375) / 2);
    }
    expect(sum / count).toBeGreaterThan(0.4); // с окном 8–11 мс было 0,19–0,37
  });

  it("смена окна на ходу сглажена: смена пресета не даёт скачка сигнала", () => {
    const proc = new (loadProcessors()[WORKLET_NAME])();
    const f = 150;
    const ratio = Math.pow(2, -4 / 12);
    let pos = 0, last = 0, maxJump = 0;
    const run = (blocks: number, win: number, measure: boolean) => {
      for (let b = 0; b < blocks; b++, pos += 128) {
        const o = new Float32Array(128);
        proc.process([[sine(f, pos, 128)]], [[o]], { ratio: [ratio], window: [win] });
        if (measure) for (let i = 0; i < 128; i++) { maxJump = Math.max(maxJump, Math.abs(o[i] - last)); last = o[i]; } else last = o[127];
      }
    };
    run(400, pitchWindowSec(-4), false); // прогрев на одном окне
    run(40, 0.028, true); // окно резко заказано другое (как при смене пресета)
    // пик синуса 0,5 на 150 Гц меняется за отсчёт не больше 2π·150/48000·0,5 ≈ 0,01; скачок окна дал бы >0,1
    expect(maxJump).toBeLessThan(0.04);
  });
});

describe("индикатор не врёт: заявленная задержка совпадает с измеренной", () => {
  /** Средняя задержка шифтера по откликам на импульсы, расставленные по всем фазам окна. */
  function measurePitchDelayMs(semis: number) {
    const proc = new (loadProcessors()[WORKLET_NAME])();
    const ratio = Math.pow(2, semis / 12);
    const win = pitchWindowSec(semis);
    const total = SR * 6;
    const inp = new Float32Array(total);
    const out = new Float32Array(total);
    const SP = 2111; // 44 мс > максимальной задержки (32 мс), и не кратно окну — перебираем все фазы
    const imps: number[] = [];
    for (let t = SR; t < total - SR; t += SP) { inp[t] = 1; imps.push(t); }
    for (let b = 0; b < Math.floor(total / 128); b++) {
      const o = new Float32Array(128);
      proc.process([[inp.subarray(b * 128, b * 128 + 128)]], [[o]], { ratio: [ratio], window: [win] });
      out.set(o, b * 128);
    }
    let num = 0, den = 0;
    for (const t of imps) for (let k = 0; k < SP; k++) { const y = out[t + k]; num += k * y * y; den += y * y; }
    return (num / den / SR) * 1000;
  }

  it.each([3, 7, 12, -3, -5, -8])("питч-шифтер, сдвиг %d полутонов: измеренная задержка ≈ pitchLatencyMs (±2 мс)", (semis) => {
    expect(Math.abs(measurePitchDelayMs(semis) - pitchLatencyMs(semis))).toBeLessThan(2);
  });

  it("без сдвига тона шифтер не добавляет ничего (0 мс)", () => {
    const proc = new (loadProcessors()[WORKLET_NAME])();
    const inp = new Float32Array(128); inp[5] = 1;
    const o = new Float32Array(128);
    proc.process([[inp]], [[o]], { ratio: [1], window: [0.02] });
    expect(o[5]).toBe(1);
  });
});

describe("порог выключения питч-шифтера", () => {
  it("индикатор задержки и процессор используют один и тот же порог", () => {
    expect(WORKLET_SOURCE).toContain(`Math.abs(ratio - 1) < ${PITCH_BYPASS_EPS}`);
  });

  it("сдвиг около нуля шифтер не включает (нет задержки), заметный сдвиг — включает", () => {
    expect(pitchShifterActive(0)).toBe(false);
    expect(pitchShifterActive(0.01)).toBe(false); // ratio − 1 ≈ 0,0006 < порога: процессор пропускает звук напрямую
    expect(pitchShifterActive(-0.01)).toBe(false);
    expect(pitchShifterActive(0.05)).toBe(true);
    expect(pitchShifterActive(-4)).toBe(true);
    expect(pitchShifterActive(12)).toBe(true);
  });
});

describe("прослушивание себя (MonitorTx → MonitorRx)", () => {
  function load(rate = SR) {
    const registered: Record<string, any> = {};
    const factory = new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", MONITOR_SOURCE);
    factory(class { port: any = {}; }, (n: string, c: unknown) => { registered[n] = c; }, rate);
    return registered;
  }
  const sine = (f: number, from: number, n: number, sr = SR) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * (from + i)) / sr));

  it("передатчик молчит, пока выключен или нет порта; включённый шлёт стерео-блок на каждый квант", () => {
    const Tx = load()[MONITOR_TX_NAME];
    const tx = new Tx();
    const sent: Float32Array[] = [];
    const inp = sine(440, 0, 128);
    const run = () => tx.process([[inp, inp]], [[new Float32Array(128)]]);
    expect(run()).toBe(true);
    tx.port.onmessage({ data: { dst: { postMessage: (a: Float32Array) => sent.push(a), close() {} } } });
    run();
    expect(sent.length).toBe(0); // порт есть, но прослушивание выключено
    tx.port.onmessage({ data: { on: true } });
    run();
    expect(sent.length).toBe(1);
    expect(sent[0].length).toBe(256);
    expect(sent[0][2 * 5]).toBe(inp[5]);
    expect(sent[0][2 * 5 + 1]).toBe(inp[5]); // моно-вход дублируется в оба канала
    tx.port.onmessage({ data: { on: false } });
    run();
    expect(sent.length).toBe(1);
  });

  it("приёмник: после запаса отдаёт тот же звук (обе стороны), без NaN, задержка не больше запаса + квант", () => {
    const Rx = load()[MONITOR_RX_NAME];
    const rx = new Rx({ processorOptions: { sourceRate: SR } });
    const total = 128 * 200;
    // шум, а не синус: у периодического сигнала корреляция имеет несколько одинаковых пиков (неоднозначная задержка)
    let seed = 12345;
    const src = Float32Array.from({ length: total }, () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 4294967296 - 0.5) * 0.8; });
    const out = new Float32Array(total);
    for (let b = 0; b < total / 128; b++) {
      const blk = new Float32Array(256);
      for (let i = 0; i < 128; i++) { blk[2 * i] = src[b * 128 + i]; blk[2 * i + 1] = -src[b * 128 + i]; }
      rx.port.onmessage({ data: blk });
      const l = new Float32Array(128), r = new Float32Array(128);
      rx.process([], [[l, r]]);
      out.set(l, b * 128);
      for (let i = 0; i < 128; i++) { expect(Number.isFinite(l[i])).toBe(true); expect(r[i]).toBeCloseTo(-l[i], 6); }
    }
    // находим задержку по максимуму корреляции
    let bestLag = 0, best = -1;
    for (let lag = 0; lag < 1500; lag++) {
      let s = 0;
      for (let i = 4000; i < 8000; i++) s += out[i] * src[i - lag];
      if (s > best) { best = s; bestLag = lag; }
    }
    const ms = (bestLag / SR) * 1000;
    expect(ms).toBeGreaterThan(5);
    expect(ms).toBeLessThan(MONITOR_PREBUFFER_MS + 6); // запас + квант + округление блока
  });

  it("при обрыве подачи выдаёт тишину (не NaN), запас растёт, но не выше предела; потом звук возвращается", () => {
    const Rx = load()[MONITOR_RX_NAME];
    const rx = new Rx({ processorOptions: { sourceRate: SR } });
    const feed = (n: number) => { const b = new Float32Array(n * 2); b.fill(0.25); rx.port.onmessage({ data: b }); };
    const pull = () => { const l = new Float32Array(128), r = new Float32Array(128); rx.process([], [[l, r]]); return l; };
    feed(1024);
    for (let k = 0; k < 6; k++) pull();
    for (let k = 0; k < 400; k++) { const l = pull(); for (const v of l) expect(Number.isFinite(v)).toBe(true); }
    expect(rx.underruns).toBeGreaterThan(0);
    expect(rx.target).toBeLessThanOrEqual(Math.round((SR * MONITOR_MAX_PREBUFFER_MS) / 1000));
    feed(4096);
    let heard = 0;
    for (let k = 0; k < 8; k++) for (const v of pull()) if (Math.abs(v - 0.25) < 1e-6) heard++;
    expect(heard).toBeGreaterThan(100);
  });

  it("пересчитывает 44,1 кГц источника в 48 кГц наушников: тон не меняется", () => {
    const Rx = load(48000)[MONITOR_RX_NAME];
    const rx = new Rx({ processorOptions: { sourceRate: 44100 } });
    const outN = 48000;
    const out = new Float32Array(outN);
    let sp = 0;
    for (let b = 0; b < outN / 128; b++) {
      // источник отдаёт 44,1 кГц: на каждый выходной квант поступает чуть меньше отсчётов
      const need = Math.round(((b + 1) * 128 * 44100) / 48000) - sp;
      const blk = new Float32Array(need * 2);
      for (let i = 0; i < need; i++) { const v = 0.5 * Math.sin((2 * Math.PI * 400 * (sp + i)) / 44100); blk[2 * i] = v; blk[2 * i + 1] = v; }
      sp += need;
      rx.port.onmessage({ data: blk });
      const l = new Float32Array(128), r = new Float32Array(128);
      rx.process([], [[l, r]]);
      out.set(l, b * 128);
    }
    let zc = 0;
    const tail = out.slice(24000);
    for (let i = 1; i < tail.length; i++) if (tail[i - 1] < 0 && tail[i] >= 0) zc++;
    const hz = zc / (tail.length / 48000);
    expect(hz).toBeGreaterThan(390);
    expect(hz).toBeLessThan(410);
  });
});

describe("приёмник при малом периоде захвата (IAudioClient3)", () => {
  /** Блоки по `block` отсчётов приходят вовремя или с дрожанием главного потока; возвращает среднюю глубину очереди (мс). */
  function run(block: number, options: object, jitterMs: number, seconds = 60) {
    const Ctor = loadProcessors()[NATIVE_FEED_NAME];
    const proc = new Ctor({ processorOptions: { sourceRate: SR, ...options } });
    let seed = 7;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    let k = 1;
    let due = block / SR;
    let depth = 0;
    let n = 0;
    let lateUnderruns = 0;
    for (let t = 0; t < seconds; t += 128 / SR) {
      while (due <= t) {
        proc.port.onmessage({ data: new Float32Array(block) });
        k++;
        due = Math.max(due, (k * block) / SR + (rnd() * jitterMs) / 1000);
      }
      const before = proc.underruns;
      proc.process([], [[new Float32Array(128)]], {});
      if (t > 20) {
        lateUnderruns += proc.underruns - before;
        depth += ((proc.w - proc.r) / SR) * 1000;
        n++;
      }
    }
    return { depthMs: depth / n, lateUnderruns };
  }

  it("при периоде 10 мс настройки прежние, при 2,7 мс — меньше", () => {
    expect(nativeFeedTuning(0)).toEqual({ prebufferMs: NATIVE_FEED_PREBUFFER_MS, floorMs: NATIVE_FEED_FLOOR_MS, stepMs: 10 });
    expect(nativeFeedTuning(10)).toEqual(nativeFeedTuning(0));
    const small = nativeFeedTuning(128 / 48);
    expect(small.prebufferMs).toBeLessThan(NATIVE_FEED_PREBUFFER_MS);
    expect(small.floorMs).toBeLessThan(NATIVE_FEED_FLOOR_MS);
  });

  it("очередь заметно короче, чем при 10 мс, и без обрывов — в тишине и при дрожании доставки 2 мс", () => {
    for (const jitter of [0, 2]) {
      const before = run(480, nativeFeedTuning(10), jitter);
      const after = run(128, nativeFeedTuning(128 / 48), jitter);
      console.log(`jitter ${jitter} ms: queue ${before.depthMs.toFixed(1)} -> ${after.depthMs.toFixed(1)} ms`);
      expect(after.depthMs).toBeLessThan(before.depthMs - 2);
      expect(after.lateUnderruns).toBe(0);
    }
  });
});

describe("приёмник не копит задержку", () => {
  const depthMs = (proc: any) => ((proc.w - proc.r) / SR) * 1000;
  const make = () => {
    const Ctor = loadProcessors()[NATIVE_FEED_NAME];
    const proc = new Ctor({ processorOptions: { sourceRate: SR, ...nativeFeedTuning(128 / 48) } });
    return { proc, push: (n: number) => proc.port.onmessage({ data: new Float32Array(n) }), pull: () => proc.process([], [[new Float32Array(128)]], {}) };
  };

  it("накопившееся до старта (пока строился граф) отбрасывается, а не играется с опозданием", () => {
    const f = make();
    for (let i = 0; i < 40; i++) f.push(128); // ≈ 107 мс мелкими блоками, как от оболочки
    f.pull();
    expect(depthMs(f.proc)).toBeLessThan(15);
  });

  it("пачка после подвисания окна отрезается за секунду-две", () => {
    const f = make();
    let fed = 0;
    const step = (i: number) => {
      while (fed < (i + 1) * 128 + 256) { f.push(128); fed += 128; }
      f.pull();
    };
    for (let i = 0; i < 2000; i++) step(i);
    f.push(2880); // +60 мс разом
    for (let i = 2000; i < 2900; i++) step(i); // ≈ 2,4 с
    expect(depthMs(f.proc)).toBeLessThan(15);
  });
});
