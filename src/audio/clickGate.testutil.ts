// Синтетические сигналы и обвязка для тестов подавителя щелчков (в сборку приложения не входит).
import { CLICK_GATE_SOURCE, GATE_LATENCY_SAMPLES, GATE_NAME } from "./clickGateWorklet";
import { ClickEvent } from "./clickProfile";

export const SR = 48000;

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
}

export type Ctor = new () => { port: { onmessage: ((e: { data: unknown }) => void) | null; postMessage: (m: unknown) => void }; process: (i: Float32Array[][], o: Float32Array[][]) => boolean };

export function loadProcessors(sampleRateHz = SR) {
  const registered: Record<string, Ctor> = {};
  const factory = new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", CLICK_GATE_SOURCE);
  factory(
    class {
      port = { onmessage: null as unknown, postMessage: () => undefined };
    },
    (name: string, c: Ctor) => {
      registered[name] = c;
    },
    sampleRateHz
  );
  return registered;
}

/** Щелчок: шум в полосе [lo, hi] Гц с экспоненциальным затуханием τ (мс). */
export function clickBurst(seed: number, lo: number, hi: number, tauMs: number, amp: number, sr = SR): Float32Array {
  const n = Math.floor((sr * tauMs * 8) / 1000);
  const r = rng(seed);
  const out = new Float32Array(n);
  // сумма синусов со случайными фазами в полосе (детерминированный «полосовой шум»)
  const comps = 90;
  const fr = Array.from({ length: comps }, () => lo + (r() + 0.5) * (hi - lo));
  const ph = Array.from({ length: comps }, () => (r() + 0.5) * 2 * Math.PI);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < comps; c++) s += Math.sin((2 * Math.PI * fr[c] * i) / sr + ph[c]);
    out[i] = (s / Math.sqrt(comps / 2)) * Math.exp(-i / ((tauMs / 1000) * sr)) * amp;
  }
  return out;
}

/** Имитация речи: гармоники f0 с формантной огибающей и слоговой модуляцией, плюс шипящий «с». */
export function speech(len: number, seed: number, sr = SR): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(len);
  const formants = [700, 1200, 2600];
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const f0 = 115 + 15 * Math.sin(2 * Math.PI * 0.7 * t);
    phase += (2 * Math.PI * f0) / sr; // накопление фазы: частота меняется плавно, без «чирпов»
    const syl = Math.max(0, Math.sin(2 * Math.PI * 3 * t)) ** 0.7;
    let s = 0;
    for (let h = 1; h <= 30; h++) {
      const f = f0 * h;
      let g = 0;
      for (const fm of formants) g += Math.exp(-(((f - fm) / 300) ** 2));
      s += (g * Math.sin(h * phase)) / Math.sqrt(h);
    }
    out[i] = 0.12 * s * syl;
    // шипящий согласный раз в ~1.3 с, плавное нарастание
    const fric = Math.max(0, Math.sin(2 * Math.PI * 0.77 * t - 1.0)) ** 8;
    out[i] += 0.03 * fric * r() * 2;
  }
  return out;
}

export function rms(x: Float32Array, from: number, to: number) {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
}

export const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));

export function addAt(dst: Float32Array, src: Float32Array, at: number) {
  for (let i = 0; i < src.length && at + i < dst.length; i++) dst[at + i] += src[i];
}

/** Прогоняет сигнал через подавитель и компенсирует задержку (результат выровнен с входом). */
export function runGate(input: Float32Array, cfg: Record<string, unknown> | null, sr = SR) {
  const Ctor = loadProcessors(sr)[GATE_NAME];
  const proc = new Ctor();
  if (cfg) proc.port.onmessage?.({ data: cfg });
  const total = Math.ceil((input.length + GATE_LATENCY_SAMPLES + 128) / 128) * 128;
  const out = new Float32Array(total);
  const padded = new Float32Array(out.length);
  padded.set(input);
  for (let b = 0; b < padded.length; b += 128) {
    const o = new Float32Array(128);
    proc.process([[padded.subarray(b, b + 128)]], [[o]]);
    out.set(o, b);
  }
  return out.subarray(GATE_LATENCY_SAMPLES, GATE_LATENCY_SAMPLES + input.length);
}

// «клавиша»: 1.5–9 кГц, τ = 6 мс; «мышь»: 600–3500 Гц, τ = 10 мс
export const keyClick = (seed: number, amp = 0.3) => clickBurst(seed, 1500, 9000, 6, amp);
export const mouseClick = (seed: number, amp = 0.3) => clickBurst(seed, 600, 3500, 10, amp);

/** Запись «комнаты»: тихий шум и список ударов с событиями, смещёнными как реальная задержка микрофона. */
export function makeRecording(kind: "key" | "mouse", count: number, seed = 1) {
  const len = SR * (count * 0.7 + 1.5);
  const x = new Float32Array(len);
  const r = rng(seed);
  for (let i = 0; i < len; i++) x[i] = r() * 0.0006;
  const events: ClickEvent[] = [];
  for (let k = 0; k < count; k++) {
    const at = Math.floor(SR * (0.8 + k * 0.7));
    addAt(x, kind === "key" ? keyClick(10 + k, 0.2 + 0.1 * r()) : mouseClick(10 + k, 0.2 + 0.1 * r()), at);
    // событие приходит чуть раньше звука (задержка входа ~25 мс) с дрожанием
    events.push({ kind, index: at - Math.floor(SR * (0.025 + 0.01 * r())) });
  }
  return { x, events };
}


/** Розовый шум — «комната» с гулом вентилятора: энергия в основном внизу, как у настоящих помещений. */
export function pinkNoise(len: number, amp: number, seed: number): Float32Array {
  const r = rng(seed);
  const x = new Float32Array(len);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < len; i++) {
    const w = r() * 2;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    x[i] = amp * (b0 + b1 + b2 + w * 0.1848);
  }
  return x;
}

/**
 * Удар с естественным разбросом: каждое нажатие чуть иначе по полосе и длительности (разные клавиши, нажатие и отпускание).
 * `spread` 0 — одинаковые удары, 1 — заметный разброс (согласованность записи ≈ 0.87–0.90).
 */
export function variedClick(seed: number, kind: "key" | "mouse", spread: number, amp: number): Float32Array {
  const r = rng(seed * 7 + 1);
  const u = () => r() * 2; // −1…1
  return kind === "key"
    ? clickBurst(seed, 1800 + u() * 1200 * spread, 7500 + u() * 3000 * spread, 6 * (1 + u() * 0.5 * spread), amp)
    : clickBurst(seed, 700 + u() * 350 * spread, 3200 + u() * 1000 * spread, 9 * (1 + u() * 0.5 * spread), amp);
}

/** Запись образцов с разбросом формы (как `makeRecording`, но удары разные и комната с гулом). */
export function makeVariedRecording(kind: "key" | "mouse", count: number, seed: number, spread: number) {
  const len = SR * (count * 0.7 + 1.5);
  const x = pinkNoise(len, 0.0004, seed);
  const events: ClickEvent[] = [];
  const r = rng(seed);
  for (let k = 0; k < count; k++) {
    const at = Math.floor(SR * (0.8 + k * 0.7));
    addAt(x, variedClick(1000 + k + seed * 50, kind, spread, 0.15 + 0.1 * r()), at);
    events.push({ kind, index: at - Math.floor(SR * (0.025 + 0.01 * r())) });
  }
  return { x, events };
}
