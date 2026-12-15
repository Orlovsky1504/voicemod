// Параметрический эквалайзер, совместимый с Equalizer APO.
// Формулы биквадов — RBJ Audio EQ Cookbook (так же считает и Equalizer APO, и Web Audio).

export type FilterType = "PK" | "LSC" | "HSC" | "LP" | "HP" | "NO";

export interface Band {
  id: number;
  enabled: boolean;
  type: FilterType;
  freq: number; // Hz
  gain: number; // dB (для PK / LSC / HSC)
  q: number;
}

export interface EqState {
  preamp: number; // dB
  autoPreamp: boolean; // автоматически снижать преамп, чтобы не было клиппинга
  bands: Band[];
}

export const FILTER_LABELS: Record<FilterType, string> = {
  PK: "Колокол (PK)",
  LSC: "Нижняя полка (LSC)",
  HSC: "Верхняя полка (HSC)",
  LP: "Фильтр НЧ (LP)",
  HP: "Фильтр ВЧ (HP)",
  NO: "Режекторный (NO)",
};

export const SHELF_Q = Math.SQRT1_2;
export const hasGain = (t: FilterType) => t === "PK" || t === "LSC" || t === "HSC";
export const hasQ = (t: FilterType) => t === "PK" || t === "LP" || t === "HP" || t === "NO";

let uid = 1;
export const nextId = () => uid++;

export function makeBand(partial: Partial<Band> = {}): Band {
  return { id: nextId(), enabled: true, type: "PK", freq: 1000, gain: 0, q: 1, ...partial };
}

export function flatTenBand(): Band[] {
  const freqs = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  return freqs.map((f) => makeBand({ freq: f, q: 1.41 }));
}

export interface EqProfile {
  name: string;
  preamp: number;
  bands: Omit<Band, "id">[];
}

const pk = (freq: number, gain: number, q = 1): Omit<Band, "id"> => ({ enabled: true, type: "PK", freq, gain, q });

export const EQ_PROFILES: EqProfile[] = [
  {
    name: "Плоский",
    preamp: 0,
    bands: [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].map((f) => pk(f, 0, 1.41)),
  },
  {
    name: "Чистая речь",
    preamp: 0,
    bands: [
      { enabled: true, type: "HP", freq: 80, gain: 0, q: SHELF_Q },
      pk(200, -2.5, 1),
      pk(400, -2, 1.2),
      pk(1600, 1.5, 1),
      pk(3200, 3, 1.1),
      pk(5500, 2, 1.5),
      { enabled: true, type: "HSC", freq: 10000, gain: 2, q: SHELF_Q },
    ],
  },
  {
    name: "Радио-голос",
    preamp: 0,
    bands: [
      { enabled: true, type: "LSC", freq: 110, gain: 5, q: SHELF_Q },
      pk(250, 2, 1),
      pk(3500, 3.5, 1),
      { enabled: true, type: "HSC", freq: 9000, gain: 3, q: SHELF_Q },
      pk(6500, -3, 3),
    ],
  },
  {
    name: "Телефон",
    preamp: 0,
    bands: [
      { enabled: true, type: "HP", freq: 400, gain: 0, q: 1 },
      { enabled: true, type: "LP", freq: 3400, gain: 0, q: 1 },
      pk(1500, 4, 1.2),
    ],
  },
  {
    name: "Тёплый бас",
    preamp: 0,
    bands: [
      { enabled: true, type: "LSC", freq: 140, gain: 6, q: SHELF_Q },
      pk(300, 2, 1),
      pk(2500, -1.5, 1),
      { enabled: true, type: "HSC", freq: 8000, gain: -3, q: SHELF_Q },
    ],
  },
  {
    name: "Убрать «бубнёж» и шипение",
    preamp: 0,
    bands: [
      { enabled: true, type: "HP", freq: 90, gain: 0, q: SHELF_Q },
      pk(300, -4, 1.5),
      pk(7500, -5, 4),
      { enabled: true, type: "LP", freq: 14000, gain: 0, q: SHELF_Q },
    ],
  },
];

export function profileToState(p: EqProfile): EqState {
  return { preamp: p.preamp, autoPreamp: true, bands: p.bands.map((b) => ({ ...b, id: nextId() })) };
}

/* -------------------------- Математика биквадов -------------------------- */

