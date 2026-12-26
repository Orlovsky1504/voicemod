import { describe, expect, it } from "vitest";
import { TAP_NAME, GATE_NAME } from "./clickGateWorklet";
import { SR, addAt, clickBurst, db, keyClick, loadProcessors, makeRecording, makeVariedRecording, mouseClick, pinkNoise, rms, rng, runGate, speech, variedClick } from "./clickGate.testutil";
import { analyzeClicks, BANDS, chainSignature, ClickProfiles, describeChain, MIN_CLICKS, sanitizeClickGate, sanitizeProfile, similarity } from "./clickProfile";

describe("профили: проверка данных", () => {
  it("мусор → значения по умолчанию, профиль нормируется", () => {
    const s = sanitizeClickGate({ enabled: "yes", strength: 9, sensitivity: "x", profiles: { key: { bands: [1, 2] }, mouse: 5 } });
    expect(s.enabled).toBe(false);
    expect(s.strength).toBe(1);
    expect(s.sensitivity).toBe(0.5);
    expect(s.profiles.key).toBeNull();
    expect(s.profiles.mouse).toBeNull();
    const p = sanitizeProfile({ bands: Array.from({ length: BANDS }, (_, i) => (i === 3 ? 4 : NaN)), decayMs: 9999, count: 3.7, consistency: 5 });
    expect(p).not.toBeNull();
    expect(p!.bands[3]).toBeCloseTo(1, 9);
    expect(p!.decayMs).toBe(200);
    expect(p!.count).toBe(4);
    expect(p!.consistency).toBe(1);
    expect(sanitizeProfile({ bands: new Array(BANDS).fill(0) })).toBeNull();
  });
});

describe("подпись тракта профиля", () => {
  it("сохраняется и проверяется; мусор отбрасывается", () => {
    const bands = Array.from({ length: BANDS }, (_, i) => (i === 5 ? 1 : 0));
    expect(sanitizeProfile({ bands, via: "native|apo,krisp" })!.via).toBe("native|apo,krisp");
    expect(sanitizeProfile({ bands, via: "<script>" })!.via).toBeUndefined();
    expect(sanitizeProfile({ bands, via: 5 })!.via).toBeUndefined();
    expect(sanitizeProfile({ bands })!.via).toBeUndefined();
  });
  it("подпись не зависит от порядка программ и отсекает лишнее", () => {
    expect(chainSignature("native", ["krisp", "apo"])).toBe("native|apo,krisp");
    expect(chainSignature("browser", [])).toBe("browser|");
    expect(chainSignature("native", ["a b", "apo"])).toBe("native|apo");
    expect(describeChain("native|apo")).toMatch(/Windows.*Equalizer APO/);
    expect(describeChain("browser|")).toMatch(/raw/);
    expect(sanitizeProfile({ bands: Array.from({ length: BANDS }, (_, i) => (i === 5 ? 1 : 0)), via: chainSignature("browser", []) })!.via).toBe("browser|");
  });
});

