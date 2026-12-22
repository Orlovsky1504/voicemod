// AudioWorklet: подавитель щелчков клавиатуры и мыши + «тап» для записи образцов.
// Загружается через Blob URL вместе с остальными процессорами (сборка остаётся одним HTML-файлом).
//
// Алгоритм (STFT 512 / шаг 64, окно sqrt-Ханна, перекрытие 8×, задержка 511 отсчётов ≈ 10.7 мс при 48 кГц):
//  1. Спектр кадра сворачивается в 64 полосы по 250 Гц (средняя мощность на бин — не зависит от частоты дискретизации).
//  2. «Опора» — мощность по полосам 6–8 кадров назад (≈8–11 мс): до удара там ещё чисто, а голос за такое время почти не меняется.
//     «Избыток» = то, что появилось в полосе сверх опоры (×2).
//  3. Щелчок = резкий избыток энергии, спектральная форма которого похожа на записанный профиль
//     (коэффициент Бхаттачарьи между формой избытка и профилем ≥ порога чувствительности).
//     Для каждого вида (клавиатура, мышь), у которого нет записи, работает универсальный профиль.
//     Избыток сравнивается с фоном только в тех полосах, где он есть: громкая гласная в 1.5–3.5 кГц не прячет щелчок,
//     который в полосах 4–9 кГц на десятки дБ выше фона.
//     Так щелчок отличается от гласной (избыток в низких гармониках) и от тихого фонового шума.
//  4. Пока щелчок «звучит» (время затухания взято из записи), из каждого кадра вычитается оценка щелчка:
//     всё, что в полосе выше опоры (она запоминается в момент удара), ограниченное сверху профилем × масштаб
//     (масштаб — медиана отношения «мощность полосы / профиль», после начала удара он не растёт).
//     Голос, звучавший до удара, остаётся; чистый щелчок гасится до порога.
//  Без щелчка кадр проходит как есть (без обратного БПФ) — звук не искажается.

export const GATE_NAME = "voicemod-click-gate";
export const TAP_NAME = "voicemod-tap";
/** Задержка подавителя в отсчётах (размер окна − 1). */
export const GATE_LATENCY_SAMPLES = 511;

