// Профили звуков клавиатуры и мыши: структура, проверка данных из localStorage и анализ записи.
//
// Запись: пользователь нажимает клавиши / кликает мышью, а приложение одновременно записывает микрофон и фиксирует
// время каждого события (keydown/keyup, mousedown/mouseup). По событиям находится реальный момент звука в записи,
// из него берётся спектральная «форма» удара и время затухания. Среднее по всем ударам — профиль.

import { hostOs } from "@/utils/platform";
import { getProcessor, isProcessorId } from "./external";
import { clampNum, isRecord } from "@/utils/safe";

export type ClickKind = "key" | "mouse";

/** Параметры анализа — те же, что в AudioWorklet-подавителе (clickGateWorklet.ts). */
export const FFT_N = 512;
export const HOP = 64;
export const BANDS = 64;
export const BAND_HZ = 250;
/** Минимум принятых ударов для построения профиля. */
export const MIN_CLICKS = 5;
/**
 * Задержка микрофона постоянна, поэтому настоящие удары идут за нажатиями почти с одним и тем же сдвигом: у не менее чем
 * `TIMING_SHARE` звуков он совпадает с общим с точностью ±`TIMING_TOLERANCE_MS`. Посторонние звуки (писк, музыка, капли)
 * попадают в окно поиска где придётся — и раньше такая запись объявлялась «чётким образцом», потому что сами звуки похожи.
 */
export const TIMING_TOLERANCE_MS = 20;
export const TIMING_SHARE = 0.75;

export interface ClickProfile {
  /** Спектральная форма: доля средней мощности в каждой из 64 полос по 250 Гц (сумма = 1). */
  bands: number[];
  /** За сколько мс звук удара затухает на 25 дБ. */
  decayMs: number;
  /** Сколько ударов вошло в профиль. */
  count: number;
  /** Насколько удары похожи друг на друга, 0..1 (низкое значение — в записи был посторонний шум или голос). */
  consistency: number;
  /**
   * Каким трактом записан образец: «режим захвата|внешняя обработка до приложения», например `native|apo,krisp`.
   * Спектр удара зависит от того, что стоит на микрофоне (Equalizer APO, Krisp…) и читает ли его Windows или браузер (raw):
   * профиль, снятый в одном тракте, хуже работает в другом.
   */
  via?: string;
}

export interface ClickProfiles {
  key: ClickProfile | null;
  mouse: ClickProfile | null;
}

export interface ClickGateSettings {
  enabled: boolean;
  /** Сила подавления 0..1. */
  strength: number;
  /** Чувствительность обнаружения 0..1 (выше — ловит больше, но может задеть голос). */
  sensitivity: number;
  profiles: ClickProfiles;
}

export const DEFAULT_CLICK_GATE: ClickGateSettings = {
  enabled: false,
  strength: 0.8,
  sensitivity: 0.5,
  profiles: { key: null, mouse: null },
};

export function sanitizeProfile(raw: unknown): ClickProfile | null {
  if (!isRecord(raw) || !Array.isArray(raw.bands) || raw.bands.length !== BANDS) return null;
  const bands = raw.bands.map((v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0));
  const sum = bands.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return null;
  return {
    bands: bands.map((v) => v / sum),
    decayMs: clampNum(raw.decayMs, 10, 200, 40),
    count: Math.round(clampNum(raw.count, 0, 9999, 0)),
    consistency: clampNum(raw.consistency, 0, 1, 0),
    ...(typeof raw.via === "string" && /^[a-z]{1,16}\|[a-z,]{0,80}$/.test(raw.via) ? { via: raw.via } : {}),
  };
}

/** Подпись тракта микрофона для профиля (см. `ClickProfile.via`). `pre` — id программ, стоящих до приложения. */
export function chainSignature(mode: "native" | "browser", pre: readonly string[]): string {
  return `${mode}|${[...pre].filter((x) => /^[a-z]+$/.test(x)).sort().join(",")}`;
}