export function coefficients(b: Band, fs: number) {
  const w0 = (2 * Math.PI * Math.min(b.freq, fs / 2 - 1)) / fs;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const q = Math.max(0.05, b.q);
  const alpha = sin / (2 * q);
  const A = Math.pow(10, b.gain / 40);
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  switch (b.type) {
    case "PK":
      b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
      break;
    case "LSC": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cos + s);
      b1 = 2 * A * (A - 1 - (A + 1) * cos);
      b2 = A * (A + 1 - (A - 1) * cos - s);
      a0 = A + 1 + (A - 1) * cos + s;
      a1 = -2 * (A - 1 + (A + 1) * cos);
      a2 = A + 1 + (A - 1) * cos - s;
      break;
    }
    case "HSC": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cos + s);
      b1 = -2 * A * (A - 1 + (A + 1) * cos);
      b2 = A * (A + 1 + (A - 1) * cos - s);
      a0 = A + 1 - (A - 1) * cos + s;
      a1 = 2 * (A - 1 - (A + 1) * cos);
      a2 = A + 1 - (A - 1) * cos - s;
      break;
    }
    case "LP":
      b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case "HP":
      b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case "NO":
      b0 = 1; b1 = -2 * cos; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function bandResponseDb(b: Band, f: number, fs = 48000): number {
  const c = coefficients(b, fs);
  const w = (2 * Math.PI * f) / fs;
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * c1 + c.b2 * c2;
  const ni = -(c.b1 * s1 + c.b2 * s2);
  const dr = 1 + c.a1 * c1 + c.a2 * c2;
  const di = -(c.a1 * s1 + c.a2 * s2);
  const mag = Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
  return 20 * Math.log10(Math.max(mag, 1e-9));
}

export function totalResponseDb(bands: Band[], f: number, fs = 48000): number {
  let s = 0;
  for (const b of bands) if (b.enabled) s += bandResponseDb(b, f, fs);
  return s;
}

export function logSpace(from: number, to: number, n: number) {
  const out: number[] = [];
  const a = Math.log(from), b = Math.log(to);
  for (let i = 0; i < n; i++) out.push(Math.exp(a + ((b - a) * i) / (n - 1)));
  return out;
}

/** Максимальное усиление всей цепочки (для авто-преампа). */
export function peakGainDb(bands: Band[]): number {
  let max = -Infinity;
  for (const f of logSpace(20, 20000, 400)) max = Math.max(max, totalResponseDb(bands, f));
  return max === -Infinity ? 0 : max;
}

export function effectivePreamp(eq: EqState): number {
  if (!eq.autoPreamp) return eq.preamp;
  return eq.preamp - Math.max(0, peakGainDb(eq.bands));
}

/* ------------------------------ Equalizer APO ------------------------------ */

const r = (n: number, d = 2) => (Math.round(n * 10 ** d) / 10 ** d).toString();

export interface ApoExportOptions {
  deviceName?: string;
  comment?: string;
}

/** Параметрический конфиг (Preamp + Filter N: ...). */
export function exportApoParametric(eq: EqState, opts: ApoExportOptions = {}): string {
  const lines: string[] = [];
  lines.push("# Voicemod Studio — профиль для Equalizer APO");
  if (opts.comment) lines.push(`# ${opts.comment}`);
  lines.push("# Положите файл в C:\\Program Files\\EqualizerAPO\\config\\ и подключите в config.txt:");
  lines.push("#   Include: voicemod.txt");
  lines.push("");
  if (opts.deviceName?.trim()) {
    lines.push(`Device: ${opts.deviceName.trim()}`);
  }
  lines.push(`Preamp: ${r(effectivePreamp(eq), 1)} dB`);
  let n = 1;
  for (const b of eq.bands) {
    const on = b.enabled ? "ON" : "OFF";
    const fc = `Fc ${r(b.freq, 1)} Hz`;
    let body = "";
    switch (b.type) {
      case "PK": body = `PK ${fc} Gain ${r(b.gain)} dB Q ${r(b.q)}`; break;
      case "LSC": body = `LSC ${fc} Gain ${r(b.gain)} dB Q ${r(SHELF_Q)}`; break;
      case "HSC": body = `HSC ${fc} Gain ${r(b.gain)} dB Q ${r(SHELF_Q)}`; break;
      case "LP": body = `LPQ ${fc} Q ${r(b.q)}`; break;
      case "HP": body = `HPQ ${fc} Q ${r(b.q)}`; break;
      case "NO": body = `NO ${fc} Q ${r(b.q)}`; break;
    }
    lines.push(`Filter ${n++}: ${on} ${body}`);
  }
  return lines.join("\n") + "\n";
}

export const GRAPHIC_FREQS = [
  25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150,
  4000, 5000, 6300, 8000, 10000, 12500, 16000,
];

/** Графический конфиг (GraphicEQ: f g; f g; ...) — считается по реальной АЧХ цепочки. */
export function exportApoGraphic(eq: EqState, opts: ApoExportOptions = {}): string {
  const pre = effectivePreamp(eq);
  const pts = GRAPHIC_FREQS.map((f) => `${f} ${r(totalResponseDb(eq.bands, f), 1)}`).join("; ");
  const lines = ["# Voicemod Studio — GraphicEQ для Equalizer APO", ""];
  if (opts.deviceName?.trim()) lines.push(`Device: ${opts.deviceName.trim()}`);
  lines.push(`Preamp: ${r(pre, 1)} dB`);
  lines.push(`GraphicEQ: ${pts}`);
  return lines.join("\n") + "\n";
}

