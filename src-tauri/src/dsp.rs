//! Обработка голоса без WebView: те же эффекты, что и в веб-движке (`src/audio/engine.ts` и воркеты), но в Rust.
//! Здесь нет ничего платформенного — модуль тестируется на любой ОС. Звук — моно, `f32`, частота микрофона.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Params {
    pub pitch: f64,
    pub robot: f64,
    pub robot_freq: f64,
    pub distortion: f64,
    pub echo_mix: f64,
    pub echo_time: f64,
    pub echo_feedback: f64,
    pub reverb_mix: f64,
    pub reverb_size: f64,
    pub radio_band: f64,
    pub radio_noise: f64,
    pub out_gain: f64,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            pitch: 0.0,
            robot: 0.0,
            robot_freq: 60.0,
            distortion: 0.0,
            echo_mix: 0.0,
            echo_time: 0.25,
            echo_feedback: 0.35,
            reverb_mix: 0.0,
            reverb_size: 1.5,
            radio_band: 0.0,
            radio_noise: 0.0,
            out_gain: 0.0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub bands: Vec<f64>,
    #[serde(default)]
    pub decay_ms: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Profiles {
    pub key: Option<Profile>,
    pub mouse: Option<Profile>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Gate {
    pub enabled: bool,
    pub strength: f64,
    pub sensitivity: f64,
    pub profiles: Profiles,
}

impl Default for Gate {
    fn default() -> Self {
        Self { enabled: false, strength: 0.8, sensitivity: 0.5, profiles: Profiles::default() }
    }
}

/// Всё, что меняется на лету.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Controls {
    pub params: Params,
    pub input_gain_db: f64,
    pub bypass: bool,
    pub muted: bool,
    pub monitor: bool,
    /// Название устройства прослушивания; пусто — по умолчанию.
    pub monitor_device: String,
    /// Слушать в наушниках сигнал после внешней обработки, а не выход приложения.
    pub monitor_post: bool,
    pub gate: Gate,
}

fn finite(v: f64, lo: f64, hi: f64, d: f64) -> f64 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        d
    }
}

impl Controls {
    /// Значения вне диапазона (повреждённые настройки) не должны ронять или «взрывать» звук.
    pub fn sanitized(mut self) -> Self {
        let p = &mut self.params;
        p.pitch = finite(p.pitch, -12.0, 12.0, 0.0);
        p.robot = finite(p.robot, 0.0, 1.0, 0.0);
        p.robot_freq = finite(p.robot_freq, 10.0, 400.0, 60.0);
        p.distortion = finite(p.distortion, 0.0, 1.0, 0.0);
        p.echo_mix = finite(p.echo_mix, 0.0, 1.0, 0.0);
        p.echo_time = finite(p.echo_time, 0.05, 1.0, 0.25);
        p.echo_feedback = finite(p.echo_feedback, 0.0, 0.9, 0.35);
        p.reverb_mix = finite(p.reverb_mix, 0.0, 1.0, 0.0);
        p.reverb_size = finite(p.reverb_size, 0.3, 4.0, 1.5);
        p.radio_band = finite(p.radio_band, 0.0, 1.0, 0.0);
        p.radio_noise = finite(p.radio_noise, 0.0, 1.0, 0.0);
        p.out_gain = finite(p.out_gain, -24.0, 12.0, 0.0);
        self.input_gain_db = finite(self.input_gain_db, -12.0, 24.0, 0.0);
        self.gate.strength = finite(self.gate.strength, 0.0, 1.0, 0.8);
        self.gate.sensitivity = finite(self.gate.sensitivity, 0.0, 1.0, 0.5);
        self
    }
}

// --- Смена тона ------------------------------------------------------------------------------------------------------

pub const PITCH_BYPASS_EPS: f64 = 0.001;

pub fn pitch_window_sec(semitones: f64) -> f64 {
    if semitones < -5.0 {
        0.028
    } else {
        0.018
    }
}

const PITCH_BUF: usize = 1 << 15;

pub struct PitchShifter {
    sr: f64,
    buf: Vec<f32>,
    w: usize,
    phase: f64,
    dry: f64,
    win: f64,
}

impl PitchShifter {
    pub fn new(sr: f64) -> Self {
        Self { sr, buf: vec![0.0; PITCH_BUF], w: 0, phase: 0.0, dry: 1.0, win: 0.0 }
    }

    fn read(&self, pos: f64) -> f64 {
        let i = pos.floor();
        let f = pos - i;
        let i0 = (i as i64 & (PITCH_BUF as i64 - 1)) as usize;
        let a = self.buf[i0] as f64;
        let b = self.buf[(i0 + 1) & (PITCH_BUF - 1)] as f64;
        a + (b - a) * f
    }

    pub fn process(&mut self, io: &mut [f32], ratio: f64, window_sec: f64) {
        let win_target = (self.sr * window_sec).max(96.0).min((PITCH_BUF / 2 - 4) as f64);
        if self.win <= 0.0 {
            self.win = win_target;
        }
        let win_k = 1.0 / (self.sr * 0.04).max(1.0);
        let target = if (ratio - 1.0).abs() < PITCH_BYPASS_EPS { 1.0 } else { 0.0 };
        let step = 1.0 / (self.sr * 0.02).max(1.0);
        for s in io.iter_mut() {
            let x = *s;
            self.buf[self.w] = x;
            self.win += (win_target - self.win) * win_k;
            if self.dry < target {
                self.dry = target.min(self.dry + step);
            } else if self.dry > target {
                self.dry = target.max(self.dry - step);
            }
            if self.dry >= 1.0 {
                self.w = (self.w + 1) & (PITCH_BUF - 1);
                continue;
            }
            let win = self.win;
            let p1 = self.phase;
            let mut p2 = p1 + 0.5;
            if p2 >= 1.0 {
                p2 -= 1.0;
            }
            let g1 = 0.5 - 0.5 * (2.0 * PI * p1).cos();
            let g2 = 1.0 - g1;
            let w = self.w as f64;
            let wet = self.read(w - (p1 * win + 2.0)) * g1 + self.read(w - (p2 * win + 2.0)) * g2;
            *s = if self.dry > 0.0 { (x as f64 * self.dry + wet * (1.0 - self.dry)) as f32 } else { wet as f32 };
            self.w = (self.w + 1) & (PITCH_BUF - 1);
            self.phase += (1.0 - ratio) / win;
            if self.phase >= 1.0 {
                self.phase -= 1.0;
            } else if self.phase < 0.0 {
                self.phase += 1.0;
            }
        }
    }
}

// --- Фильтры (формулы Web Audio, чтобы «рация» звучала так же) --------------------------------------------------------