/** Описание подписи тракта для интерфейса. */
export function describeChain(sig: string): string {
  const [mode, pre = ""] = sig.split("|");
  // raw-режим и Equalizer APO есть только в Windows
  const m = mode === "native" ? "чтение через Windows (APO не обходятся)" : hostOs() === "windows" ? "raw-режим браузера (APO обходятся)" : "чтение браузером";
  return pre ? `${m}, до приложения: ${pre.split(",").map((id) => (isProcessorId(id) ? getProcessor(id).name : id)).join(", ")}` : m;
}

export function sanitizeClickGate(raw: unknown): ClickGateSettings {
  const src = isRecord(raw) ? raw : {};
  const prof = isRecord(src.profiles) ? src.profiles : {};
  return {
    enabled: src.enabled === true,
    strength: clampNum(src.strength, 0, 1, DEFAULT_CLICK_GATE.strength),
    sensitivity: clampNum(src.sensitivity, 0, 1, DEFAULT_CLICK_GATE.sensitivity),
    profiles: { key: sanitizeProfile(prof.key), mouse: sanitizeProfile(prof.mouse) },
  };
}

/** Сообщение для процессора-подавителя. */
export function gateMessage(s: ClickGateSettings) {
  return { strength: s.strength, sensitivity: s.sensitivity, profiles: s.profiles };
}

// ---------------------------------------------------------------------------------------------------------------------
// БПФ и полосы

const COS = new Float64Array(FFT_N / 2);
const SIN = new Float64Array(FFT_N / 2);
const REV = new Uint16Array(FFT_N);
const WIN = new Float64Array(FFT_N);
for (let i = 0; i < FFT_N / 2; i++) {
  COS[i] = Math.cos((2 * Math.PI * i) / FFT_N);
  SIN[i] = Math.sin((2 * Math.PI * i) / FFT_N);
}
for (let i = 0; i < FFT_N; i++) {
  let r = 0;
  for (let b = 0; b < 9; b++) if (i & (1 << b)) r |= 1 << (8 - b);
  REV[i] = r;
  WIN[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_N));
}

export function fft(re: Float64Array, im: Float64Array) {
  const n = FFT_N;
  for (let i = 0; i < n; i++) {
    const j = REV[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const wr = COS[k];
        const wi = -SIN[k];
        const a = i + j;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

/** Средняя мощность на бин в каждой из 64 полос для кадра из 512 отсчётов, начиная с `start` (за краями — тишина). */
export function bandPower(x: Float32Array, start: number, sampleRate: number): { bands: Float64Array; total: number } {
  const re = new Float64Array(FFT_N);
  const im = new Float64Array(FFT_N);
  for (let i = 0; i < FFT_N; i++) {
    const idx = start + i;
    re[i] = idx >= 0 && idx < x.length ? x[idx] * WIN[i] : 0;
  }
  fft(re, im);
  const bands = new Float64Array(BANDS);
  const cnt = new Float64Array(BANDS);
  for (let k = 0; k <= FFT_N / 2; k++) {
    const b = Math.min(BANDS - 1, Math.floor((k * sampleRate) / FFT_N / BAND_HZ));
    bands[b] += re[k] * re[k] + im[k] * im[k];
    cnt[b]++;
  }
  let total = 0;
  for (let b = 0; b < BANDS; b++) {
    bands[b] = cnt[b] ? bands[b] / cnt[b] : 0;
    total += bands[b];
  }
  return { bands, total };
}

/** Коэффициент Бхаттачарьи двух неотрицательных векторов, нормированных на сумму 1 (1 — формы совпадают). */
export function similarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < a.length; i++) { sa += a[i]; sb += b[i]; }
  if (!(sa > 0) || !(sb > 0)) return 0;
  let bc = 0;
  for (let i = 0; i < a.length; i++) bc += Math.sqrt((a[i] / sa) * (b[i] / sb));
  return bc;
}

// ---------------------------------------------------------------------------------------------------------------------
// Анализ записи

export interface ClickEvent {
  kind: ClickKind;
  /** Позиция события в записи (отсчёты). Реальный звук будет немного позже — он ищется рядом. */
  index: number;
}

export interface ClickAnalysis {
  profiles: ClickProfiles;
  /** Принятые удары по видам. */
  accepted: Record<ClickKind, number>;
  /** Отброшенные события и причина. */
  rejected: { quiet: number; overlap: number };
  /** Звуки найдены, но не привязаны ко времени нажатий — это не они; профиль такого вида не строится. */
  offBeat: Record<ClickKind, boolean>;
  /** Уровень шума в комнате, дБFS (RMS за 1 мс, 30-й процентиль). */
  noiseDb: number;
}

interface Hit {
  kind: ClickKind;
  onset: number;
  peak: number;
  shape: Float64Array;
  decayMs: number | null;
}

function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor((s.length - 1) / 2)];
}