/** Фрагмент для config.txt, чтобы подключить профиль. */
export function includeSnippet(fileName = "voicemod.txt") {
  return `Include: ${fileName}`;
}

export interface ImportResult {
  eq: EqState;
  warnings: string[];
}

function num(re: RegExp, s: string): number | undefined {
  const m = s.match(re);
  return m ? parseFloat(m[1].replace(",", ".")) : undefined;
}

export function importApo(text: string): ImportResult {
  const warnings: string[] = [];
  const bands: Band[] = [];
  let preamp = 0;
  let sawPreamp = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;

    const pm = line.match(/^Preamp\s*:\s*(-?[\d.,]+)\s*dB/i);
    if (pm) {
      preamp = parseFloat(pm[1].replace(",", "."));
      sawPreamp = true;
      continue;
    }

    const gm = line.match(/^GraphicEQ\s*:\s*(.+)$/i);
    if (gm) {
      const pts = gm[1]
        .split(";")
        .map((p) => p.trim().split(/\s+/).map((x) => parseFloat(x.replace(",", "."))))
        .filter((p) => p.length === 2 && p.every((x) => Number.isFinite(x)))
        .map(([f, g]) => ({ f, g }));
      if (pts.length) {
        const targets = logSpace(31, 16000, 15);
        for (const f of targets) {
          // интерполяция по логарифмической оси
          let g = pts[0].g;
          if (f >= pts[pts.length - 1].f) g = pts[pts.length - 1].g;
          else
            for (let i = 0; i < pts.length - 1; i++) {
              if (f >= pts[i].f && f <= pts[i + 1].f) {
                const t = (Math.log(f) - Math.log(pts[i].f)) / (Math.log(pts[i + 1].f) - Math.log(pts[i].f));
                g = pts[i].g + (pts[i + 1].g - pts[i].g) * t;
                break;
              }
            }
          bands.push(makeBand({ type: "PK", freq: Math.round(f), gain: Math.round(g * 10) / 10, q: 2.2 }));
        }
        warnings.push("GraphicEQ преобразован в 15 параметрических полос (приближение).");
      }
      continue;
    }

    const fm = line.match(/^Filter(?:\s+\d+)?\s*:\s*(ON|OFF)\s+([A-Z0-9 ]+?)\s+(?:Fc|$)/i);
    if (fm) {
      const enabled = fm[1].toUpperCase() === "ON";
      const t = fm[2].toUpperCase().replace(/\s+/g, "");
      const freq = num(/Fc\s+([\d.,]+)/i, line);
      const gain = num(/Gain\s+(-?[\d.,]+)/i, line) ?? 0;
      let q = num(/\bQ\s+([\d.,]+)/i, line);
      const bw = num(/BW\s+Oct\s+([\d.,]+)/i, line);
      if (q === undefined && bw !== undefined) q = 1 / (2 * Math.sinh((Math.LN2 / 2) * bw)); // октавы → Q (приблизительно)
      if (freq === undefined) {
        warnings.push(`Пропущена строка без частоты: ${line}`);
        continue;
      }
      let type: FilterType | null = null;
      if (t === "PK" || t === "PEQ") type = "PK";
      else if (t.startsWith("LS")) type = "LSC";
      else if (t.startsWith("HS")) type = "HSC";
      else if (t === "LP" || t === "LPQ") type = "LP";
      else if (t === "HP" || t === "HPQ") type = "HP";
      else if (t === "NO") type = "NO";
      if (!type) {
        warnings.push(`Неподдерживаемый тип фильтра «${t}» пропущен.`);
        continue;
      }
      bands.push(
        makeBand({
          enabled,
          type,
          freq: Math.min(20000, Math.max(20, freq)),
          gain: hasGain(type) ? gain : 0,
          q: type === "LSC" || type === "HSC" ? SHELF_Q : q ?? (type === "PK" ? 1 : SHELF_Q),
        })
      );
      continue;
    }

    if (/^(Device|Channel|Include|Copy|Delay|Convolution|VSTPlugin|Eval|If|Else|EndIf)\b/i.test(line)) {
      warnings.push(`Строка «${line.slice(0, 40)}» не относится к EQ и проигнорирована.`);
    }
  }

  if (!bands.length) warnings.push("Не найдено ни одного фильтра.");
  return {
    eq: { preamp: sawPreamp ? preamp : 0, autoPreamp: !sawPreamp, bands: bands.slice(0, 31) },
    warnings,
  };
}