#[derive(Clone, Copy, Default)]
pub struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Biquad {
    fn norm(b: [f64; 3], a: [f64; 3]) -> Self {
        Self { b0: b[0] / a[0], b1: b[1] / a[0], b2: b[2] / a[0], a1: a[1] / a[0], a2: a[2] / a[0], z1: 0.0, z2: 0.0 }
    }
    fn w0(sr: f64, f: f64) -> (f64, f64) {
        let w = 2.0 * PI * (f / sr).min(0.49);
        (w.cos(), w.sin())
    }
    /// В Web Audio у ФНЧ/ФВЧ добротность задаётся в децибелах.
    pub fn lowpass(sr: f64, f: f64, q_db: f64) -> Self {
        let (c, s) = Self::w0(sr, f);
        let al = s / (2.0 * 10f64.powf(q_db / 20.0));
        Self::norm([(1.0 - c) / 2.0, 1.0 - c, (1.0 - c) / 2.0], [1.0 + al, -2.0 * c, 1.0 - al])
    }
    pub fn highpass(sr: f64, f: f64, q_db: f64) -> Self {
        let (c, s) = Self::w0(sr, f);
        let al = s / (2.0 * 10f64.powf(q_db / 20.0));
        Self::norm([(1.0 + c) / 2.0, -(1.0 + c), (1.0 + c) / 2.0], [1.0 + al, -2.0 * c, 1.0 - al])
    }
    pub fn bandpass(sr: f64, f: f64, q: f64) -> Self {
        let (c, s) = Self::w0(sr, f);
        let al = s / (2.0 * q);
        Self::norm([al, 0.0, -al], [1.0 + al, -2.0 * c, 1.0 - al])
    }
    pub fn peaking(sr: f64, f: f64, q: f64, gain_db: f64) -> Self {
        let (c, s) = Self::w0(sr, f);
        let al = s / (2.0 * q);
        let a = 10f64.powf(gain_db / 40.0);
        Self::norm([1.0 + al * a, -2.0 * c, 1.0 - al * a], [1.0 + al / a, -2.0 * c, 1.0 - al / a])
    }
    #[inline]
    pub fn run(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        // денормали после долгой тишины замедляют процессор в десятки раз
        if self.z1.abs() < 1e-25 {
            self.z1 = 0.0;
        }
        if self.z2.abs() < 1e-25 {
            self.z2 = 0.0;
        }
        y
    }
}

// --- Реверберация ----------------------------------------------------------------------------------------------------

/// Сеть задержек с обратной связью (8 линий, матрица Адамара) вместо свёртки с многосекундным импульсом: без задержки,
/// почти без памяти (≈ 100 КБ против нескольких МБ) и дешевле по процессору. Энергия отклика подогнана под `ConvolverNode`
/// веб-движка (≈ 0,063 × длина), поэтому ползунок «Микс» звучит с той же громкостью.
pub struct Reverb {
    sr: f64,
    lines: [Vec<f32>; 8],
    pos: [usize; 8],
    gains: [f64; 8],
    diff: [(Vec<f32>, usize); 3],
    size: f64,
    scale: f64,
    scale_target: f64,
    scale_k: f64,
}

const LINE_SEC: [f64; 8] = [0.0297, 0.0371, 0.0411, 0.0437, 0.0533, 0.0601, 0.0673, 0.0743];
const DIFF_SEC: [f64; 3] = [0.0047, 0.0036, 0.0127];

impl Reverb {
    pub fn new(sr: f64, size: f64) -> Self {
        let len = |s: f64| ((s * sr) as usize).max(8) | 1;
        let mut r = Self {
            sr,
            lines: std::array::from_fn(|i| vec![0.0; len(LINE_SEC[i])]),
            pos: [0; 8],
            gains: [0.0; 8],
            diff: std::array::from_fn(|i| (vec![0.0; len(DIFF_SEC[i])], 0)),
            size: 0.0,
            scale: 1.0,
            scale_target: 1.0,
            scale_k: 1.0 - (-1.0 / (sr * 0.02)).exp(),
        };
        r.set_size(size);
        r.scale = r.scale_target;
        r
    }

    pub fn set_size(&mut self, size: f64) {
        if (size - self.size).abs() < 0.01 {
            return;
        }
        self.size = size;
        let t60 = 1.2 * size;
        for i in 0..8 {
            let secs = self.lines[i].len() as f64 / self.sr;
            self.gains[i] = 10f64.powf(-3.0 * secs / t60);
        }
        // Громкость берётся из готовой таблицы: считать отклик на импульс здесь (в звуковом потоке) было 4–6 мс —
        // дольше периода захвата, а очистка линий обрывала звучащий «хвост» на каждом шаге ползунка.
        self.scale_target = reverb_scale(size);
    }

    #[inline]
    pub fn run(&mut self, x: f64) -> f64 {
        let mut v = x;
        for (buf, p) in self.diff.iter_mut() {
            let d = buf[*p] as f64;
            let w = v + 0.6 * d;
            buf[*p] = w as f32;
            v = d - 0.6 * w;
            *p = (*p + 1) % buf.len();
        }
        let mut s = [0.0f64; 8];
        let mut out = 0.0;
        for i in 0..8 {
            s[i] = self.lines[i][self.pos[i]] as f64 * self.gains[i];
            out += if i & 1 == 0 { s[i] } else { -s[i] };
        }
        // быстрое преобразование Адамара
        let mut h = 1;
        while h < 8 {
            for i in (0..8).step_by(h * 2) {
                for j in i..i + h {
                    let (a, b) = (s[j], s[j + h]);
                    s[j] = a + b;
                    s[j + h] = a - b;
                }
            }
            h *= 2;
        }
        let norm = 1.0 / 8f64.sqrt();
        let inject = v * norm;
        for i in 0..8 {
            let mut y = s[i] * norm + inject;
            if y.abs() < 1e-20 {
                y = 0.0;
            }
            self.lines[i][self.pos[i]] = y as f32;
            self.pos[i] = (self.pos[i] + 1) % self.lines[i].len();
        }
        self.scale += (self.scale_target - self.scale) * self.scale_k;
        out * self.scale
    }
}

/// Множитель громкости реверберации для заданной длины (линейная интерполяция по таблице). Подобран так, чтобы энергия
/// отклика на импульс была ≈ 0,063 × длина; тест `reverb_table_matches_energy` сверяет таблицу с настоящим откликом.
fn reverb_scale(size: f64) -> f64 {
    let t = &REVERB_SCALE;
    let i = t.iter().position(|p| p.0 >= size).unwrap_or(t.len() - 1).max(1);
    let (a, b) = (t[i - 1], t[i]);
    a.1 + (b.1 - a.1) * ((size - a.0) / (b.0 - a.0)).clamp(0.0, 1.0)
}

const REVERB_SCALE: [(f64, f64); 11] = [
    (0.3, 0.31277), (0.45, 0.26615), (0.6, 0.24603), (0.9, 0.22787), (1.2, 0.21952), (1.5, 0.21473),
    (2.0, 0.21012), (2.5, 0.20744), (3.0, 0.20569), (3.5, 0.20446), (4.0, 0.20354),
];

// --- БПФ -------------------------------------------------------------------------------------------------------------

pub struct Fft {
    n: usize,
    cos: Vec<f64>,
    sin: Vec<f64>,
    rev: Vec<u16>,
}