describe("анализ записи кликов", () => {
  it("клавиатура: профиль строится, события находят звук с задержкой, форма похожа на настоящую", () => {
    const { x, events } = makeRecording("key", 14);
    const a = analyzeClicks(x, SR, events);
    expect(a.profiles.key).not.toBeNull();
    expect(a.profiles.mouse).toBeNull();
    expect(a.accepted.key).toBeGreaterThanOrEqual(12);
    const p = a.profiles.key!;
    expect(p.bands.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 6);
    expect(p.consistency).toBeGreaterThan(0.9);
    // энергия профиля — в полосе 1.5–9 кГц (полосы 6..36)
    const inBand = p.bands.slice(6, 37).reduce((s, v) => s + v, 0);
    expect(inBand).toBeGreaterThan(0.9);
    expect(p.decayMs).toBeGreaterThan(8);
    expect(p.decayMs).toBeLessThan(80);
  });

  it("мышь и клавиатура получают разные профили", () => {
    const k = analyzeClicks(...(([r]) => [r.x, SR, r.events] as const)([makeRecording("key", 10, 3)])).profiles.key!;
    const m = analyzeClicks(...(([r]) => [r.x, SR, r.events] as const)([makeRecording("mouse", 10, 4)])).profiles.mouse!;
    expect(similarity(k.bands, m.bands)).toBeLessThan(0.8);
  });

  it("слишком мало ударов — профиля нет; тишина — события отброшены", () => {
    const few = makeRecording("key", MIN_CLICKS - 2);
    expect(analyzeClicks(few.x, SR, few.events).profiles.key).toBeNull();
    const silent = new Float32Array(SR * 5);
    for (let i = 0; i < silent.length; i++) silent[i] = 1e-5 * Math.sin(i);
    const a = analyzeClicks(silent, SR, [{ kind: "key", index: SR }, { kind: "key", index: SR * 2 }]);
    expect(a.accepted.key).toBe(0);
    expect(a.rejected.quiet).toBe(2);
  });
});

