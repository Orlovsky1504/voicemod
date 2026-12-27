//! «Прямой» звуковой тракт Windows: микрофон (WASAPI) → обработка (`dsp.rs`) → виртуальный кабель и наушники (WASAPI),
//! целиком в этом процессе, без WebView2.
//!
//! Зачем. Путь «WASAPI → IPC → окно → Web Audio → Chromium → кабель» давал около 100 мс задержки, а окно WebView2
//! приходилось держать в памяти ради звука. Здесь звук идёт напрямую, а окно в трее можно выгрузить целиком.
//!
//! Потоки: «обработка» (ждёт микрофон, считает эффекты) и по одному на каждое устройство вывода. Если устройство
//! пропало, поток обработки пробует открыть всё заново (сон, переподключение, перезапуск службы звука).
//!
//! Безопасность: в строгом режиме голос уходит только в явно названное устройство — никогда в «по умолчанию».

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::AppHandle;

use crate::dsp::{Controls, Spectrum};

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LiveConfig {
    /// Названия устройств, как их видит страница. Пусто — устройство по умолчанию.
    pub input: String,
    pub output: String,
    /// Устройство записи «после внешней обработки»; пусто — не читать.
    pub post: String,
    /// Голос идёт только в названное устройство `output` (виртуальный кабель).
    pub strict: bool,
    /// Тестовый режим: основного выхода нет, только прослушивание.
    pub preview: bool,
    /// Голос идёт в обычное устройство вывода (динамики), а не в виртуальный кабель, — для подсказки значка в трее.
    pub speakers: bool,
    /// Произвольные данные страницы — возвращаются ей после перезагрузки интерфейса.
    pub meta: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub running: bool,
    pub recovering: bool,
    pub error: String,
    pub sample_rate: u32,
    pub input_device: String,
    pub output_device: String,
    /// Звук идёт уже не с того устройства, что при запуске («по умолчанию» переехало) — странице надо взять новое название.
    pub input_followed: bool,
    pub output_followed: bool,
    pub low_latency: bool,
    /// Части задержки, мс.
    pub capture_ms: f64,
    pub render_ms: f64,
    pub output_period_ms: f64,
    pub dropped_frames: u32,
    pub latency_cuts: u32,
    pub capture_gaps: u32,
    pub output_buffer_ms: f64,
    pub pitch_ms: f64,
    pub gate_ms: f64,
    pub underruns: u32,
    pub gate_clicks: u32,
    pub monitor_error: String,
    pub post_active: bool,
    pub post_error: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct State {
    #[serde(flatten)]
    pub stats: Stats,
    pub input: f64,
    pub output: f64,
    pub post: f64,
    pub spectrum: Option<Vec<u8>>,
    pub config: LiveConfig,
}

/// Последние 2048 отсчётов — для уровней и спектра.
#[cfg_attr(not(windows), allow(dead_code))]
struct Ring {
    buf: [f32; Spectrum::N],
    pos: usize,
}

impl Ring {
    fn new() -> Self {
        Self { buf: [0.0; Spectrum::N], pos: 0 }
    }
    #[cfg_attr(not(windows), allow(dead_code))]
    fn push(&mut self, s: &[f32]) {
        for &v in s {
            self.buf[self.pos] = v;
            self.pos = (self.pos + 1) % Spectrum::N;
        }
    }
    fn rms(&self) -> f64 {
        (self.buf.iter().map(|&v| f64::from(v) * f64::from(v)).sum::<f64>() / Spectrum::N as f64).sqrt()
    }
    fn ordered(&self) -> Vec<f32> {
        self.buf[self.pos..].iter().chain(&self.buf[..self.pos]).copied().collect()
    }
}

struct Scope {
    input: Ring,
    output: Ring,
    post: Ring,
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) struct Shared {
    controls: Mutex<Controls>,
    version: AtomicU64,
    stop: AtomicBool,
    stats: Mutex<Stats>,
    scope: Mutex<Scope>,
    /// Получатель блоков входа (запись образцов щелчков).
    tap: Mutex<Option<Channel<InvokeResponseBody>>>,
}

struct Session {
    config: LiveConfig,
    shared: Arc<Shared>,
    thread: Option<std::thread::JoinHandle<()>>,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);
/// Последний запуск — чтобы голос можно было включить из трея, когда окна нет.
static LAST: Mutex<Option<(LiveConfig, Controls)>> = Mutex::new(None);
static SPECTRUM: Mutex<Option<Spectrum>> = Mutex::new(None);
/// Запуск и остановка выполняются строго по очереди.
static CONTROL: Mutex<()> = Mutex::new(());

/// Окно выгружено: за сменой устройств «по умолчанию» следить некому, кроме оболочки. Пока окно есть, этим занимается
/// страница (она перезапускает голос со всеми проверками).
static PAGE_GONE: AtomicBool = AtomicBool::new(false);

pub fn set_page_gone(gone: bool) {
    PAGE_GONE.store(gone, Ordering::SeqCst);
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Идёт ли голос (или восстанавливается после обрыва).
pub fn is_running() -> bool {
    lock(&SESSION).as_ref().is_some_and(|s| lock(&s.shared.stats).running)
}

/// Почему «голос работает» было бы неправдой (пусто — всё так и есть). Порядок тот же, что у подсказки страницы (App.tsx).
fn note_for(recovering: bool, silent: bool, preview: bool, speakers: bool, backup_mic: bool, controls: &Controls) -> &'static str {
    if recovering {
        "восстанавливаю устройство"
    } else if controls.muted {
        "микрофон выключен"
    } else if silent {
        "тишина с микрофона"
    } else if preview {
        "тест: в программы не идёт"
    } else if speakers {
        "в динамики, не в кабель"
    } else if controls.bypass {
        "эффекты выключены"
    } else if backup_mic {
        "запасной микрофон"
    } else {
        ""
    }
}

/// Голос идёт с запасного микрофона: страница записывает это в `meta` (`JSON.stringify`, без пробелов).
/// Без этого значок после восстановления устройства снова писал «голос работает» поверх пометки страницы.
fn uses_backup_mic(meta: &str) -> bool {
    meta.split_once("\"missingMicId\":\"").is_some_and(|(_, rest)| !rest.starts_with('"'))
}

/// Тот же порог и срок, что у страницы (`silentMic.ts`): цифровой ноль 8 секунд подряд.
const SILENCE_RMS: f64 = 1e-6;
const SILENCE_SECONDS: u32 = 8;
/// Сколько секунд подряд микрофон отдаёт тишину (считает `watch_tray`).
static SILENT_FOR: AtomicU32 = AtomicU32::new(0);

/// Новое значение счётчика тишины после очередной секундной проверки.
fn silence_step(seconds: u32, rms: f64, recovering: bool) -> u32 {
    if recovering || rms > SILENCE_RMS {
        0
    } else {
        seconds.saturating_add(1)
    }
}

/// Пояснение для подсказки значка по фактическому состоянию прямого тракта.
pub fn tray_note() -> &'static str {
    let session = lock(&SESSION);
    let Some(s) = session.as_ref() else { return "" };
    let recovering = lock(&s.shared.stats).recovering;
    let controls = lock(&s.shared.controls);
    let silent = SILENT_FOR.load(Ordering::SeqCst) >= SILENCE_SECONDS;
    note_for(recovering, silent, s.config.preview, s.config.speakers, uses_backup_mic(&s.config.meta), &controls)
}