/**
 * Строит профили клавиатуры и мыши из записи микрофона и списка событий.
 * События не обязаны точно совпадать со звуком: он ищется в окне −30…+250 мс (задержка микрофона, джиттер).
 */
export function analyzeClicks(samples: Float32Array, sampleRate: number, events: ClickEvent[]): ClickAnalysis {
  const blk = Math.max(8, Math.round(sampleRate / 1000)); // блок 1 мс
  const nb = Math.floor(samples.length / blk);
  const e = new Float64Array(nb); // энергия блока после предыскажения (убирает гул и низкий шум)
  let prev = 0;
  for (let j = 0; j < nb; j++) {
    let s = 0;
    for (let i = j * blk; i < (j + 1) * blk; i++) {
      const d = samples[i] - 0.95 * prev;
      prev = samples[i];
      s += d * d;
    }
    e[j] = s / blk;
  }
  const sorted = Array.from(e).sort((a, b) => a - b);
  const floor = Math.max(sorted[Math.floor(sorted.length * 0.3)] || 0, 1e-12);
  let rawRms = 0;
  {
    const q = sorted[Math.floor(sorted.length * 0.3)] || 0;
    rawRms = Math.sqrt(q / 2);
  }
  const noiseDb = 20 * Math.log10(Math.max(rawRms, 1e-6));

  const accepted: Record<ClickKind, number> = { key: 0, mouse: 0 };
  const rejected = { quiet: 0, overlap: 0 };
  const offBeat: Record<ClickKind, boolean> = { key: false, mouse: false };
  const hits: Hit[] = [];
  const mean = (from: number, to: number) => {
    from = Math.max(0, from);
    to = Math.min(nb, to);
    if (to <= from) return 0;
    let s = 0;
    for (let j = from; j < to; j++) s += e[j];
    return s / (to - from);
  };

  for (const ev of events) {
    const c = Math.round(ev.index / blk);
    const from = Math.max(6, c - 30);
    const to = Math.min(nb - 12, c + 250);
    let found = -1;
    for (let j = from; j < to; j++) {
      if (e[j] >= 12 * floor && e[j] >= 3 * mean(j - 5, j) && e[j] > 1e-9) { found = j; break; }
    }
    if (found < 0) { rejected.quiet++; continue; }
    // вершина удара — в ближайших 8 мс, начало — шаг назад, пока энергия не упадёт на 20 дБ
    let pk = found;
    for (let j = found; j < found + 8 && j < nb; j++) if (e[j] > e[pk]) pk = j;
    let on = found;
    while (on > 0 && found - on < 8 && e[on - 1] > e[pk] * 0.01) on--;
    // перед ударом должна быть тишина — иначе это хвост предыдущего звука
    if (mean(on - 15, on - 2) > 0.1 * e[pk]) { rejected.overlap++; continue; }
    hits.push({ kind: ev.kind, onset: on * blk, peak: e[pk], shape: new Float64Array(BANDS), decayMs: null });
  }

  // два события, попавшие в один и тот же звук (быстрый набор) — оба отбрасываем: непонятно, чей это удар
  hits.sort((a, b) => a.onset - b.onset);
  // Один и тот же звук, найденный дважды, — не наложение. Так бывает при задержке микрофона: тихое отпускание клавиши
  // «находит» удар своего же нажатия, и раньше выбрасывались оба — ни один образец не принимался.
  for (let i = hits.length - 1; i > 0; i--) {
    if (hits[i].kind === hits[i - 1].kind && hits[i].onset - hits[i - 1].onset <= 0.003 * sampleRate) {
      hits.splice(i, 1);
      rejected.quiet++; // у этого события своего звука нет
    }
  }
  const keep: Hit[] = [];
  for (let i = 0; i < hits.length; i++) {
    const near = (i > 0 && hits[i].onset - hits[i - 1].onset < 0.015 * sampleRate) || (i < hits.length - 1 && hits[i + 1].onset - hits[i].onset < 0.015 * sampleRate);
    if (near) rejected.overlap++;
    else keep.push(hits[i]);
  }

  for (let i = 0; i < keep.length; i++) {
    const h = keep[i];
    // форма: энергетически взвешенная сумма нормированных спектров кадров вокруг начала удара
    let w = 0;
    for (let j = 0; j < 6; j++) {
      const { bands, total } = bandPower(samples, h.onset - 192 + j * HOP, sampleRate);
      if (!(total > 0)) continue;
      for (let b = 0; b < BANDS; b++) h.shape[b] += bands[b]; // сумма ненормированных = вес по энергии
      w += total;
    }
    if (w > 0) for (let b = 0; b < BANDS; b++) h.shape[b] /= w;
    // затухание: до падения на 25 дБ от вершины; если следующий удар близко — не измеряем
    const nextOnset = i + 1 < keep.length ? keep[i + 1].onset : Infinity;
    const j0 = Math.floor(h.onset / blk);
    if (nextOnset - h.onset > 0.2 * sampleRate) {
      let pj = j0;
      for (let j = j0; j < j0 + 10 && j < nb; j++) if (e[j] > e[pj]) pj = j;
      const lim = e[pj] * Math.pow(10, -2.5);
      let end = pj;
      while (end < nb && end - j0 < 200 && mean(end, end + 3) > lim) end++;
      h.decayMs = end - j0;
    }
  }

  const build = (kind: ClickKind): ClickProfile | null => {
    const list = keep.filter((h) => h.kind === kind && h.shape.some((v) => v > 0));
    accepted[kind] = list.length;
    if (list.length < MIN_CLICKS) return null;
    const tol = (TIMING_TOLERANCE_MS / 1000) * sampleRate;
    // чей это звук, заранее неизвестно (при задержке его «находит» и соседнее событие) — берём сдвиги ко всем событиям рядом
    const lags = list.map((h) =>
      events.filter((ev) => ev.kind === kind).map((ev) => h.onset - ev.index).filter((l) => l >= -0.04 * sampleRate && l <= 0.26 * sampleRate),
    );
    const fitting = (lag: number) => lags.filter((own) => own.some((l) => Math.abs(l - lag) <= tol)).length;
    if (Math.max(...lags.flat().map(fitting)) < TIMING_SHARE * list.length) {
      offBeat[kind] = true;
      return null;
    }
    const avg = new Float64Array(BANDS);
    for (const h of list) {
      let s = 0;
      for (let b = 0; b < BANDS; b++) s += h.shape[b];
      for (let b = 0; b < BANDS; b++) avg[b] += h.shape[b] / s;
    }
    let sum = 0;
    for (let b = 0; b < BANDS; b++) sum += avg[b];
    for (let b = 0; b < BANDS; b++) avg[b] /= sum;
    const consistency = list.reduce((a, h) => a + similarity(h.shape, avg), 0) / list.length;
    const decays = list.map((h) => h.decayMs).filter((d): d is number => d !== null);
    return {
      bands: Array.from(avg),
      decayMs: Math.min(200, Math.max(10, decays.length ? median(decays) : 40)),
      count: list.length,
      consistency: Math.min(1, Math.max(0, consistency)),
    };
  };

  const key = build("key");
  const mouse = build("mouse");
  return { profiles: { key, mouse }, accepted, rejected, offBeat, noiseDb };
}