export const CLICK_GATE_SOURCE = /* js */ `
class ClickGate extends AudioWorkletProcessor {
  constructor() {
    super();
    const N = 512, H = 64, K = N / 2 + 1, B = 64, BAND_HZ = 250;
    this.N = N; this.H = H; this.K = K; this.B = B;
    this.mask = N - 1;
    this.win = new Float64Array(N);
    for (let i = 0; i < N; i++) this.win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    // периодическое окно Ханна: сумма w^2 по сдвигам одинакова для любого отсчёта
    let s = 0;
    for (let m = 0; m < N; m += H) s += this.win[(16 + m) % N] * this.win[(16 + m) % N];
    this.olaScale = 1 / s;
    this.cos = new Float64Array(N / 2);
    this.sin = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) { this.cos[i] = Math.cos((2 * Math.PI * i) / N); this.sin[i] = Math.sin((2 * Math.PI * i) / N); }
    this.rev = new Uint16Array(N);
    const bits = Math.log2(N);
    for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); this.rev[i] = r; }
    this.binBand = new Uint8Array(K);
    this.cnt = new Float64Array(B);
    for (let k = 0; k < K; k++) {
      const b = Math.min(B - 1, Math.floor((k * sampleRate) / N / BAND_HZ));
      this.binBand[k] = b; this.cnt[b]++;
    }
    this.re = new Float64Array(N);
    this.im = new Float64Array(N);
    this.inRing = new Float32Array(N);
    this.acc = new Float64Array(N);
    this.t = 0;
    this.x = new Float64Array(B);
    this.hist = new Float64Array(16 * B);
    this.ref = new Float64Array(B);
    this.D = new Float64Array(B);
    this.frozen = new Float64Array(B);
    this.g = new Float64Array(B);
    this.ratios = new Float64Array(B);
    // настройки
    this.strength = 0.8;
    this.sens = 0.5;
    // универсальные профили (без записи): клавиатура и мышь. Запись точнее, но без неё подавитель тоже должен работать
    this.genericKey = this.makeProfile(null, 40, "key");
    this.genericMouse = this.makeProfile(null, 60, "mouse");
    this.cands = [this.genericKey, this.genericMouse];
    // состояние щелчка
    this.active = false;
    this.c = 0;
    this.tpl = null;
    this.holdLeft = 0;
    this.conf = 0;
    this.riseUntil = 0;
    this.clicks = 0;
    this.lastReport = 0;
    this.lastDb = 0;
    this.frameNo = 0;
    this.d1 = 0;
    this.d2 = 0;
    this.trace = null; // для тестов: журнал решений по кадрам
    // «сон»: пока подавитель выключен, БПФ не считается (750 кадров/с впустую). Просыпается по сообщению {sleep:false}
    this.sleep = false;
    this.port.onmessage = (e) => this.configure(e.data);
  }
  // чистый перезапуск после сна: окна и история пусты, первые 16 кадров идут напрямую (обычный прогрев)
  wake() {
    this.inRing.fill(0); this.acc.fill(0); this.hist.fill(0);
    this.t = 0; this.frameNo = 0; this.d1 = 0; this.d2 = 0;
    this.active = false; this.holdLeft = 0; this.conf = 0; this.riseUntil = 0; this.tpl = null;
  }
  // профиль: массив 64 долей (сумма 1) или null — универсальный «щелчок»: клавиатура 1–10 кГц, мышь 0.4–4.5 кГц
  makeProfile(bands, decayMs, kind) {
    const B = this.B;
    const v = new Float64Array(B);
    let sum = 0;
    for (let b = 0; b < B; b++) {
      let w = bands && Number.isFinite(bands[b]) ? Math.max(0, bands[b]) : 0;
      if (!bands) {
        const f = b * 250 + 125;
        if (kind === "mouse") w = f < 250 ? 0.05 : f < 500 ? 0.3 : f < 700 ? 0.8 : f < 3500 ? 1 : f < 5000 ? 0.5 : f < 8000 ? 0.12 : 0.03;
        else w = f < 700 ? 0.02 : f < 1500 ? 0.35 : f < 8000 ? 1 : f < 12000 ? 0.5 : 0.15;
      }
      if (this.cnt[b] === 0) w = 0;
      v[b] = w; sum += w;
    }
    if (sum <= 0) return null;
    let valid = 0;
    for (let b = 0; b < B; b++) { v[b] /= sum; if (v[b] > 0) valid++; }
    const hop = (1000 * this.H) / sampleRate;
    const d = Math.min(200, Math.max(10, decayMs || 40));
    return {
      t: v,
      kind,
      // Универсальный профиль — лишь прикидка формы (реальные щелчки «рваные» по полосам и редко дают сходство выше 0.75),
      // поэтому клавиатуре порог слегка снижен. Универсальная мышь пересекается с речью (0.5–3.5 кГц) — ей порог выше.
      pen: bands ? 0 : kind === "mouse" ? 0.02 : -0.04,
      valid,
      hold: Math.ceil((d * 1.6) / hop),
      // за время затухания мощность щелчка падает на 30 дБ
      decayF: Math.pow(10, (-3 * hop) / d),
    };
  }
  configure(m) {
    if (!m || typeof m !== "object") return;
    if (typeof m.sleep === "boolean" && m.sleep !== this.sleep) {
      this.sleep = m.sleep;
      if (!m.sleep) this.wake();
    }
    if (typeof m.strength === "number") this.strength = Math.min(1, Math.max(0, m.strength));
    if (typeof m.sensitivity === "number") this.sens = Math.min(1, Math.max(0, m.sensitivity));
    if (m.profiles && typeof m.profiles === "object") {
      // записанный профиль точнее универсального, но каждый вид, который не записан, ловится универсальным:
      // иначе при записи только клавиатуры мышь не подавлялась бы совсем (и наоборот)
      const list = [];
      for (const key of ["key", "mouse"]) {
        const p = m.profiles[key];
        const prof = p && Array.isArray(p.bands) ? this.makeProfile(p.bands, p.decayMs, key) : null;
        list.push(prof || (key === "key" ? this.genericKey : this.genericMouse));
      }
      this.cands = list;
    }
  }
  fft(re, im) {
    const N = this.N, rev = this.rev;
    for (let i = 0; i < N; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = N / size;
      for (let i = 0; i < N; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = this.cos[k], wi = -this.sin[k];
          const a = i + j, b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  }
  // сходство форм: коэффициент Бхаттачарьи (1 — совпадают)
  similarity(D, dsum, t) {
    let bc = 0;
    for (let b = 0; b < this.B; b++) if (t[b] > 0 && D[b] > 0) bc += Math.sqrt((D[b] / dsum) * t[b]);
    return bc;
  }
  frame(t1) {
    const N = this.N, K = this.K, B = this.B, re = this.re, im = this.im, win = this.win, x = this.x;
    const start = t1 - N;
    for (let i = 0; i < N; i++) { re[i] = this.inRing[(start + i) & this.mask] * win[i]; im[i] = 0; }
    this.fft(re, im);
    x.fill(0);
    for (let k = 0; k < K; k++) x[this.binBand[k]] += re[k] * re[k] + im[k] * im[k];
    for (let b = 0; b < B; b++) x[b] = this.cnt[b] ? x[b] / this.cnt[b] : 0;
    this.frameNo++;

    // --- опора: максимум из кадров 6–8 назад (история — кольцо из 16 кадров)
    const hist = this.hist, ref = this.ref;
    const slot = this.frameNo & 15;
    for (let b = 0; b < B; b++) hist[slot * B + b] = x[b];
    if (this.frameNo < 16) {
      this.passThrough(start);
      return;
    }
    const s6 = ((this.frameNo - 6) & 15) * B, s7 = ((this.frameNo - 7) & 15) * B, s8 = ((this.frameNo - 8) & 15) * B;
    for (let b = 0; b < B; b++) ref[b] = Math.max(hist[s6 + b], hist[s7 + b], hist[s8 + b]);

    // --- избыток над опорой
    const D = this.D;
    let dsum = 0;
    for (let b = 0; b < B; b++) {
      const d = x[b] - 2 * ref[b];
      D[b] = d > 0 ? d : 0;
      dsum += D[b];
    }
    const sens = this.sens;
    const simThr = 0.88 - 0.24 * sens;
    const onsetThr = 6 - 4 * sens;
    // резкость: удар «взрывает» избыток за 1–2 кадра (≈1–3 мс), а гласные и шипящие нарастают плавно
    const riseThr = 2.6 - 1.2 * sens;
    const sharp = dsum > riseThr * Math.max(this.d2, 1e-3 * dsum);
    this.d2 = this.d1;
    this.d1 = dsum;
    let hit = null;
    let best = 0;
    if (dsum > 2e-5 && (sharp || this.active)) {
      for (const p of this.cands) {
        if (!p) continue;
        // опора считается только в полосах, где щелчок бывает: низкий голос не должен «прятать» щелчок на высоких частотах
        const sigMin = 0.5 / Math.max(1, p.valid);
        let bgIn = 0;
        for (let b = 0; b < B; b++) if (p.t[b] > 0 && D[b] > 0) bgIn += ref[b] * Math.min(1, p.t[b] / sigMin);
        if (dsum <= onsetThr * bgIn) continue;
        const sim = this.similarity(D, dsum, p.t) - p.pen;
        if (sim > best) { best = sim; hit = p; }
      }
      if (best < simThr) hit = null;
    }
    if (this.trace) this.trace.push({ t1, dsum, sharp, best, hit: !!hit, active: this.active });
    if (hit) {
      if (!this.active) {
        // новый щелчок: запоминаем, как звучало до удара (голос вокруг удара остаётся в этой опоре)
        this.clicks++;
        for (let b = 0; b < B; b++) this.frozen[b] = ref[b];
        this.c = 0;
        this.conf = 0;
        this.riseUntil = this.frameNo + 6;
      }
      // уверенность: насколько форма избытка превосходит порог схожести (0 — на грани, 1 — почти точное совпадение с профилем)
      const cf01 = Math.min(1, Math.max(0, (best - simThr) / (0.95 - simThr)));
      if (cf01 > this.conf) this.conf = cf01;
      this.active = true;
      this.tpl = hit;
      this.holdLeft = hit.hold;
    }

    if (!this.active) {
      this.passThrough(start);
      return;
    }

    // --- подавление
    const tpl = this.tpl, tv = tpl.t;
    const sigMin = 0.5 / Math.max(1, tpl.valid);
    const fro = this.frozen, ratios = this.ratios;
    let n = 0;
    for (let b = 0; b < B; b++) {
      if (tv[b] >= sigMin) {
        const p = x[b] - fro[b];
        ratios[n++] = p > 0 ? p / tv[b] : 0;
      }
    }
    for (let i = 1; i < n; i++) { const v = ratios[i]; let j = i - 1; while (j >= 0 && ratios[j] > v) { ratios[j + 1] = ratios[j]; j--; } ratios[j + 1] = v; }
    // Масштаб щелчка — квантиль отношений «мощность полосы / профиль». Медиана (0.5) занижала масштаб, когда щелчок уже профиля
    // (в большинстве полос профиля его просто нет): потолок вычитания обнулялся и щелчок проходил. Для уверенно распознанного
    // щелчка берём верхний квантиль (до 0.9), для пограничных срабатываний (похожих на речь) — по-прежнему медиану.
    const cf = n ? ratios[Math.floor((0.5 + 0.4 * this.conf) * (n - 1))] : 0;
    if (this.frameNo <= this.riseUntil) this.c = Math.max(this.c, cf);
    else {
      const dec = this.c * tpl.decayF;
      if (hit && sharp && cf > 2 * dec) {
        // второй удар поверх хвоста первого (двойной клик, быстрый набор)
        this.clicks++;
        this.c = cf;
        this.riseUntil = this.frameNo + 6;
      } else this.c = Math.min(cf, dec);
    }

    const s = this.strength;
    const fl2 = Math.pow(10, (-(6 + 34 * s)) / 10);
    const alpha = 1.2 + 0.8 * s;
    const g = this.g;
    let minG = 1;
    for (let b = 0; b < B; b++) {
      const xb = x[b];
      if (xb <= 1e-14) { g[b] = 1; continue; }
      // щелчок в полосе = всё, что выше прежнего фона (голос до удара остаётся); сверху ограничено профилем:
      // если в полосе стало намного громче, чем бывает у щелчка, это уже не он (например, начало гласной)
      let est = xb - 1.5 * fro[b];
      if (est < 0) est = 0;
      const cap = 8 * this.c * tv[b];
      if (est > cap) est = cap;
      let q = 1 - (alpha * est) / xb;
      if (q < fl2) q = fl2;
      g[b] = Math.sqrt(q);
      if (g[b] < minG) minG = g[b];
    }
    if (minG < 1) this.lastDb = 20 * Math.log10(minG);
    for (let k = 0; k < K; k++) { const gb = g[this.binBand[k]]; re[k] *= gb; im[k] *= gb; }
    for (let k = 1; k < N / 2; k++) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    this.fft(im, re); // обратное БПФ через обмен re/im (масштаб 1/N — ниже)
    const acc = this.acc, sc = this.olaScale / N;
    for (let i = 0; i < N; i++) acc[(start + i) & this.mask] += re[i] * win[i] * sc;

    if (--this.holdLeft <= 0) this.active = false;
  }
  passThrough(start) {
    const N = this.N, win = this.win, acc = this.acc, sc = this.olaScale;
    for (let i = 0; i < N; i++) {
      const idx = (start + i) & this.mask;
      acc[idx] += this.inRing[idx] * win[i] * win[i] * sc;
    }
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    if (this.sleep) {
      out[0].fill(0);
      for (let c = 1; c < out.length; c++) out[c].fill(0);
      return true;
    }
    const inp = inputs[0] && inputs[0][0];
    const o = out[0];
    const mask = this.mask, H = this.H, N = this.N;
    for (let i = 0; i < o.length; i++) {
      const t = this.t;
      this.inRing[t & mask] = inp ? inp[i] : 0;
      this.t = t + 1;
      if (((t + 1) % H) === 0) this.frame(t + 1);
      const idx = (t - N + 1) & mask;
      if (t >= N - 1) { o[i] = this.acc[idx]; this.acc[idx] = 0; } else o[i] = 0;
    }
    for (let c = 1; c < out.length; c++) out[c].set(o);
    if (this.clicks !== this.lastReport) {
      this.lastReport = this.clicks;
      this.port.postMessage({ type: "stats", clicks: this.clicks, db: Math.round(this.lastDb) });
    }
    return true;
  }
}
registerProcessor("${GATE_NAME}", ClickGate);

// «Тап»: копирует сигнал в главный поток блоками по 1024 отсчёта (запись образцов щелчков)
class VoicemodTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(1024);
    this.n = 0;
  }
  process(inputs, outputs) {
    const inp = inputs[0] && inputs[0][0];
    const len = (outputs[0] && outputs[0][0] && outputs[0][0].length) || 128;
    for (let i = 0; i < len; i++) {
      this.buf[this.n++] = inp ? inp[i] : 0;
      if (this.n === this.buf.length) {
        this.port.postMessage(this.buf.slice());
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor("${TAP_NAME}", VoicemodTap);
`;