/// Следит за прямым трактом, когда окна может не быть: устройство пропало или вернулось — подсказка значка меняется.
/// Обновляет её только при смене состояния, поэтому подсказку веб-движка (её ставит страница) не трогает.
pub fn watch_tray(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = "";
        loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if !is_running() {
                last = "";
                SILENT_FOR.store(0, Ordering::SeqCst);
                continue;
            }
            // окна может не быть — тишину с микрофона тогда замечать некому, кроме оболочки
            if let Some(s) = lock(&SESSION).as_ref() {
                let recovering = lock(&s.shared.stats).recovering;
                let rms = lock(&s.shared.scope).input.rms();
                SILENT_FOR.store(silence_step(SILENT_FOR.load(Ordering::SeqCst), rms, recovering), Ordering::SeqCst);
            }
            let note = tray_note();
            if note != last {
                last = note;
                crate::shell::set_running_label(&app, true);
            }
        }
    });
}

fn stop_locked() {
    // новый запуск (другой микрофон) не наследует прежнюю тишину
    SILENT_FOR.store(0, Ordering::SeqCst);
    let session = lock(&SESSION).take();
    if let Some(mut s) = session {
        s.shared.stop.store(true, Ordering::SeqCst);
        if let Some(t) = s.thread.take() {
            let _ = t.join();
        }
    }
}

pub fn stop() {
    let _c = lock(&CONTROL);
    stop_locked();
}