describe("подавитель щелчков (worklet)", () => {
  const seconds = 6;
  const len = SR * seconds;
  const recKey = analyzeClicks(...(([r]) => [r.x, SR, r.events] as const)([makeRecording("key", 14, 7)]));
  const recMouse = analyzeClicks(...(([r]) => [r.x, SR, r.events] as const)([makeRecording("mouse", 14, 8)]));
  const profiles: ClickProfiles = { key: recKey.profiles.key, mouse: recMouse.profiles.mouse };
  const cfg = { strength: 0.8, sensitivity: 0.5, profiles };

  it("тихие щелчки (−60 дБFS в тихой комнате) тоже подавляются — порог не привязан к абсолютному уровню", () => {
    const x = new Float32Array(SR * 3);
    const r = rng(5);
    for (let i = 0; i < x.length; i++) x[i] = r() * 0.00005;
    const at = SR;
    addAt(x, keyClick(1, 0.001), at);
    const y = runGate(x, cfg);
    expect(db(rms(y, at, at + 0.03 * SR)) - db(rms(x, at, at + 0.03 * SR))).toBeLessThan(-15);
  });

  it("шум любого уровня (в том числе почти цифровая тишина) не даёт ложных срабатываний", () => {
    for (const a of [1e-6, 5e-5, 6e-4, 0.05]) {
      const x = new Float32Array(SR * 5);
      const r = rng(11);
      for (let i = 0; i < x.length; i++) x[i] = r() * a * 2;
      const y = runGate(x, { strength: 1, sensitivity: 1, profiles });
      expect(db(rms(y, SR, 4 * SR)) - db(rms(x, SR, 4 * SR))).toBeGreaterThan(-0.5);
    }
  });

  it("тишина + щелчки: щелчки подавляются сильно, шум комнаты не трогается", () => {
    const x = new Float32Array(len);
    const r = rng(5);
    for (let i = 0; i < len; i++) x[i] = r() * 0.0006;
    const at = [1.0, 1.8, 2.6, 3.5, 4.4].map((s) => Math.floor(s * SR));
    at.forEach((p, i) => addAt(x, i % 2 ? mouseClick(100 + i) : keyClick(100 + i), p));
    const y = runGate(x, cfg);
    for (const p of at) {
      const before = rms(x, p, p + 0.03 * SR);
      const after = rms(y, p, p + 0.03 * SR);
      expect(db(after) - db(before)).toBeLessThan(-15);
    }
    // шум комнаты между щелчками практически не изменился
    const q = rms(y, 0.2 * SR, 0.8 * SR) / rms(x, 0.2 * SR, 0.8 * SR);
    expect(db(q)).toBeGreaterThan(-1);
    expect(db(q)).toBeLessThan(1);
  });

  it("щелчки поверх речи: щелчок гасится, речь вокруг остаётся", () => {
    const sp = speech(len, 2);
    const x = Float32Array.from(sp);
    const r = rng(6);
    for (let i = 0; i < len; i++) x[i] += r() * 0.0006;
    const at = [1.2, 2.3, 3.4, 4.5].map((s) => Math.floor(s * SR));
    at.forEach((p, i) => addAt(x, i % 2 ? mouseClick(200 + i, 0.35) : keyClick(200 + i, 0.35), p));
    const y = runGate(x, cfg);
    for (const p of at) {
      // ошибка относительно «чистой речи» в окне щелчка: без подавителя — большая, с ним — заметно меньше
      const err = (sig: Float32Array) => {
        let s = 0;
        for (let i = p; i < p + 0.03 * SR; i++) s += (sig[i] - sp[i]) ** 2;
        return Math.sqrt(s / (0.03 * SR));
      };
      expect(db(err(y)) - db(err(x))).toBeLessThan(-8);
    }
    // вдали от щелчков речь не искажается (SNR относительно оригинала)
    const quiet = [[0.3, 1.0], [1.6, 2.1], [2.7, 3.2], [3.8, 4.3], [4.8, 5.8]];
    for (const [a, b] of quiet) {
      let sn = 0;
      let er = 0;
      for (let i = Math.floor(a * SR); i < Math.floor(b * SR); i++) {
        sn += sp[i] ** 2;
        er += (y[i] - sp[i]) ** 2;
      }
      expect(10 * Math.log10(sn / er)).toBeGreaterThan(20);
    }
  });

  it("речь без щелчков проходит почти без изменений (нет ложных срабатываний)", () => {
    const sp = speech(len, 3);
    const r = rng(9);
    const x = Float32Array.from(sp, (v) => v + r() * 0.0006);
    const y = runGate(x, cfg);
    const skip = Math.floor(0.3 * SR);
    let sn = 0;
    let er = 0;
    for (let i = skip; i < len; i++) {
      sn += x[i] ** 2;
      er += (y[i] - x[i]) ** 2;
    }
    expect(10 * Math.log10(sn / er)).toBeGreaterThan(20);
  });

  it("без записанных профилей работает универсальный профиль", () => {
    const x = new Float32Array(len);
    const r = rng(11);
    for (let i = 0; i < len; i++) x[i] = r() * 0.0006;
    const at = [1.0, 2.0, 3.0].map((s) => Math.floor(s * SR));
    at.forEach((p, i) => addAt(x, keyClick(300 + i), p));
    const y = runGate(x, { strength: 0.8, sensitivity: 0.7 });
    for (const p of at) expect(db(rms(y, p, p + 0.03 * SR)) - db(rms(x, p, p + 0.03 * SR))).toBeLessThan(-10);
  });

  it("сила 0 щадит сильнее, чем сила 1", () => {
    const x = new Float32Array(len);
    const r = rng(12);
    for (let i = 0; i < len; i++) x[i] = r() * 0.0006;
    const p = SR;
    addAt(x, keyClick(400), p);
    const weak = runGate(x, { ...cfg, strength: 0 });
    const strong = runGate(x, { ...cfg, strength: 1 });
    expect(rms(strong, p, p + 0.03 * SR)).toBeLessThan(rms(weak, p, p + 0.03 * SR));
  });

  it("быстрая печать и двойной клик: каждый удар в серии гасится", () => {
    const x = new Float32Array(len);
    const r = rng(21);
    for (let i = 0; i < len; i++) x[i] = r() * 0.0006;
    // серия клавиш с шагом 55 мс и двойной клик мышью (110 мс)
    const keys = [0, 1, 2, 3, 4].map((k) => Math.floor((1 + k * 0.055) * SR));
    keys.forEach((p, i) => addAt(x, keyClick(500 + i), p));
    const dbl = [Math.floor(3 * SR), Math.floor(3.11 * SR)];
    dbl.forEach((p, i) => addAt(x, mouseClick(600 + i), p));
    const y = runGate(x, cfg);
    for (const p of [...keys, ...dbl]) {
      const before = rms(x, p, p + 0.02 * SR);
      const after = rms(y, p, p + 0.02 * SR);
      expect(db(after) - db(before)).toBeLessThan(-12);
    }
  });

  it("максимальная чувствительность и сила: речь без щелчков всё ещё цела", () => {
    const sp = speech(len, 4);
    const r = rng(13);
    const x = Float32Array.from(sp, (v) => v + r() * 0.0006);
    const y = runGate(x, { ...cfg, strength: 1, sensitivity: 1 });
    let sn = 0;
    let er = 0;
    for (let i = Math.floor(0.3 * SR); i < len; i++) {
      sn += x[i] ** 2;
      er += (y[i] - x[i]) ** 2;
    }
    expect(10 * Math.log10(sn / er)).toBeGreaterThan(15);
  });

  it("44.1 кГц: профиль, записанный на 48 кГц, работает (полосы заданы в герцах)", () => {
    const sr = 44100;
    const n = sr * 3;
    const x = new Float32Array(n);
    const r = rng(15);
    for (let i = 0; i < n; i++) x[i] = r() * 0.0006;
    const at = [1.0, 2.0].map((s) => Math.floor(s * sr));
    at.forEach((p, i) => addAt(x, clickBurst(700 + i, 1500, 9000, 6, 0.3, sr), p));
    const y = runGate(x, cfg, sr);
    for (const p of at) expect(db(rms(y, p, p + 0.03 * sr)) - db(rms(x, p, p + 0.03 * sr))).toBeLessThan(-12);
  });

  it("задержка ровно GATE_LATENCY_SAMPLES, до первого щелчка сигнал совпадает", () => {
    const x = Float32Array.from({ length: SR }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR));
    const y = runGate(x, cfg);
    let maxErr = 0;
    for (let i = 4000; i < SR - 2000; i++) maxErr = Math.max(maxErr, Math.abs(y[i] - x[i]));
    expect(maxErr).toBeLessThan(2e-3);
  });

  it("частота 44.1 кГц и мусор в настройках не ломают процессор", () => {
    const sr = 44100;
    const Ctor = loadProcessors(sr)[GATE_NAME];
    const proc = new Ctor();
    for (const bad of [null, 5, "x", { profiles: 7 }, { profiles: { key: { bands: [NaN, 1] } } }, { strength: NaN, sensitivity: "a" }]) {
      proc.port.onmessage?.({ data: bad });
    }
    const o = new Float32Array(128);
    for (let b = 0; b < 200; b++) proc.process([[new Float32Array(128).fill(0.1)]], [[o]]);
    expect(Number.isFinite(o[0])).toBe(true);
    // без входа (отключённый узел) — тоже не падает
    expect(proc.process([[]], [[o]])).toBe(true);
  });

  it("удары разной формы (естественный разброс): гасятся почти все, а не только «типичные»", () => {
    // Регрессия: масштаб щелчка считался по медиане полос профиля. Если удар уже профиля (его нет в большинстве полос),
    // медиана была ≈ 0, потолок вычитания обнулялся, и щелчок, распознанный верно, проходил почти целиком.
    for (const kind of ["key", "mouse"] as const) {
      const rec = makeVariedRecording(kind, 14, 3, 1);
      const prof = analyzeClicks(rec.x, SR, rec.events).profiles[kind];
      expect(prof).not.toBeNull();
      const profs: ClickProfiles = { key: kind === "key" ? prof : null, mouse: kind === "mouse" ? prof : null };
      const x = pinkNoise(SR * 12, 0.0008, 9);
      const at = Array.from({ length: 14 }, (_, i) => Math.floor(SR * (0.6 + i * 0.8)));
      at.forEach((p, i) => addAt(x, variedClick(5000 + i, kind, 1, 0.2), p));
      const y = runGate(x, { strength: 0.8, sensitivity: 0.5, profiles: profs });
      const att = at.map((p) => db(rms(y, p, p + 0.03 * SR)) - db(rms(x, p, p + 0.03 * SR))).sort((a, b) => a - b);
      expect(att.filter((v) => v > -10).length).toBeLessThanOrEqual(2);
      expect(att[7]).toBeLessThan(-18); // медиана
    }
  });

  it("быстрая печать (12 нажатий/с) на фоне гула комнаты: ни один удар не проходит", () => {
    const x = pinkNoise(SR * 5, 0.0006, 2);
    const at: number[] = [];
    for (let t = 1; t < 4.5; t += 0.083) at.push(Math.floor(t * SR));
    at.forEach((p, i) => addAt(x, keyClick(500 + i, 0.2), p));
    const y = runGate(x, cfg);
    for (const p of at) expect(db(rms(y, p, p + 0.02 * SR)) - db(rms(x, p, p + 0.02 * SR))).toBeLessThan(-20);
  });

  it("речь с шумом комнаты и профилем с разбросом: речь без щелчков остаётся целой", () => {
    const len8 = SR * 8;
    const sp = speech(len8, 3);
    const n = pinkNoise(len8, 0.0006, 2);
    const x = Float32Array.from(sp, (v, i) => v + n[i]);
    const rk = makeVariedRecording("key", 14, 3, 1);
    const rm = makeVariedRecording("mouse", 14, 3, 1);
    const profs: ClickProfiles = { key: analyzeClicks(rk.x, SR, rk.events).profiles.key, mouse: analyzeClicks(rm.x, SR, rm.events).profiles.mouse };
    const y = runGate(x, { strength: 0.8, sensitivity: 0.5, profiles: profs });
    let sn = 0;
    let er = 0;
    for (let i = SR; i < len8; i++) {
      sn += sp[i] ** 2;
      er += (y[i] - sp[i]) ** 2;
    }
    expect(10 * Math.log10(sn / er)).toBeGreaterThan(22);
  });

  it("универсальный профиль ловит и мышь (раньше мышь без записи не подавлялась вообще)", () => {
    const x = pinkNoise(SR * 6, 0.0004, 4);
    const at = Array.from({ length: 5 }, (_, i) => Math.floor(SR * (0.8 + i * 1.0)));
    at.forEach((p, i) => addAt(x, mouseClick(800 + i, 0.25), p));
    const y = runGate(x, { strength: 0.8, sensitivity: 0.5, profiles: { key: null, mouse: null } });
    for (const p of at) expect(db(rms(y, p, p + 0.03 * SR)) - db(rms(x, p, p + 0.03 * SR))).toBeLessThan(-12);
  });

  it("записан только один вид: второй ловится универсальным профилем (а не проходит насквозь)", () => {
    const rk = makeVariedRecording("key", 14, 7, 0.6);
    const keyOnly: ClickProfiles = { key: analyzeClicks(rk.x, SR, rk.events).profiles.key, mouse: null };
    expect(keyOnly.key).not.toBeNull();
    const x = pinkNoise(SR * 6, 0.0004, 4);
    const at = Array.from({ length: 5 }, (_, i) => Math.floor(SR * (0.8 + i * 1.0)));
    at.forEach((p, i) => addAt(x, mouseClick(900 + i, 0.25), p));
    const y = runGate(x, { strength: 0.8, sensitivity: 0.5, profiles: keyOnly });
    for (const p of at) expect(db(rms(y, p, p + 0.03 * SR)) - db(rms(x, p, p + 0.03 * SR))).toBeLessThan(-12);
  });

  it("клавиша поверх громкой речи (≈ −20 дБFS): щелчок распознаётся, а не теряется из-за порога по фону", () => {
    // Регрессия: порог «резкости» сравнивал избыток с фоном по ВСЕМ полосам профиля, и громкие форманты речи
    // (1.5–3.5 кГц) прятали щелчок, хотя в полосах 4–9 кГц он был на десятки дБ выше фона.
    const len8 = SR * 8;
    const sp = speech(len8, 3);
    const base = pinkNoise(len8, 0.0004, 5);
    for (let i = 0; i < len8; i++) base[i] += sp[i] * 2;
    const x = Float32Array.from(base);
    const at = Array.from({ length: 10 }, (_, i) => Math.floor(SR * (1 + i * 0.7)) + 17 * i);
    const cl = at.map((_, i) => variedClick(200 + i, "key", 0.6, 0.2));
    at.forEach((p, i) => addAt(x, cl[i], p));
    const y = runGate(x, { strength: 0.8, sensitivity: 0.5, profiles: { key: null, mouse: null } });
    // остаток щелчка = (выход − чистая речь) относительно энергии самого щелчка
    const resid = at
      .map((p, i) => {
        let e0 = 0;
        let e1 = 0;
        for (let k = 0; k < cl[i].length; k++) {
          e0 += cl[i][k] ** 2;
          e1 += (y[p + k] - base[p + k]) ** 2;
        }
        return 10 * Math.log10(e1 / e0);
      })
      .sort((a, b) => a - b);
    expect(resid[5]).toBeLessThan(-6); // медиана; на v1.12.3 — ≈ 0 дБ
    expect(resid.filter((v) => v < -3).length).toBeGreaterThanOrEqual(7);
  });

  it("универсальные профили (клавиатура + мышь) не портят речь без щелчков", () => {
    const len8 = SR * 8;
    const sp = speech(len8, 3);
    const n = pinkNoise(len8, 0.0004, 5);
    for (const gain of [1, 2]) {
      const x = Float32Array.from(sp, (v, i) => v * gain + n[i]);
      const y = runGate(x, { strength: 0.8, sensitivity: 0.5, profiles: { key: null, mouse: null } });
      let sn = 0;
      let er = 0;
      for (let i = SR; i < len8; i++) {
        sn += x[i] ** 2;
        er += (y[i] - x[i]) ** 2;
      }
      expect(10 * Math.log10(sn / Math.max(er, 1e-20))).toBeGreaterThan(25);
    }
  });

  it("«тап» копирует сигнал блоками", () => {
    const Tap = loadProcessors()[TAP_NAME];
    const tap = new Tap();
    const posted: Float32Array[] = [];
    tap.port.postMessage = (m) => posted.push(m as Float32Array);
    for (let b = 0; b < 16; b++) tap.process([[new Float32Array(128).fill(b)]], [[new Float32Array(128)]]);
    expect(posted.length).toBe(2);
    expect(posted[0].length).toBe(1024);
    expect(posted[0][0]).toBe(0);
    expect(posted[1][0]).toBe(8);
  });
});