impl Fft {
    pub fn new(n: usize) -> Self {
        let bits = n.trailing_zeros();
        Self {
            n,
            cos: (0..n / 2).map(|i| (2.0 * PI * i as f64 / n as f64).cos()).collect(),
            sin: (0..n / 2).map(|i| (2.0 * PI * i as f64 / n as f64).sin()).collect(),
            rev: (0..n).map(|i| (i.reverse_bits() >> (usize::BITS - bits)) as u16).collect(),
        }
    }
    pub fn run(&self, re: &mut [f64], im: &mut [f64]) {
        let n = self.n;
        for i in 0..n {
            let j = self.rev[i] as usize;
            if j > i {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut size = 2;
        while size <= n {
            let half = size >> 1;
            let step = n / size;
            let mut i = 0;
            while i < n {
                let mut k = 0;
                for j in 0..half {
                    let (wr, wi) = (self.cos[k], -self.sin[k]);
                    let a = i + j;
                    let b = a + half;
                    let tr = re[b] * wr - im[b] * wi;
                    let ti = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                    k += step;
                }
                i += size;
            }
            size <<= 1;
        }
    }
}

/// Спектр «как у AnalyserNode»: окно Блэкмана, сглаживание 0,8, байты в диапазоне −100…−30 дБ.
pub struct Spectrum {
    fft: Fft,
    smooth: Vec<f64>,
}

impl Spectrum {
    pub const N: usize = 2048;
    pub fn new() -> Self {
        Self { fft: Fft::new(Self::N), smooth: vec![0.0; Self::N / 2] }
    }
    pub fn run(&mut self, samples: &[f32]) -> Vec<u8> {
        let n = Self::N;
        let mut re = vec![0.0; n];
        let mut im = vec![0.0; n];
        for (i, v) in samples.iter().take(n).enumerate() {
            let x = 2.0 * PI * i as f64 / n as f64;
            re[i] = *v as f64 * (0.42 - 0.5 * x.cos() + 0.08 * (2.0 * x).cos());
        }
        self.fft.run(&mut re, &mut im);
        (0..n / 2)
            .map(|k| {
                let mag = (re[k] * re[k] + im[k] * im[k]).sqrt() / n as f64;
                self.smooth[k] = 0.8 * self.smooth[k] + 0.2 * mag;
                let db = 20.0 * self.smooth[k].max(1e-12).log10();
                ((db + 100.0) * 255.0 / 70.0).clamp(0.0, 255.0) as u8
            })
            .collect()
    }
}

// --- Подавитель щелчков (порт `clickGateWorklet.ts`) ------------------------------------------------------------------

const N: usize = 512;
const H: usize = 64;
const K: usize = N / 2 + 1;
const B: usize = 64;
pub const GATE_LATENCY_SAMPLES: usize = N - 1;

#[derive(Clone)]
struct Template {
    t: [f64; B],
    pen: f64,
    valid: usize,
    hold: i64,
    decay_f: f64,
}

pub struct ClickGate {
    sr: f64,
    fft: Fft,
    win: [f64; N],
    ola: f64,
    bin_band: [usize; K],
    cnt: [f64; B],
    re: [f64; N],
    im: [f64; N],
    in_ring: [f32; N],
    acc: [f64; N],
    t: usize,
    hist: [f64; 16 * B],
    frozen: [f64; B],
    pub strength: f64,
    pub sens: f64,
    cands: [Template; 2],
    active: bool,
    c: f64,
    tpl: usize,
    hold_left: i64,
    conf: f64,
    rise_until: u64,
    pub clicks: u32,
    frame_no: u64,
    d1: f64,
    d2: f64,
}

impl ClickGate {
    pub fn new(sr: f64) -> Box<Self> {
        let mut win = [0.0; N];
        for (i, w) in win.iter_mut().enumerate() {
            *w = (0.5 - 0.5 * (2.0 * PI * i as f64 / N as f64).cos()).sqrt();
        }
        let s: f64 = (0..N).step_by(H).map(|m| win[(16 + m) % N] * win[(16 + m) % N]).sum();
        let mut bin_band = [0; K];
        let mut cnt = [0.0; B];
        for (k, bb) in bin_band.iter_mut().enumerate() {
            let b = (((k as f64 * sr) / N as f64 / 250.0).floor() as usize).min(B - 1);
            *bb = b;
            cnt[b] += 1.0;
        }
        let blank = Template { t: [0.0; B], pen: 0.0, valid: 0, hold: 1, decay_f: 0.5 };
        let mut g = Box::new(Self {
            sr,
            fft: Fft::new(N),
            win,
            ola: 1.0 / s,
            bin_band,
            cnt,
            re: [0.0; N],
            im: [0.0; N],
            in_ring: [0.0; N],
            acc: [0.0; N],
            t: 0,
            hist: [0.0; 16 * B],
            frozen: [0.0; B],
            strength: 0.8,
            sens: 0.5,
            cands: [blank.clone(), blank],
            active: false,
            c: 0.0,
            tpl: 0,
            hold_left: 0,
            conf: 0.0,
            rise_until: 0,
            clicks: 0,
            frame_no: 0,
            d1: 0.0,
            d2: 0.0,
        });
        g.set_profiles(&Profiles::default());
        g
    }

    fn make(&self, bands: Option<&[f64]>, decay_ms: f64, mouse: bool) -> Option<Template> {
        let mut v = [0.0; B];
        let mut sum = 0.0;
        for (b, out) in v.iter_mut().enumerate() {
            let w = match bands {
                Some(src) => src.get(b).copied().filter(|x| x.is_finite()).unwrap_or(0.0).max(0.0),
                None => {
                    let f = b as f64 * 250.0 + 125.0;
                    if mouse {
                        if f < 250.0 { 0.05 } else if f < 500.0 { 0.3 } else if f < 700.0 { 0.8 } else if f < 3500.0 { 1.0 }
                        else if f < 5000.0 { 0.5 } else if f < 8000.0 { 0.12 } else { 0.03 }
                    } else if f < 700.0 { 0.02 } else if f < 1500.0 { 0.35 } else if f < 8000.0 { 1.0 }
                    else if f < 12000.0 { 0.5 } else { 0.15 }
                }
            };
            let w = if self.cnt[b] == 0.0 { 0.0 } else { w };
            *out = w;
            sum += w;
        }
        if sum <= 0.0 {
            return None;
        }
        let mut valid = 0;
        for x in v.iter_mut() {
            *x /= sum;
            if *x > 0.0 {
                valid += 1;
            }
        }
        let hop = 1000.0 * H as f64 / self.sr;
        let d = if decay_ms > 0.0 { decay_ms } else { 40.0 }.clamp(10.0, 200.0);
        Some(Template {
            t: v,
            pen: if bands.is_some() { 0.0 } else if mouse { 0.02 } else { -0.04 },
            valid,
            hold: ((d * 1.6) / hop).ceil() as i64,
            decay_f: 10f64.powf(-3.0 * hop / d),
        })
    }

    pub fn set_profiles(&mut self, p: &Profiles) {
        let pick = |me: &Self, prof: &Option<Profile>, generic: f64, mouse: bool| {
            prof.as_ref()
                .and_then(|x| me.make(Some(&x.bands), x.decay_ms, mouse))
                .or_else(|| me.make(None, generic, mouse))
        };
        if let Some(k) = pick(self, &p.key, 40.0, false) {
            self.cands[0] = k;
        }
        if let Some(m) = pick(self, &p.mouse, 60.0, true) {
            self.cands[1] = m;
        }
    }

    /// Чистый перезапуск после выключения.
    pub fn reset(&mut self) {
        self.in_ring = [0.0; N];
        self.acc = [0.0; N];
        self.hist = [0.0; 16 * B];
        self.t = 0;
        self.frame_no = 0;
        self.d1 = 0.0;
        self.d2 = 0.0;
        self.active = false;
        self.hold_left = 0;
        self.conf = 0.0;
        self.rise_until = 0;
    }

    fn pass_through(&mut self, start: usize) {
        for i in 0..N {
            let idx = start.wrapping_add(i) & (N - 1);
            self.acc[idx] += self.in_ring[idx] as f64 * self.win[i] * self.win[i] * self.ola;
        }
    }

    fn frame(&mut self, t1: usize) {
        // t1 ≥ H; до первого полного окна `start` «отрицательный» — кольцо берётся по маске
        let start = t1.wrapping_sub(N);
        for i in 0..N {
            self.re[i] = self.in_ring[start.wrapping_add(i) & (N - 1)] as f64 * self.win[i];
            self.im[i] = 0.0;
        }
        self.fft.run(&mut self.re, &mut self.im);
        let mut x = [0.0; B];
        for k in 0..K {
            x[self.bin_band[k]] += self.re[k] * self.re[k] + self.im[k] * self.im[k];
        }
        for b in 0..B {
            x[b] = if self.cnt[b] > 0.0 { x[b] / self.cnt[b] } else { 0.0 };
        }
        self.frame_no += 1;
        let slot = (self.frame_no & 15) as usize;
        self.hist[slot * B..slot * B + B].copy_from_slice(&x);
        if self.frame_no < 16 {
            self.pass_through(start);
            return;
        }
        let at = |n: u64| (((self.frame_no - n) & 15) as usize) * B;
        let (s6, s7, s8) = (at(6), at(7), at(8));
        let mut r = [0.0; B];
        let mut d = [0.0; B];
        let mut dsum = 0.0;
        for b in 0..B {
            r[b] = self.hist[s6 + b].max(self.hist[s7 + b]).max(self.hist[s8 + b]);
            d[b] = (x[b] - 2.0 * r[b]).max(0.0);
            dsum += d[b];
        }
        let sens = self.sens;
        let sim_thr = 0.88 - 0.24 * sens;
        let onset_thr = 6.0 - 4.0 * sens;
        let rise_thr = 2.6 - 1.2 * sens;
        let sharp = dsum > rise_thr * self.d2.max(1e-3 * dsum);
        self.d2 = self.d1;
        self.d1 = dsum;
        let mut hit: Option<usize> = None;
        let mut best = 0.0;
        if dsum > 2e-5 && (sharp || self.active) {
            for (idx, p) in self.cands.iter().enumerate() {
                let sig = 0.5 / (p.valid.max(1) as f64);
                let mut bg = 0.0;
                for b in 0..B {
                    if p.t[b] > 0.0 && d[b] > 0.0 {
                        bg += r[b] * (p.t[b] / sig).min(1.0);
                    }
                }
                if dsum <= onset_thr * bg {
                    continue;
                }
                let mut bc = 0.0;
                for b in 0..B {
                    if p.t[b] > 0.0 && d[b] > 0.0 {
                        bc += ((d[b] / dsum) * p.t[b]).sqrt();
                    }
                }
                let sim = bc - p.pen;
                if sim > best {
                    best = sim;
                    hit = Some(idx);
                }
            }
            if best < sim_thr {
                hit = None;
            }
        }
        if let Some(h) = hit {
            if !self.active {
                self.clicks += 1;
                self.frozen = r;
                self.c = 0.0;
                self.conf = 0.0;
                self.rise_until = self.frame_no + 6;
            }
            let cf01 = ((best - sim_thr) / (0.95 - sim_thr)).clamp(0.0, 1.0);
            if cf01 > self.conf {
                self.conf = cf01;
            }
            self.active = true;
            self.tpl = h;
            self.hold_left = self.cands[h].hold;
        }
        if !self.active {
            self.pass_through(start);
            return;
        }
        let tpl = self.cands[self.tpl].clone();
        let sig = 0.5 / (tpl.valid.max(1) as f64);
        let mut ratios = [0.0; B];
        let mut n = 0;
        for b in 0..B {
            if tpl.t[b] >= sig {
                let p = x[b] - self.frozen[b];
                ratios[n] = if p > 0.0 { p / tpl.t[b] } else { 0.0 };
                n += 1;
            }
        }
        ratios[..n].sort_unstable_by(f64::total_cmp);
        let cf = if n > 0 { ratios[((0.5 + 0.4 * self.conf) * (n - 1) as f64).floor() as usize] } else { 0.0 };
        if self.frame_no <= self.rise_until {
            self.c = self.c.max(cf);
        } else {
            let dec = self.c * tpl.decay_f;
            if hit.is_some() && sharp && cf > 2.0 * dec {
                self.clicks += 1;
                self.c = cf;
                self.rise_until = self.frame_no + 6;
            } else {
                self.c = cf.min(dec);
            }
        }
        let s = self.strength;
        let fl2 = 10f64.powf(-(6.0 + 34.0 * s) / 10.0);
        let alpha = 1.2 + 0.8 * s;
        let mut g = [1.0; B];
        for b in 0..B {
            let xb = x[b];
            if xb <= 1e-14 {
                continue;
            }
            let est = (xb - 1.5 * self.frozen[b]).max(0.0).min(8.0 * self.c * tpl.t[b]);
            g[b] = (1.0 - alpha * est / xb).max(fl2).sqrt();
        }
        for k in 0..K {
            let gb = g[self.bin_band[k]];
            self.re[k] *= gb;
            self.im[k] *= gb;
        }
        for k in 1..N / 2 {
            self.re[N - k] = self.re[k];
            self.im[N - k] = -self.im[k];
        }
        self.fft.run(&mut self.im, &mut self.re); // обратное БПФ обменом re/im
        let sc = self.ola / N as f64;
        for i in 0..N {
            self.acc[start.wrapping_add(i) & (N - 1)] += self.re[i] * self.win[i] * sc;
        }
        self.hold_left -= 1;
        if self.hold_left <= 0 {
            self.active = false;
        }
    }

    pub fn process(&mut self, io: &mut [f32]) {
        for s in io.iter_mut() {
            let t = self.t;
            self.in_ring[t & (N - 1)] = *s;
            self.t = t + 1;
            if (t + 1) % H == 0 {
                self.frame(t + 1);
            }
            if t >= N - 1 {
                let idx = (t + 1 - N) & (N - 1);
                *s = self.acc[idx] as f32;
                self.acc[idx] = 0.0;
            } else {
                *s = 0.0;
            }
        }
    }
}

// --- Цепочка ---------------------------------------------------------------------------------------------------------

/// Плавное значение параметра (как `setTargetAtTime` с постоянной 20 мс).
#[derive(Clone, Copy)]
struct Smooth {
    v: f64,
    t: f64,
}
impl Smooth {
    fn new(v: f64) -> Self {
        Self { v, t: v }
    }
    #[inline]
    fn next(&mut self, k: f64) -> f64 {
        self.v += (self.t - self.v) * k;
        if (self.t - self.v).abs() < 1e-6 {
            self.v = self.t;
        }
        self.v
    }
}

/// Типичный пик голоса на входе эффектов — как `LOUDNESS_REF` в `src/audio/loudness.ts`.
pub const LOUDNESS_REF: f64 = 0.15;

#[inline]
fn distort(x: f64, amount: f64, drive: f64) -> f64 {
    (1.0 - amount) * x + amount * ((drive * x).tanh() / drive.tanh())
}

/// Множитель после искажения: на уровне голоса громкость не меняется (раньше тихий сигнал рос на десятки дБ).
#[inline]
pub fn distortion_makeup(amount: f64) -> f64 {
    if amount < 0.001 {
        1.0
    } else {
        LOUDNESS_REF / distort(LOUDNESS_REF, amount, 1.0 + amount * 40.0)
    }
}

/// Множитель после кольцевой модуляции: средняя мощность остаётся прежней («Робот» не тише остальных).
#[inline]
pub fn ring_makeup(robot: f64) -> f64 {
    let r = robot.clamp(0.0, 1.0);
    1.0 / ((1.0 - r) * (1.0 - r) + r * r / 2.0).sqrt()
}

#[inline]
pub fn limit(x: f64) -> f64 {
    const T: f64 = 0.8;
    let a = x.abs().min(4.0);
    if a <= T {
        x
    } else {
        x.signum() * (T + (1.0 - T) * ((a - T) / (1.0 - T)).tanh())
    }
}

pub struct Chain {
    sr: f64,
    k: f64,
    controls: Controls,
    in_gain: Smooth,
    ratio: Smooth,
    window: f64,
    pitch: PitchShifter,
    gate: Option<Box<ClickGate>>,
    /// Щелчки, подавленные до последнего выключения подавителя: счётчик ведётся с запуска голоса.
    gate_clicks_before: u32,
    osc: f64,
    robot: Smooth,
    robot_freq: Smooth,
    radio_band: Smooth,
    radio: [Biquad; 5],
    noise: Smooth,
    noise_band: Biquad,
    rng: u64,
    pop_left: usize,
    pop_len: usize,
    pop_amp: f64,
    echo: Vec<f32>,
    echo_w: usize,
    echo_delay: Smooth,
    echo_fb: Smooth,
    echo_mix: Smooth,
    /// Сколько отсчётов ещё считать линию эха после выключения (затухание хвоста).
    echo_tail: usize,
    reverb: Option<Box<Reverb>>,
    rev_mix: Smooth,
    wet: Smooth,
    master: Smooth,
    /// Доходит ли голос до эффектов (0 — микрофон выключен): сказанное в это время не копится в эхе и реверберации.
    open: Smooth,
    /// Доля голоса в обработанной ветке (0 — эффекты выключены).
    send: Smooth,
}

impl Chain {
    pub fn new(sr: f64, controls: &Controls) -> Self {
        let c = controls.clone().sanitized();
        let z = Smooth::new(0.0);
        let mut chain = Self {
            sr,
            k: 1.0 - (-1.0 / (sr * 0.02)).exp(),
            controls: Controls::default(),
            in_gain: Smooth::new(1.0),
            ratio: Smooth::new(1.0),
            window: 0.008,
            pitch: PitchShifter::new(sr),
            gate: None,
            gate_clicks_before: 0,
            osc: 0.0,
            robot: z,
            robot_freq: Smooth::new(60.0),
            radio_band: z,
            radio: [
                Biquad::highpass(sr, 420.0, 0.9),
                Biquad::highpass(sr, 380.0, 0.7),
                Biquad::lowpass(sr, 2700.0, 1.1),
                Biquad::lowpass(sr, 3000.0, 0.7),
                Biquad::peaking(sr, 1500.0, 1.2, 4.0),
            ],
            noise: z,
            noise_band: Biquad::bandpass(sr, 1700.0, 0.35),
            rng: 0x9E37_79B9_7F4A_7C15,
            pop_left: 0,
            pop_len: 1,
            pop_amp: 0.0,
            echo: Vec::new(),
            echo_w: 0,
            echo_delay: Smooth::new(0.25),
            echo_fb: z,
            echo_mix: z,
            echo_tail: 0,
            reverb: None,
            rev_mix: z,
            wet: Smooth::new(1.0),
            master: Smooth::new(1.0),
            open: Smooth::new(1.0),
            send: Smooth::new(1.0),
        };
        chain.set(c);
        // при запуске значения выставляются сразу, без «въезда»
        for s in [
            &mut chain.in_gain, &mut chain.ratio, &mut chain.robot, &mut chain.robot_freq, &mut chain.radio_band,
            &mut chain.noise, &mut chain.echo_delay, &mut chain.echo_fb, &mut chain.echo_mix, &mut chain.rev_mix,
            &mut chain.wet, &mut chain.master, &mut chain.open, &mut chain.send,
        ] {
            s.v = s.t;
        }
        chain
    }

    pub fn set(&mut self, c: Controls) {
        let c = c.sanitized();
        let p = c.params;
        self.in_gain.t = 10f64.powf(c.input_gain_db / 20.0);
        self.ratio.t = 2f64.powf(p.pitch / 12.0);
        self.window = pitch_window_sec(p.pitch);
        self.robot.t = p.robot;
        self.robot_freq.t = p.robot_freq;
        self.radio_band.t = p.radio_band;
        self.noise.t = p.radio_noise * 0.15;
        self.echo_delay.t = p.echo_time;
        // выключенное эхо не должно копить и повторять сказанное (как в веб-движке)
        self.echo_fb.t = if p.echo_mix > 0.001 { p.echo_feedback.min(0.9) } else { 0.0 };
        self.echo_mix.t = p.echo_mix;
        self.rev_mix.t = p.reverb_mix;
        self.wet.t = if c.bypass { 0.0 } else { 1.0 };
        self.open.t = if c.muted { 0.0 } else { 1.0 };
        self.send.t = self.wet.t;
        self.master.t = if c.muted { 0.0 } else { 10f64.powf(p.out_gain / 20.0) };
        // тяжёлые эффекты существуют, только пока нужны
        if p.echo_mix > 0.001 && self.echo.is_empty() {
            self.echo = vec![0.0; (self.sr * 1.05) as usize];
            self.echo_w = 0;
        }
        if p.reverb_mix > 0.001 {
            match &mut self.reverb {
                Some(r) => r.set_size(p.reverb_size),
                None => self.reverb = Some(Box::new(Reverb::new(self.sr, p.reverb_size))),
            }
        }
        if c.gate.enabled {
            let fresh = self.gate.is_none();
            let g = self.gate.get_or_insert_with(|| ClickGate::new(self.sr));
            g.strength = c.gate.strength;
            g.sens = c.gate.sensitivity;
            if fresh || c.gate.profiles != self.controls.gate.profiles {
                g.set_profiles(&c.gate.profiles);
            }
        } else if let Some(g) = self.gate.take() {
            self.gate_clicks_before += g.clicks;
        }
        self.controls = c;
    }

    pub fn gate_clicks(&self) -> u32 {
        self.gate_clicks_before + self.gate.as_ref().map_or(0, |g| g.clicks)
    }

    /// Задержка, которую вносит сама обработка (смена тона + подавитель щелчков), мс.
    pub fn latency_ms(&self) -> (f64, f64) {
        let pitch = if self.controls.bypass || (self.ratio.t - 1.0).abs() < PITCH_BYPASS_EPS { 0.0 } else { self.window * 500.0 };
        let gate = if self.gate.is_some() { GATE_LATENCY_SAMPLES as f64 * 1000.0 / self.sr } else { 0.0 };
        (pitch, gate)
    }

    fn random(&mut self) -> f64 {
        let mut x = self.rng;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.rng = x;
        (x >> 11) as f64 / (1u64 << 53) as f64
    }

    /// Первый этап — усиление микрофона (после него берутся уровень входа и запись образцов щелчков).
    pub fn input_stage(&mut self, io: &mut [f32]) {
        for s in io.iter_mut() {
            let g = self.in_gain.next(self.k);
            let x = if s.is_finite() { *s as f64 } else { 0.0 };
            *s = (x * g) as f32;
        }
    }

    /// Всё остальное: подавитель → смена тона → робот → искажение → рация → эхо → реверб → шум → громкость → ограничитель.
    pub fn effects(&mut self, io: &mut [f32]) {
        if let Some(g) = &mut self.gate {
            g.process(io);
        }
        // чистый сигнал нужен для режима «Оригинал» (bypass)
        let mut clean = [0.0f32; 256];
        for chunk in io.chunks_mut(256) {
            let n = chunk.len();
            for s in chunk.iter_mut() {
                *s = (*s as f64 * self.open.next(self.k)) as f32;
            }
            clean[..n].copy_from_slice(chunk);
            // при выключенных эффектах обработанная ветка голоса не получает — иначе после включения эхо повторило бы сказанное
            for s in chunk.iter_mut() {
                *s = (*s as f64 * self.send.next(self.k)) as f32;
            }
            let ratio = {
                let k = 1.0 - (-(n as f64) / (self.sr * 0.02)).exp();
                self.ratio.next(k)
            };
            self.pitch.process(chunk, ratio, self.window);
            for (i, s) in chunk.iter_mut().enumerate() {
                let y = self.sample(*s as f64);
                let wet = self.wet.next(self.k);
                let mixed = y * wet + clean[i] as f64 * (1.0 - wet);
                *s = limit(mixed * self.master.next(self.k)) as f32;
            }
        }
    }

    #[inline]
    fn sample(&mut self, mut x: f64) -> f64 {
        let k = self.k;
        let p = self.controls.params;
        let robot = self.robot.next(k);
        let freq = self.robot_freq.next(k);
        if robot > 0.0 {
            self.osc += freq / self.sr;
            if self.osc >= 1.0 {
                self.osc -= 1.0;
            }
            x = (x * (1.0 - robot) + x * (2.0 * PI * self.osc).sin() * robot) * ring_makeup(robot);
        }
        if p.distortion >= 0.001 {
            let d = p.distortion;
            let drive = 1.0 + d * 40.0;
            let c = x.clamp(-1.0, 1.0);
            x = distort(c, d, drive) * distortion_makeup(d);
        }
        let band = self.radio_band.next(k);
        if band > 0.0 {
            let hp = self.radio[0].run(x);
            let mut r = self.radio[1].run(hp);
            r = (2.5 * r.clamp(-1.0, 1.0)).tanh() / 2.5f64.tanh();
            r = self.radio[2].run(r);
            r = self.radio[3].run(r);
            r = self.radio[4].run(r);
            x = x * (1.0 - band) + r * 0.5 * band;
        }
        let mix = self.echo_mix.next(k);
        let fb = self.echo_fb.next(k);
        let delay = self.echo_delay.next(1.0 - (-1.0 / (self.sr * 0.05)).exp());
        if !self.echo.is_empty() {
            let len = self.echo.len();
            let d = (delay * self.sr).clamp(1.0, (len - 2) as f64);
            let pos = self.echo_w as f64 + len as f64 - d;
            let i0 = pos as usize % len;
            let f = pos - pos.floor();
            let a = self.echo[i0] as f64;
            let out = a + (self.echo[(i0 + 1) % len] as f64 - a) * f;
            let feed = if self.echo_mix.t > 0.001 { x } else { 0.0 };
            let mut w = feed + fb * out;
            if w.abs() < 1e-20 {
                w = 0.0;
            }
            self.echo[self.echo_w] = w as f32;
            self.echo_w = (self.echo_w + 1) % len;
            x += mix * out;
            if mix <= 0.0 && self.echo_mix.t <= 0.001 {
                self.echo_tail += 1;
                if self.echo_tail > len {
                    self.echo = Vec::new();
                    self.echo_tail = 0;
                }
            } else {
                self.echo_tail = 0;
            }
        }
        let rm = self.rev_mix.next(k);
        if let Some(r) = &mut self.reverb {
            let tail = r.run(x);
            x = x * (1.0 - rm * 0.35) + tail * rm * 1.4;
            if rm <= 0.0 && self.rev_mix.t <= 0.001 {
                self.reverb = None;
            }
        }
        let noise = self.noise.next(k);
        if noise > 0.0 {
            // шипение и ~7 коротких тресков в секунду
            let mut n = (self.random() * 2.0 - 1.0) * 0.6;
            if self.pop_left == 0 && self.random() < 7.0 / self.sr {
                self.pop_len = ((self.sr * (0.001 + self.random() * 0.004)) as usize).max(1);
                self.pop_left = self.pop_len;
                self.pop_amp = 0.4 + self.random() * 0.6;
            }
            if self.pop_left > 0 {
                n += (self.random() * 2.0 - 1.0) * self.pop_amp * (self.pop_left as f64 / self.pop_len as f64);
                self.pop_left -= 1;
            }
            x += self.noise_band.run(n.clamp(-1.0, 1.0)) * noise;
        }
        x
    }
}

// --- Очередь между устройствами --------------------------------------------------------------------------------------

/// Небольшая очередь между потоком захвата и потоком вывода: пересчитывает частоту и подстраивает скорость чтения,
/// чтобы часы двух устройств не расходились. Запас растёт после обрывов и медленно возвращается.
pub struct Jitter {
    buf: Vec<f32>,
    w: u64,
    r: f64,
    base: f64,
    src_rate: f64,
    dst_rate: f64,
    ready: bool,
    margin: f64,
    floor: f64,
    win_min: f64,
    win_n: usize,
    calm: u32,
    adj: f64,
    pub underruns: u32,
}

const JBUF: usize = 1 << 15;

impl Jitter {
    pub fn new(src_rate: f64, dst_rate: f64, margin_ms: f64) -> Self {
        let floor = src_rate * margin_ms / 1000.0;
        Self {
            buf: vec![0.0; JBUF],
            w: 0,
            r: 0.0,
            base: src_rate / dst_rate,
            src_rate,
            dst_rate,
            ready: false,
            margin: floor,
            floor,
            win_min: f64::MAX,
            win_n: 0,
            calm: 0,
            adj: 0.0,
            underruns: 0,
        }
    }

    pub fn push(&mut self, s: &[f32]) {
        for &v in s {
            self.buf[(self.w as usize) & (JBUF - 1)] = v;
            self.w += 1;
        }
    }

    pub fn depth_ms(&self) -> f64 {
        (self.w as f64 - self.r).max(0.0) * 1000.0 / self.src_rate
    }

    pub fn pull(&mut self, out: &mut [f32]) {
        let need = out.len() as f64 * self.base;
        let mut avail = self.w as f64 - self.r;
        if !self.ready {
            if avail < need + self.margin {
                out.fill(0.0);
                return;
            }
            // всё накопленное сверх запаса — чистая задержка
            self.r = self.w as f64 - (need + self.margin);
            avail = need + self.margin;
            self.ready = true;
        }
        if avail < need + 1.0 || avail > self.src_rate * 0.12 {
            if avail < need + 1.0 {
                self.underruns += 1;
                self.calm = 0;
                self.margin = (self.margin + self.src_rate * 0.002).min(self.src_rate * 0.04);
                self.ready = false;
                out.fill(0.0);
                return;
            }
            self.r = self.w as f64 - (need + self.margin);
            avail = need + self.margin;
        }
        let step = self.base * (1.0 + self.adj);
        for o in out.iter_mut() {
            let i = self.r as u64;
            let f = (self.r - i as f64) as f32;
            let a = self.buf[(i as usize) & (JBUF - 1)];
            let b = if i + 1 < self.w { self.buf[(i as usize + 1) & (JBUF - 1)] } else { a };
            *o = a + (b - a) * f;
            self.r += step;
        }
        self.win_min = self.win_min.min(avail - need);
        self.win_n += out.len();
        if self.win_n as f64 >= self.dst_rate {
            let excess = self.win_min - self.margin;
            if excess > self.src_rate * 0.006 {
                self.r += excess;
                self.adj = 0.0;
            } else {
                self.adj = (excess / self.src_rate).clamp(-0.004, 0.004);
            }
            self.calm += 1;
            if self.calm >= 20 {
                self.calm = 0;
                self.margin = (self.margin - self.src_rate * 0.0005).max(self.floor);
            }
            self.win_min = f64::MAX;
            self.win_n = 0;
        }
    }
}

// --- Темп вывода -----------------------------------------------------------------------------------------------------

/// Звук пишется в буфер устройства сразу, как только пришёл с микрофона, — своей очереди нет, очередью служит сам буфер.
/// `Pacer` пересчитывает частоту и чуть подстраивает скорость, чтобы перед очередной записью в буфере оставался
/// только небольшой запас (`margin`): часы микрофона и устройства вывода не совпадают.
pub struct Pacer {
    base: f64,
    rate: f64,
    /// Позиция чтения в следующем блоке; −1…0 — между последним отсчётом прошлого и первым нового.
    pos: f64,
    last: f32,
    margin: f64,
    floor: f64,
    win_min: f64,
    win_n: usize,
    calm: u32,
    adj: f64,
    started: bool,
    pub underruns: u32,
    /// Предел запаса: запас плюс блоки должны помещаться в буфер устройства.
    max_margin: f64,
    /// Сколько раз пришлось отрезать накопившийся звук.
    pub cuts: u32,
}

impl Pacer {
    pub fn limit_margin(&mut self, frames: f64) {
        self.max_margin = frames.max(self.floor);
        self.margin = self.margin.min(self.max_margin);
    }

    pub fn new(src_rate: f64, dst_rate: f64, margin_ms: f64) -> Self {
        let floor = dst_rate * margin_ms / 1000.0;
        Self {
            base: src_rate / dst_rate,
            rate: dst_rate,
            pos: 0.0,
            last: 0.0,
            margin: floor,
            floor,
            win_min: f64::MAX,
            win_n: 0,
            calm: 0,
            adj: 0.0,
            started: false,
            underruns: 0,
            max_margin: dst_rate * 0.03,
            cuts: 0,
        }
    }

    /// `padding` — сколько кадров ещё не сыграно в буфере устройства; в `out` — что дописать прямо сейчас.
    pub fn process(&mut self, block: &[f32], padding: usize, out: &mut Vec<f32>) {
        out.clear();
        if block.is_empty() {
            return;
        }
        if !self.started || padding == 0 {
            if self.started {
                self.underruns += 1;
                self.calm = 0;
                self.margin = (self.margin + self.rate * 0.002).min(self.max_margin);
            }
            self.started = true;
            out.resize((self.margin as usize).saturating_sub(padding), 0.0);
            self.win_min = f64::MAX;
            self.win_n = 0;
        } else {
            self.win_min = self.win_min.min(padding as f64);
        }
        let step = self.base * (1.0 + self.adj);
        let end = block.len() as f64 - 1.0;
        while self.pos <= end {
            let i = self.pos.floor();
            let f = (self.pos - i) as f32;
            let a = if i < 0.0 { self.last } else { block[i as usize] };
            let b = block[((i + 1.0) as usize).min(block.len() - 1)];
            out.push(a + (b - a) * f);
            self.pos += step;
        }
        self.pos -= block.len() as f64;
        self.last = block[block.len() - 1];
        self.win_n += out.len();
        if self.win_n as f64 >= self.rate && self.win_min < f64::MAX {
            let excess = self.win_min - self.margin;
            if excess > self.rate * 0.006 {
                // накопилась чистая задержка — отрезаем сразу
                let cut = (excess as usize).min(out.len());
                out.drain(..cut);
                self.cuts += 1;
                self.adj = 0.0;
            } else {
                self.adj = (excess / self.rate * 0.5).clamp(-0.004, 0.004);
            }
            self.calm += 1;
            if self.calm >= 20 {
                self.calm = 0;
                self.margin = (self.margin - self.rate * 0.0005).max(self.floor);
            }
            self.win_min = f64::MAX;
            self.win_n = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(sr: f64, f: f64, secs: f64, a: f64) -> Vec<f32> {
        (0..(sr * secs) as usize).map(|i| (a * (2.0 * PI * f * i as f64 / sr).sin()) as f32).collect()
    }
    fn rms(x: &[f32]) -> f64 {
        (x.iter().map(|&v| (v as f64).powi(2)).sum::<f64>() / x.len() as f64).sqrt()
    }
    fn run(c: &Controls, input: &[f32]) -> Vec<f32> {
        let mut chain = Chain::new(48000.0, c);
        let mut buf = input.to_vec();
        for b in buf.chunks_mut(480) {
            chain.input_stage(b);
            chain.effects(b);
        }
        buf
    }

    /// Слова, сказанные при выключенном микрофоне или эффектах, не должны всплывать эхом после включения.
    fn tail_after(off: impl Fn(&mut Controls)) -> f64 {
        let mut on = Controls::default();
        on.params.echo_mix = 0.6;
        on.params.echo_time = 0.4;
        on.params.echo_feedback = 0.6;
        on.params.reverb_mix = 0.5;
        on.params.reverb_size = 3.0;
        let mut silent = on.clone();
        off(&mut silent);
        let mut chain = Chain::new(48000.0, &silent);
        let mut secret = sine(48000.0, 300.0, 1.0, 0.5);
        for b in secret.chunks_mut(480) {
            chain.effects(b);
        }
        chain.set(on);
        let mut after = vec![0.0f32; 48000];
        for b in after.chunks_mut(480) {
            chain.effects(b);
        }
        rms(&after)
    }

    #[test]
    fn distortion_and_ring_keep_loudness() {
        for a in [0.12, 0.45, 1.0] {
            let drive = 1.0 + a * 40.0;
            let y = distort(LOUDNESS_REF, a, drive) * distortion_makeup(a);
            assert!((y - LOUDNESS_REF).abs() < 1e-9);
            // тихий фон: не больше 16,5 дБ даже на максимуме (было 32)
            assert!(distort(0.01, a, drive) * distortion_makeup(a) / 0.01 < 6.7);
        }
        assert_eq!(distortion_makeup(0.0), 1.0);
        assert_eq!(ring_makeup(0.0), 1.0);
        assert!((ring_makeup(1.0) - 2f64.sqrt()).abs() < 1e-9);
    }

    #[test]
    fn muted_speech_never_comes_back_as_echo() {
        let tail = tail_after(|c| c.muted = true);
        assert!(tail < 1e-4, "{tail}");
    }

    #[test]
    fn bypassed_speech_never_comes_back_as_echo() {
        let tail = tail_after(|c| c.bypass = true);
        assert!(tail < 1e-4, "{tail}");
    }

    fn impulse_energy(sr: f64, size: f64) -> f64 {
        let mut r = Reverb::new(sr, size);
        let len = (sr * 1.2 * size * 0.7) as usize;
        (0..len).map(|i| r.run(if i == 0 { 1.0 } else { 0.0 }).powi(2)).sum()
    }

    #[test]
    fn reverb_table_matches_energy() {
        for sr in [44100.0, 48000.0, 96000.0] {
            for size in [0.3, 0.45, 0.6, 0.9, 1.2, 1.5, 1.8, 2.3, 3.0, 3.4, 4.0] {
                let ratio = impulse_energy(sr, size) / (0.063 * size);
                assert!((0.85..1.18).contains(&ratio), "sr {sr} size {size}: {ratio}");
            }
        }
    }

    #[test]
    fn reverb_size_change_keeps_the_tail() {
        let mut r = Reverb::new(48000.0, 3.0);
        for i in 0..4800 {
            r.run(if i < 480 { 0.5 } else { 0.0 });
        }
        r.set_size(2.9);
        let tail: f64 = (0..4800).map(|_| r.run(0.0).powi(2)).sum();
        assert!(tail > 1e-6, "хвост оборван: {tail}");
    }

    #[test]
    fn original_is_bit_transparent() {
        let x = sine(48000.0, 440.0, 0.3, 0.5);
        assert_eq!(run(&Controls::default(), &x), x);
    }

    #[test]
    fn limiter_bounds_overload_and_mute_is_silent() {
        let x = sine(48000.0, 440.0, 0.3, 1.0);
        let mut c = Controls { input_gain_db: 24.0, ..Default::default() };
        assert!(run(&c, &x).iter().all(|v| v.abs() <= 1.0));
        c.muted = true;
        assert!(rms(&run(&c, &x)[4800..]) < 1e-4);
    }

    #[test]
    fn echo_does_not_replay_what_was_said_while_it_was_off() {
        let mut on = Controls::default();
        on.params.echo_mix = 0.8;
        on.params.echo_time = 0.3;
        let off = Controls::default();
        let mut chain = Chain::new(48000.0, &on);
        chain.effects(&mut vec![0.0; 4800]);
        chain.set(off);
        chain.effects(&mut vec![0.0; 4800]);
        // сказано при выключенном эхе
        chain.effects(&mut sine(48000.0, 440.0, 0.4, 0.5));
        chain.set(on);
        let mut after = vec![0.0; 24000];
        chain.effects(&mut after);
        assert!(rms(&after[4800..]) < 1e-3, "эхо повторило сказанное раньше: {}", rms(&after[4800..]));
    }

    #[test]
    fn pitch_shifts_frequency() {
        let mut c = Controls::default();
        c.params.pitch = 12.0;
        let y = run(&c, &sine(48000.0, 300.0, 2.0, 0.5));
        let s = &y[48000..];
        let crossings = s.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() as f64;
        assert!((crossings - 600.0).abs() < 60.0, "{crossings}");
    }

    #[test]
    fn effects_stay_finite_and_bounded() {
        let mut c = Controls::default();
        c.params = Params {
            pitch: -8.0, robot: 1.0, distortion: 1.0, echo_mix: 1.0, echo_feedback: 0.9, reverb_mix: 1.0,
            reverb_size: 4.0, radio_band: 1.0, radio_noise: 1.0, out_gain: 12.0, ..Params::default()
        };
        c.gate.enabled = true;
        let y = run(&c, &sine(48000.0, 200.0, 3.0, 0.9));
        assert!(y.iter().all(|v| v.is_finite() && v.abs() <= 1.0));
    }

    #[test]
    fn reverb_energy_matches_web_convolver() {
        for size in [0.5, 1.5, 3.5] {
            let mut r = Reverb::new(48000.0, size);
            let e: f64 = (0..48000 * 8).map(|i| r.run(if i == 0 { 1.0 } else { 0.0 }).powi(2)).sum();
            let want = 0.063 * size;
            assert!(e > want * 0.8 && e < want * 1.25, "size {size}: {e} vs {want}");
        }
    }

    #[test]
    fn gate_without_clicks_only_delays() {
        let x = sine(48000.0, 440.0, 0.5, 0.3);
        let mut g = ClickGate::new(48000.0);
        let mut y = x.clone();
        g.process(&mut y);
        for i in 8000..20000 {
            assert!((y[i] - x[i - GATE_LATENCY_SAMPLES]).abs() < 2e-3);
        }
    }

    #[test]
    fn jitter_survives_drift_and_keeps_depth_small() {
        for (src, dst) in [(48000.0, 48000.0), (48010.0, 48000.0), (47990.0, 48000.0), (44100.0, 48000.0)] {
            let mut j = Jitter::new(src, dst, 2.0);
            let mut acc = 0.0;
            let mut max_depth: f64 = 0.0;
            let mut late = 0;
            let mut out = [0.0f32; 480];
            for block in 0..6000 {
                acc += src / 100.0;
                let n = acc as usize;
                acc -= n as f64;
                j.push(&vec![0.1; n]);
                j.pull(&mut out);
                if block > 500 {
                    max_depth = max_depth.max(j.depth_ms());
                }
                if block == 3000 {
                    late = j.underruns;
                }
            }
            assert!(j.underruns - late <= 1, "{src}: underruns {}", j.underruns);
            assert!(max_depth < 25.0, "{src}: {max_depth}");
        }
    }

    #[test]
    fn pacer_keeps_device_buffer_small_despite_drift() {
        for (src, dst) in [(48000.0, 48000.0), (48010.0, 48000.0), (47990.0, 48000.0), (44100.0, 48000.0), (48000.0, 44100.0)] {
            let mut p = Pacer::new(src, dst, 3.0);
            let (mut acc, mut padding, mut out) = (0.0f64, 0.0f64, Vec::new());
            let (mut late, mut worst) = (0, 0.0f64);
            for block in 0..12000 {
                acc += src / 100.0;
                let n = acc as usize;
                acc -= n as f64;
                padding = (padding - dst / 100.0).max(0.0);
                p.process(&vec![0.1; n], padding as usize, &mut out);
                padding += out.len() as f64;
                if block > 1000 {
                    worst = worst.max(padding);
                }
                if block == 6000 {
                    late = p.underruns;
                }
            }
            assert!(p.underruns - late <= 1, "{src}->{dst}: underruns {}", p.underruns);
            // период 10 мс + запас: в буфере не больше 25 мс
            assert!(worst < dst * 0.025, "{src}->{dst}: {}", worst / dst * 1000.0);
        }
    }

    #[test]
    fn pacer_fits_bounded_buffer_with_late_blocks() {
        // блоки по 10 мс приходят то вовремя, то парой; буфер 100 мс — ничего не должно теряться
        let mut p = Pacer::new(48000.0, 48000.0, 4.0);
        p.limit_margin(1440.0);
        let (mut padding, mut held, mut out, mut late) = (0usize, 0, Vec::new(), 0);
        for tick in 0..20000 {
            padding = padding.saturating_sub(480);
            held += 1;
            if tick % 97 == 0 {
                continue; // блок опоздал на тик
            }
            for _ in 0..held {
                p.process(&[0.1; 480], padding, &mut out);
                padding += out.len();
                assert!(padding <= 4800);
            }
            held = 0;
            if tick == 10000 {
                late = p.underruns;
            }
        }
        assert!(p.underruns - late <= 3, "underruns {} -> {}", late, p.underruns);
    }

    #[test]
    fn pacer_resamples_without_gaps() {
        let x = sine(48000.0, 440.0, 1.0, 0.5);
        let mut p = Pacer::new(48000.0, 48000.0, 3.0);
        let (mut out, mut all) = (Vec::new(), Vec::new());
        for (i, b) in x.chunks(480).enumerate() {
            p.process(b, if i == 0 { 0 } else { 200 }, &mut out);
            all.extend_from_slice(&out);
        }
        assert!(all[200..].windows(2).all(|w| (w[1] - w[0]).abs() < 0.04));
    }

    /// Сверка с JS-воркетами: `VM_GOLDEN=<папка>` с input.f32 и результатами (см. scripts/golden.mjs).
    #[test]
    fn matches_js_worklets_when_golden_present() {
        let Ok(dir) = std::env::var("VM_GOLDEN") else { return };
        let read = |n: &str| -> Vec<f32> {
            std::fs::read(format!("{dir}/{n}")).unwrap().chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()
        };
        let x = read("input.f32");
        for semis in [-8.0, -2.0, 4.0, 11.0] {
            let want = read(&format!("pitch_{semis}.f32"));
            let mut p = PitchShifter::new(48000.0);
            let mut y = x.clone();
            for b in y.chunks_mut(128) {
                p.process(b, (2f64.powf(semis / 12.0) as f32) as f64, (pitch_window_sec(semis) as f32) as f64);
            }
            let err = y.iter().zip(&want).map(|(a, b)| (a - b).abs()).fold(0.0, f32::max);
            println!("pitch {semis}: max error {err}");
            assert!(err < 1e-4);
        }
        let want = read("gate.f32");
        let mut g = ClickGate::new(48000.0);
        let mut y = x.clone();
        g.process(&mut y);
        let err = y.iter().zip(&want).map(|(a, b)| (a - b).abs()).fold(0.0, f32::max);
        println!("gate: max error {err}, clicks {}", g.clicks);
        assert!(err < 1e-4);
        assert!(g.clicks > 0);
    }
}

#[cfg(test)]
mod gate_counter_tests {
    use super::*;

    #[test]
    fn click_counter_survives_switching_the_gate_off_and_on() {
        let mut c = Controls::default();
        c.gate.enabled = true;
        let mut chain = Chain::new(48000.0, &c);
        chain.gate.as_mut().unwrap().clicks = 7;
        c.gate.enabled = false;
        chain.set(c.clone());
        assert_eq!(chain.gate_clicks(), 7);
        c.gate.enabled = true;
        chain.set(c);
        assert_eq!(chain.gate_clicks(), 7);
    }
}