fn start(config: LiveConfig, controls: Controls) -> Result<Stats, String> {
    let _c = lock(&CONTROL);
    stop_locked();
    if config.strict && !config.preview && (config.output.trim().is_empty() || crate::native_mic::is_alias(&config.output)) {
        return Err("Не выбран виртуальный микрофон.".into());
    }
    let shared = Arc::new(Shared {
        controls: Mutex::new(controls.clone().sanitized()),
        version: AtomicU64::new(1),
        stop: AtomicBool::new(false),
        stats: Mutex::new(Stats::default()),
        scope: Mutex::new(Scope { input: Ring::new(), output: Ring::new(), post: Ring::new() }),
        tap: Mutex::new(None),
    });
    let thread = imp::spawn(config.clone(), shared.clone())?;
    let stats = lock(&shared.stats).clone();
    *lock(&LAST) = Some((config.clone(), controls));
    *lock(&SESSION) = Some(Session { config, shared, thread: Some(thread) });
    Ok(stats)
}

/// Прошлый запуск шёл не с теми устройствами, что выбраны: запасной микрофон или системный выход вместо пропавшего.
/// Повторять его «вслепую» нельзя — выбранное могли уже подключить, а проверить это и перейти на него умеет только страница.
fn used_fallback(config: &LiveConfig) -> bool {
    let value = |key: &str| {
        let mark = format!("\"{key}\":\"");
        config.meta.split_once(&mark).and_then(|(_, rest)| rest.split('"').next()).unwrap_or("")
    };
    let output_replaced = !config.strict && !value("requestedOutputId").is_empty() && value("virtualMicId").is_empty();
    uses_backup_mic(&config.meta) || output_replaced
}

/// «Запустить / остановить голос» из меню значка, когда окна нет. `false` — нужно показать окно.
pub fn toggle_headless() -> bool {
    if is_running() {
        stop();
        return true;
    }
    let last = lock(&LAST).clone();
    match last {
        // тестовый режим из трея не поднимаем: «Запустить голос» — это голос в кабель, а не прослушивание себя
        Some((config, controls)) if !config.preview && !used_fallback(&config) => start(config, controls).is_ok(),
        _ => false,
    }
}

/// Настройки в окне изменились при остановленном прямом тракте — запомненный запуск устарел. Запуск из трея тогда идёт
/// через страницу, с актуальными настройками (см. `shell::tray_toggle`).
#[tauri::command]
pub fn engine_forget() {
    *lock(&LAST) = None;
}

#[tauri::command]
pub async fn engine_start(app: AppHandle, config: LiveConfig, controls: Controls) -> Result<Stats, String> {
    let r = tauri::async_runtime::spawn_blocking(move || start(config, controls))
        .await
        .map_err(|e| format!("Внутренняя ошибка: {e}"))?;
    if r.is_ok() {
        crate::shell::set_running_label(&app, true);
    }
    r
}

#[tauri::command]
pub async fn engine_stop(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(stop).await;
    crate::shell::set_running_label(&app, false);
}

#[tauri::command]
pub fn engine_update(controls: Controls) {
    if let Some(s) = lock(&SESSION).as_ref() {
        let c = controls.clone().sanitized();
        let mut cur = lock(&s.shared.controls);
        if *cur != c {
            *cur = c;
            s.shared.version.fetch_add(1, Ordering::SeqCst);
        }
    }
    if let Some(last) = lock(&LAST).as_mut() {
        last.1 = controls;
    }
}

/// Страница обновляет свои данные (что восстановить после перезагрузки интерфейса).
#[tauri::command]
pub fn engine_set_meta(meta: String) {
    if let Some(s) = lock(&SESSION).as_mut() {
        s.config.meta = meta.clone();
    }
    if let Some(last) = lock(&LAST).as_mut() {
        last.0.meta = meta;
    }
}

#[tauri::command]
pub fn engine_state(spectrum: bool) -> State {
    let session = lock(&SESSION);
    let Some(s) = session.as_ref() else { return State::default() };
    let stats = lock(&s.shared.stats).clone();
    let (input, output, post, samples) = {
        let sc = lock(&s.shared.scope);
        (sc.input.rms(), sc.output.rms(), sc.post.rms(), spectrum.then(|| sc.output.ordered()))
    };
    let spectrum = samples.map(|x| lock(&SPECTRUM).get_or_insert_with(Spectrum::new).run(&x));
    State { stats, input, output, post, spectrum, config: s.config.clone() }
}

/// Присылать блоки микрофона (после усиления) — для записи образцов щелчков при работающем голосе.
#[tauri::command]
pub fn engine_tap_start(on_data: Channel<InvokeResponseBody>) -> Result<u32, String> {
    let session = lock(&SESSION);
    let s = session.as_ref().ok_or("Голос не запущен.")?;
    *lock(&s.shared.tap) = Some(on_data);
    let rate = lock(&s.shared.stats).sample_rate;
    Ok(rate)
}