describe("сон подавителя (выключен — БПФ не считается)", () => {
  const feed = (proc: ReturnType<typeof makeProc>, input: Float32Array) => {
    const n = Math.floor(input.length / 128) * 128; // процессор получает целые блоки по 128
    const out = new Float32Array(n);
    for (let b = 0; b < n; b += 128) {
      const o = new Float32Array(128);
      proc.process([[input.subarray(b, b + 128)]], [[o]]);
      out.set(o, b);
    }
    return out;
  };
  const makeProc = () => new (loadProcessors()[GATE_NAME])();

  it("во сне выдаёт тишину и не падает", () => {
    const p = makeProc();
    p.port.onmessage?.({ data: { sleep: true } });
    const out = feed(p, speech(SR / 2, 3));
    expect(rms(out, 0, out.length)).toBe(0);
  });

  it("после пробуждения голос проходит так же, как у свежего обработчика", () => {
    const sig = speech(SR, 5);
    const fresh = feed(makeProc(), sig);
    const p = makeProc();
    p.port.onmessage?.({ data: { sleep: true } });
    feed(p, speech(SR / 4, 9)); // поспал под другой звук
    p.port.onmessage?.({ data: { sleep: false } });
    const woke = feed(p, sig);
    for (let i = 0; i < woke.length; i++) expect(woke[i]).toBeCloseTo(fresh[i], 6);
  });
});
