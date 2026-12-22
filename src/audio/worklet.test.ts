import { describe, expect, it } from "vitest";
import { NATIVE_FEED_MAX_PREBUFFER_MS, NATIVE_FEED_NAME, NATIVE_FEED_PREBUFFER_MS, WORKLET_NAME, WORKLET_SOURCE, pitchLatencyMs, pitchWindowSec } from "./worklet";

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

  it("после обрыва очереди запас растёт (но не выше максимума) и снова снижается, пока всё стабильно", () => {
    const feed = makeFeed();
    const base = feed.proc.target as number;
    let pos = 0;
    for (let round = 0; round < 12; round++) {
      feed.push(tone(300, pos, 960)); pos += 960; // 20 мс — запас набран
      for (let b = 0; b < 12; b++) feed.pull(); // 32 мс чтения — очередь опустела
    }
    expect(feed.proc.target).toBeGreaterThan(base);
    expect(feed.proc.target).toBeLessThanOrEqual(Math.round(SR * NATIVE_FEED_MAX_PREBUFFER_MS / 1000));
    // стабильная работа: подаём ровно столько, сколько читаем, ~12 с
    const raised = feed.proc.target as number;
    for (let b = 0; b < 12 * SR / 128; b++) {
      if (b % 3 === 0) { feed.push(tone(300, pos, 384)); pos += 384; }
      feed.pull();
    }
    expect(feed.proc.target).toBeLessThan(raised);
    expect(feed.proc.target).toBeGreaterThanOrEqual(base);
  });

  it("окно питч-шифтера короче прежнего (было 35/50 мс), задержка ≤ 20 мс", () => {
    expect(pitchWindowSec(3)).toBeLessThanOrEqual(0.02);
    expect(pitchWindowSec(-8)).toBeLessThanOrEqual(0.032);
    expect(pitchWindowSec(-8)).toBeGreaterThan(pitchWindowSec(3)); // для низкого голоса окно длиннее
    expect(pitchLatencyMs(3)).toBeLessThanOrEqual(10);
    expect(pitchLatencyMs(-8)).toBeLessThanOrEqual(16);
  });
});