#[tauri::command]
pub fn engine_tap_stop() {
    if let Some(s) = lock(&SESSION).as_ref() {
        *lock(&s.shared.tap) = None;
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn spawn(_c: LiveConfig, _s: Arc<Shared>) -> Result<std::thread::JoinHandle<()>, String> {
        Err("Прямой звуковой тракт доступен только в Windows-версии.".into())
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::dsp::{Chain, Jitter, Pacer};
    use crate::native_mic::{is_virtual_device, raise_thread_priority, unsuitable_default_mic};
    use crate::wasapi_ll::{default_device, Capture, Render};
    use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
    use std::thread::JoinHandle;
    use std::time::{Duration, Instant};

    #[derive(Default)]
    struct SinkMeter {
        period_us: AtomicU32,
        dropped: AtomicU32,
        cuts: AtomicU32,
        buffer_us: AtomicU32,
        render_us: AtomicU32,
        underruns: AtomicU32,
        /// Открыто «устройство по умолчанию», а Windows назначила другое — поток пора открыть заново.
        moved: AtomicBool,
    }

    struct SinkInfo {
        id: String,
        device: String,
    }

    /// Поток вывода в одно устройство.
    struct Sink {
        tx: Option<SyncSender<Vec<f32>>>,
        ready: Receiver<Result<SinkInfo, String>>,
        dead: Arc<Mutex<Option<String>>>,
        stop: Arc<AtomicBool>,
        meter: Arc<SinkMeter>,
        thread: Option<JoinHandle<()>>,
    }

    impl Sink {
        /// `block_sec` — какими порциями приходит звук с микрофона.
        /// `follow_default` — следить за сменой устройства по умолчанию (см. `SinkMeter::moved`).
        fn spawn(label: String, forbidden: String, src_rate: u32, block_sec: f64, follow_default: bool) -> Result<Self, String> {
            let (tx, rx) = mpsc::sync_channel::<Vec<f32>>(64);
            let (ready_tx, ready) = mpsc::channel();
            let dead = Arc::new(Mutex::new(None));
            let stop = Arc::new(AtomicBool::new(false));
            let meter = Arc::new(SinkMeter::default());
            let (d, s, m) = (dead.clone(), stop.clone(), meter.clone());
            let thread = std::thread::Builder::new()
                .name("live-out".into())
                .spawn(move || {
                    raise_thread_priority();
                    let out = match Render::open(&label, &forbidden, block_sec) {
                        Ok(o) => o,
                        Err(e) => {
                            let _ = ready_tx.send(Err(e));
                            return;
                        }
                    };
                    let _ = ready_tx.send(Ok(SinkInfo { id: out.id.clone(), device: out.device.clone() }));
                    if let Err(e) = render_loop(&out, rx, src_rate, follow_default, &s, &m) {
                        *lock(&d) = Some(e);
                    }
                })
                .map_err(|e| e.to_string())?;
            Ok(Self { tx: Some(tx), ready, dead, stop, meter, thread: Some(thread) })
        }

        fn push(&self, block: &[f32]) {
            if let Some(tx) = &self.tx {
                let _ = tx.try_send(block.to_vec());
            }
        }

        fn failure(&self) -> Option<String> {
            lock(&self.dead).clone()
        }
    }

    impl Drop for Sink {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            self.tx = None;
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }

    /// Ждёт блок от потока обработки и сразу дописывает его в буфер устройства — без промежуточной очереди.
    fn render_loop(
        out: &Render,
        rx: Receiver<Vec<f32>>,
        src_rate: u32,
        follow_default: bool,
        stop: &AtomicBool,
        meter: &SinkMeter,
    ) -> Result<(), String> {
        let rate = f64::from(out.sample_rate);
        let mut pacer = Pacer::new(f64::from(src_rate), rate, 4.0);
        let mut block = Vec::new();
        let started = Instant::now();
        let mut early = 0;
        let mut avg_padding = 0.0;
        let mut checked = Instant::now();
        while !stop.load(Ordering::SeqCst) {
            if follow_default && checked.elapsed() > Duration::from_secs(1) {
                checked = Instant::now();
                if out.default_moved() {
                    meter.moved.store(true, Ordering::Relaxed);
                }
            }
            let input = match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(b) => b,
                Err(RecvTimeoutError::Timeout) => {
                    out.padding()?; // так замечаем пропавшее устройство
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => break,
            };
            let padding = out.padding()?;
            pacer.limit_margin(f64::from(out.buffer_frames) - 2.0 * input.len() as f64 * rate / f64::from(src_rate));
            pacer.process(&input, padding as usize, &mut block);
            let room = out.buffer_frames.saturating_sub(padding) as usize;
            if block.len() > room {
                meter.dropped.fetch_add((block.len() - room) as u32, Ordering::Relaxed);
            }
            out.write(&block[..block.len().min(room)])?;
            meter.cuts.store(pacer.cuts, Ordering::Relaxed);
            meter.period_us.store((f64::from(out.period_frames) / rate * 1e6) as u32, Ordering::Relaxed);
            meter.buffer_us.store((f64::from(out.buffer_frames) / rate * 1e6) as u32, Ordering::Relaxed);
            avg_padding += (f64::from(padding) - avg_padding) * 0.05;
            meter.render_us.store(((avg_padding + f64::from(out.period_frames) / 2.0) / rate * 1e6) as u32, Ordering::Relaxed);
            // обрывы прогрева (первые 3 с) — не щелчки в разговоре
            if started.elapsed() < Duration::from_secs(3) {
                early = pacer.underruns;
            }
            meter.underruns.store(pacer.underruns - early, Ordering::Relaxed);
        }
        Ok(())
    }

    /// Захват «после внешней обработки» в отдельном потоке; блоки складываются в общую очередь.
    struct Post {
        stop: Arc<AtomicBool>,
        queue: Arc<Mutex<Option<Jitter>>>,
        thread: Option<JoinHandle<()>>,
    }

    impl Post {
        fn spawn(label: String, main_rate: u32, shared: Arc<Shared>) -> Self {
            let stop = Arc::new(AtomicBool::new(false));
            let queue = Arc::new(Mutex::new(None::<Jitter>));
            let (s, q) = (stop.clone(), queue.clone());
            let thread = std::thread::spawn(move || {
                let fail = |e: String| {
                    // без очереди «слушать после обработки» возвращается к выходу приложения, а не молчит
                    *lock(&q) = None;
                    let mut st = lock(&shared.stats);
                    st.post_active = false;
                    st.post_error = e;
                };
                let capture = match Capture::open(&label) {
                    Ok(c) => c,
                    Err(e) => return fail(e),
                };
                *lock(&q) = Some(Jitter::new(f64::from(capture.sample_rate), f64::from(main_rate), 5.0));
                {
                    let mut st = lock(&shared.stats);
                    st.post_active = true;
                    st.post_error.clear();
                }
                let r = capture.run(
                    || !s.load(Ordering::SeqCst),
                    |b| {
                        lock(&shared.scope).post.push(&b);
                        if let Some(j) = lock(&q).as_mut() {
                            j.push(&b);
                        }
                    },
                );
                if let Err(e) = r {
                    fail(e);
                }
            });
            Self { stop, queue, thread: Some(thread) }
        }
    }

    impl Drop for Post {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }

    type Ready = mpsc::Sender<Result<(), String>>;

    /// «Ошибка», по которой поток сразу открывает устройства заново: это не обрыв.
    const DEFAULT_MOVED: &str = "устройство по умолчанию сменилось";

    /// Один «заход»: открыть устройства и гнать звук, пока не попросят остановиться или что-то не пропадёт.
    fn run_once(config: &LiveConfig, shared: &Arc<Shared>, low: bool, ready: &mut Option<Ready>) -> Result<(), String> {
        let mut capture = Capture::open_with(&config.input, low).map_err(|e| format!("Микрофон: {e}"))?;
        // пустое название — «по умолчанию» (страница передаёт именно так; названное устройство не подменяется)
        let follow_mic = config.input.trim().is_empty();
        let (previous_input, previous_output) = {
            let st = lock(&shared.stats);
            (st.input_device.clone(), st.output_device.clone())
        };
        // «по умолчанию» мог стать кабель (выдернули микрофон): читать свой же выход нельзя — берём прежний или ждём
        let sink_name = if config.output.trim().is_empty() { &previous_output } else { &config.output };
        if follow_mic && unsuitable_default_mic(&capture.device, sink_name) {
            if previous_input.is_empty() {
                return Err(format!("Микрофон: по умолчанию стоит «{}», а это не микрофон", capture.device));
            }
            capture = Capture::open_with(&previous_input, low).map_err(|e| format!("Микрофон: {e}"))?;
        }
        let rate = capture.sample_rate;
        let block_sec = f64::from(capture.period_frames.max(64)) / f64::from(rate);
        let mut output = None;
        let mut output_id = String::new();
        let mut output_device = String::new();
        if !config.preview {
            let sink = Sink::spawn(config.output.clone(), String::new(), rate, block_sec, false)?;
            let info = sink
                .ready
                .recv_timeout(Duration::from_secs(6))
                .map_err(|_| "Windows слишком долго открывает устройство вывода.".to_string())?
                .map_err(|e| format!("Виртуальный микрофон: {e}"))?;
            output_id = info.id;
            output_device = info.device;
            output = Some(sink);
        }
        let post = (!config.post.is_empty()).then(|| Post::spawn(config.post.clone(), rate, shared.clone()));
        let mut controls = lock(&shared.controls).clone();
        let mut version = shared.version.load(Ordering::SeqCst);
        let mut chain = Chain::new(f64::from(rate), &controls);
        let mut monitor: Option<Sink> = None;
        let mut monitor_failed = false;
        let mut monitor_failed_at = Instant::now();
        // счётчик щелчков ведётся с запуска голоса: восстановление после обрыва его не обнуляет
        let clicks_before = lock(&shared.stats).gate_clicks;
        let mut monitor_label = controls.monitor_device.clone();
        // Повторный заход после обрыва: устройства открылись, но звук ещё не идёт — «восстанавливаю» остаётся до первого
        // блока. Иначе окно и значок на несколько секунд писали «В эфире», пока молчащий микрофон не признавался снова.
        let restarting = ready.is_none();
        let follow_output = !config.strict && !config.preview && config.output.trim().is_empty();
        let (capture_id, output_name, current_output_id) = (capture.id.clone(), output_device.clone(), output_id.clone());
        {
            let mut st = lock(&shared.stats);
            let input_followed = st.input_followed || (follow_mic && !previous_input.is_empty() && previous_input != capture.device);
            let output_followed = st.output_followed || (follow_output && !previous_output.is_empty() && previous_output != output_device);
            *st = Stats {
                running: true,
                recovering: restarting,
                error: if restarting { std::mem::take(&mut st.error) } else { String::new() },
                sample_rate: rate,
                input_device: capture.device.clone(),
                output_device,
                input_followed,
                output_followed,
                low_latency: capture.low_latency,
                capture_ms: f64::from(capture.period_frames) * 500.0 / f64::from(rate),
                post_active: st.post_active,
                post_error: std::mem::take(&mut st.post_error),
                gate_clicks: clicks_before,
                ..Stats::default()
            };
        }
        raise_thread_priority();

        let gaps = capture.gaps.clone();
        let started = Instant::now();
        let last_packet = std::cell::Cell::new(None::<Instant>);
        let failure = std::cell::RefCell::new(None::<String>);
        let mut tap_acc: Vec<f32> = Vec::new();
        let mut post_block: Vec<f32> = Vec::new();
        let mut reported = Instant::now();
        let ready_cell = std::cell::RefCell::new(ready.take());
        let mut defaults_checked = Instant::now();

        let result = capture.run(
            || {
                if shared.stop.load(Ordering::SeqCst) || failure.borrow().is_some() {
                    return false;
                }
                // драйвер открылся, но звук не идёт — пробуем иначе
                let silent_for = last_packet.get().unwrap_or(started).elapsed();
                if silent_for > Duration::from_millis(if last_packet.get().is_none() { 1500 } else { 5000 }) {
                    *failure.borrow_mut() = Some("микрофон не присылает звук".into());
                    return false;
                }
                if PAGE_GONE.load(Ordering::SeqCst) && defaults_checked.elapsed() > Duration::from_secs(1) {
                    defaults_checked = Instant::now();
                    let mic_moved = follow_mic
                        && default_device(true).is_some_and(|(id, name)| id != capture_id && !unsuitable_default_mic(&name, &output_name));
                    // переезжаем только между обычными устройствами: с кабелем изменилось бы то, кто вас слышит
                    let out_moved = follow_output
                        && !is_virtual_device(&output_name)
                        && default_device(false).is_some_and(|(id, name)| id != current_output_id && !is_virtual_device(&name));
                    if mic_moved || out_moved {
                        *failure.borrow_mut() = Some(DEFAULT_MOVED.into());
                        return false;
                    }
                }
                true
            },
            |mut block| {
                if block.is_empty() {
                    return;
                }
                if restarting && last_packet.get().is_none() {
                    let mut st = lock(&shared.stats);
                    st.recovering = false;
                    st.error.clear();
                }
                last_packet.set(Some(Instant::now()));
                if let Some(tx) = ready_cell.borrow_mut().take() {
                    let _ = tx.send(Ok(()));
                }
                let v = shared.version.load(Ordering::SeqCst);
                if v != version {
                    version = v;
                    let was_on = controls.monitor;
                    controls = lock(&shared.controls).clone();
                    chain.set(controls.clone());
                    // сбой прослушивания забывается, только когда меняют само прослушивание: раньше любое движение
                    // ползунка стирало предупреждение и заново создавало поток вывода
                    if controls.monitor != was_on || controls.monitor_device != monitor_label {
                        monitor_failed = false;
                        lock(&shared.stats).monitor_error.clear();
                    }
                    if controls.monitor_device != monitor_label {
                        monitor_label = controls.monitor_device.clone();
                        monitor = None;
                    }
                }
                // наушники могли переподключить — после сбоя прослушивание пробуется снова (окна при этом может не быть)
                if monitor_failed && monitor_failed_at.elapsed() > Duration::from_secs(3) {
                    monitor_failed = false;
                }
                // «по умолчанию» переехало (воткнули наушники): открываем заново там, где это устройство теперь. Раньше список
                // показывал новые наушники, а голос продолжал играть в прежние колонки
                if monitor.as_ref().is_some_and(|m| m.meter.moved.load(Ordering::Relaxed)) {
                    monitor = None;
                }
                // прослушивание открывается и закрывается по переключателю
                if controls.monitor && monitor.is_none() && !monitor_failed {
                    match Sink::spawn(monitor_label.clone(), output_id.clone(), rate, block_sec, monitor_label.is_empty()) {
                        Ok(s) => {
                            monitor = Some(s);
                        }
                        Err(e) => {
                            monitor_failed = true;
                            monitor_failed_at = Instant::now();
                            lock(&shared.stats).monitor_error = e;
                        }
                    }
                } else if !controls.monitor && monitor.is_some() {
                    monitor = None;
                }
                let mut monitor_error = None;
                if let Some(m) = &monitor {
                    let opened = m.ready.try_recv();
                    if matches!(opened, Ok(Ok(_))) {
                        lock(&shared.stats).monitor_error.clear();
                    }
                    if let Ok(Err(e)) = opened {
                        monitor_error = Some(e);
                    } else if let Some(e) = m.failure() {
                        monitor_error = Some(e);
                    }
                }
                if let Some(e) = monitor_error {
                    monitor = None;
                    monitor_failed = true;
                    monitor_failed_at = Instant::now();
                    lock(&shared.stats).monitor_error =
                        format!("Не удалось направить прослушивание на выбранное устройство ({e}) — мониторинг отключён.");
                }

                chain.input_stage(&mut block);
                {
                    let mut tap = lock(&shared.tap);
                    if let Some(ch) = tap.as_ref() {
                        tap_acc.extend_from_slice(&block);
                        // не меньше 1024 отсчётов на сообщение: крупные куски идут без eval и не раздувают память окна
                        if tap_acc.len() >= 1024 {
                            let bytes: Vec<u8> = tap_acc.drain(..).flat_map(f32::to_le_bytes).collect();
                            if ch.send(InvokeResponseBody::Raw(bytes)).is_err() {
                                *tap = None;
                            }
                        }
                    } else {
                        tap_acc = Vec::new();
                    }
                }
                lock(&shared.scope).input.push(&block);
                chain.effects(&mut block);
                lock(&shared.scope).output.push(&block);
                if let Some(o) = &output {
                    o.push(&block);
                    if let Some(e) = o.failure() {
                        *failure.borrow_mut() = Some(e);
                    }
                }
                // «слушать после обработки»: очередь поста тянется всегда (чтобы не копилась), слышна — по переключателю
                let mut use_post = false;
                if let Some(p) = &post {
                    if let Some(j) = lock(&p.queue).as_mut() {
                        post_block.resize(block.len(), 0.0);
                        j.pull(&mut post_block);
                        use_post = controls.monitor_post;
                    }
                }
                if let Some(m) = &monitor {
                    m.push(if use_post { &post_block } else { &block });
                }

                if reported.elapsed() > Duration::from_millis(200) {
                    reported = Instant::now();
                    let (pitch, gate) = chain.latency_ms();
                    let mut st = lock(&shared.stats);
                    st.pitch_ms = pitch;
                    st.gate_ms = gate;
                    st.gate_clicks = clicks_before + chain.gate_clicks();
                    st.capture_gaps = gaps.load(Ordering::Relaxed);
                    if let Some(o) = &output {
                        st.render_ms = f64::from(o.meter.render_us.load(Ordering::Relaxed)) / 1000.0;
                        st.underruns = o.meter.underruns.load(Ordering::Relaxed);
                        st.dropped_frames = o.meter.dropped.load(Ordering::Relaxed);
                        st.latency_cuts = o.meter.cuts.load(Ordering::Relaxed);
                        st.output_period_ms = f64::from(o.meter.period_us.load(Ordering::Relaxed)) / 1000.0;
                        st.output_buffer_ms = f64::from(o.meter.buffer_us.load(Ordering::Relaxed)) / 1000.0;
                    }
                }
            },
        );
        // не успели отдать «готово» — вернуть отправитель, чтобы вызывающий увидел ошибку
        *ready = ready_cell.into_inner();
        match (failure.into_inner(), result) {
            (Some(e), _) => Err(e),
            (None, r) => r,
        }
    }

    pub fn spawn(config: LiveConfig, shared: Arc<Shared>) -> Result<JoinHandle<()>, String> {
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        let sh = shared.clone();
        let thread = std::thread::Builder::new()
            .name("live-dsp".into())
            .spawn(move || {
                let mut ready = Some(ready_tx);
                let mut low = true;
                let mut attempts = 0;
                while !sh.stop.load(Ordering::SeqCst) {
                    let since = Instant::now();
                    let result = run_once(&config, &sh, low, &mut ready);
                    let Err(e) = result else { break };
                    if e == DEFAULT_MOVED && ready.is_none() {
                        continue;
                    }
                    eprintln!("live: {e}");
                    if let Some(tx) = ready.take() {
                        // первый запуск: сначала пробуем обычный период, потом сообщаем об ошибке
                        if low && e.contains("не присылает звук") {
                            low = false;
                            ready = Some(tx);
                            continue;
                        }
                        let _ = tx.send(Err(e));
                        break;
                    }
                    if since.elapsed() > Duration::from_secs(30) {
                        attempts = 0;
                    }
                    attempts += 1;
                    {
                        let mut st = lock(&sh.stats);
                        st.recovering = true;
                        st.error = e;
                    }
                    // не сдаёмся: окно может быть выгружено, и перезапустить голос будет некому. Сначала раз в секунду, потом реже
                    for _ in 0..if attempts > 20 { 50 } else { 10 } {
                        if sh.stop.load(Ordering::SeqCst) {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                }
                let mut st = lock(&sh.stats);
                if sh.stop.load(Ordering::SeqCst) {
                    st.running = false;
                    st.recovering = false;
                }
            })
            .map_err(|e| format!("Не удалось запустить поток звука: {e}"))?;
        match ready_rx.recv_timeout(Duration::from_secs(10)) {
            Ok(Ok(())) => Ok(thread),
            Ok(Err(e)) => {
                let _ = thread.join();
                Err(e)
            }
            Err(_) => {
                shared.stop.store(true, Ordering::SeqCst);
                Err("Windows слишком долго открывает устройства звука.".into())
            }
        }
    }
}

#[cfg(test)]
mod tray_tests {
    use super::*;

    #[test]
    fn tray_note_does_not_claim_a_working_voice() {
        let mut c = Controls::default();
        assert_eq!(note_for(false, false, false, false, false, &c), "");
        c.bypass = true;
        assert_eq!(note_for(false, false, false, false, false, &c), "эффекты выключены");
        assert_eq!(note_for(false, false, true, false, false, &c), "тест: в программы не идёт");
        assert_eq!(note_for(false, false, false, true, false, &c), "в динамики, не в кабель");
        c.muted = true;
        assert_eq!(note_for(false, false, true, false, false, &c), "микрофон выключен");
        assert_eq!(note_for(true, false, true, false, false, &c), "восстанавливаю устройство");
    }

    #[test]
    fn tray_note_names_the_backup_microphone() {
        assert!(uses_backup_mic(r#"{"missingMicId":"abc","micLabel":"x"}"#));
        assert!(!uses_backup_mic(r#"{"missingMicId":"","micLabel":"x"}"#));
        assert!(!uses_backup_mic(""));
        assert_eq!(note_for(false, false, false, false, true, &Controls::default()), "запасной микрофон");
    }

    #[test]
    fn tray_restart_does_not_reuse_fallback_devices() {
        let c = |strict, meta: &str| LiveConfig { strict, meta: meta.into(), ..LiveConfig::default() };
        assert!(used_fallback(&c(true, r#"{"missingMicId":"abc"}"#)));
        assert!(used_fallback(&c(false, r#"{"virtualMicId":"","requestedOutputId":"hp","missingMicId":""}"#)));
        assert!(!used_fallback(&c(false, r#"{"virtualMicId":"hp","requestedOutputId":"hp","missingMicId":""}"#)));
        assert!(!used_fallback(&c(false, r#"{"virtualMicId":"","requestedOutputId":"","missingMicId":""}"#)));
        assert!(!used_fallback(&c(true, r#"{"virtualMicId":"cab","requestedOutputId":"","missingMicId":""}"#)));
    }

    #[test]
    fn silent_microphone_is_not_a_working_voice() {
        let mut c = Controls::default();
        assert_eq!(note_for(false, true, false, false, false, &c), "тишина с микрофона");
        c.muted = true;
        assert_eq!(note_for(false, true, false, false, false, &c), "микрофон выключен");
        let silent = (0..SILENCE_SECONDS).fold(0, |n, _| silence_step(n, 0.0, false));
        assert_eq!(silent, SILENCE_SECONDS);
        assert_eq!(silence_step(silent, 0.001, false), 0);
        assert_eq!(silence_step(silent, 0.0, true), 0);
    }
}
