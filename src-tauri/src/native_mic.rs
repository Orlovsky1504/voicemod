//! Захват микрофона через Windows (WASAPI, shared mode) — в обычном, НЕ «raw» режиме.
//!
//! Зачем это нужно. WebView2 (Chromium) открывает микрофон с `AUDCLNT_STREAMOPTIONS_RAW`: такой поток
//! обходит всю системную обработку — а значит, и Equalizer APO (SFX/MFX), и «Улучшения» драйвера.
//! В результате приложение получало голос без эквалайзера, и в VB-CABLE он уходил «сырым».
//! Флага, который отключает raw-режим, в современном Chromium больше нет, поэтому микрофон здесь
//! читает сама оболочка: поток открывается как у обычных программ (Firefox, Audacity и т. п.),
//! поэтому Equalizer APO и другие APO применяются. Звук (моно, f32 LE) уходит в веб-часть по IPC-каналу.
//!
//! Безопасность: команды только запускают/останавливают захват и отдают звук в окно приложения;
//! файлов и сети эта часть не касается.

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NativeMicInfo {
    /// Название устройства, которое реально открыто (как его видит Windows).
    pub device: String,
    pub sample_rate: u32,
    /// Сколько каналов было у устройства (звук отдаётся в моно).
    pub channels: u16,
    /// Номер захвата: остановить можно именно его, не задев более новый.
    pub session: u32,
    /// Период захвата в отсчётах; 0 — неизвестен (cpal, период по умолчанию ≈ 10 мс).
    pub period_frames: u32,
    /// Захват открыт через IAudioClient3 с минимальным периодом.
    pub low_latency: bool,
}

const ALIAS_PREFIXES: [&str; 6] = [
    "default - ",
    "communications - ",
    "по умолчанию - ",
    "связь - ",
    "default – ",
    "communications – ",
];

/// Название — системный алиас Chromium («Default - …», «Communications - …»).
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn is_alias(s: &str) -> bool {
    let t = s.trim().to_lowercase();
    ALIAS_PREFIXES.iter().any(|p| t.starts_with(p))
}

/// Убирает то, чем Chromium дополняет название устройства: «Default - », «Communications - »
/// и хвост « (0d8c:0014)» у USB-устройств.
fn normalize(s: &str) -> String {
    let mut t = s.trim().to_lowercase();
    for p in ALIAS_PREFIXES {
        if let Some(rest) = t.strip_prefix(p) {
            t = rest.trim().to_string();
            break;
        }
    }
    // « (xxxx:xxxx)» в конце
    if t.ends_with(')') {
        if let Some(open) = t.rfind(" (") {
            let inner = &t[open + 2..t.len() - 1];
            let is_id = inner.len() == 9
                && inner.as_bytes()[4] == b':'
                && inner.chars().enumerate().all(|(i, c)| i == 4 || c.is_ascii_hexdigit());
            if is_id {
                t.truncate(open);
            }
        }
    }
    t
}

/// Метка порядкового номера среди одноимённых устройств: «Название|vm-nth=1» — второе устройство с таким названием.
/// Её добавляет страница (`nativeDeviceName` в `src/audio/virtualMic.ts`); порядок в браузере и в Windows общий.
const NTH_MARK: &str = "|vm-nth=";

/// Делит строку от страницы на название и номер среди одноимённых (без метки — 0).
pub(crate) fn split_nth(s: &str) -> (&str, usize) {
    match s.rsplit_once(NTH_MARK) {
        Some((name, n)) => n.parse().map_or((s, 0), |n| (name, n)),
        None => (s, 0),
    }
}

/// Какое из устройств Windows соответствует названию из браузера. `None` — не нашли или неоднозначно.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn match_device(names: &[String], wanted: &str) -> Option<usize> {
    let (wanted, nth) = split_nth(wanted);
    let w = normalize(wanted);
    if w.is_empty() {
        return None;
    }
    let norm: Vec<String> = names.iter().map(|n| normalize(n)).collect();
    let same: Vec<usize> = norm.iter().enumerate().filter(|(_, n)| **n == w).map(|(i, _)| i).collect();
    if let Some(&first) = same.first() {
        return Some(same.get(nth).copied().unwrap_or(first));
    }
    // название могло быть усечено или дополнено — подходит, только если устройство одно
    let hits: Vec<usize> = norm
        .iter()
        .enumerate()
        .filter(|(_, n)| !n.is_empty() && (n.contains(&w) || w.contains(n.as_str())))
        .map(|(i, _)| i)
        .collect();
    if hits.len() == 1 {
        Some(hits[0])
    } else {
        None
    }
}

/// Виртуальное устройство: уход на него или с него меняет, кто слышит голос.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn is_virtual_device(name: &str) -> bool {
    let n = name.to_lowercase();
    ["cable output", "cable input", "cable in ", "vb-audio", "vb-cable", "voicemeeter", "virtual"].iter().any(|m| n.contains(m))
}

/// Нельзя брать микрофоном: кабель, «Стерео микшер» или выход той же программы, в которую уходит голос.
///
/// Нужно там, где прямой тракт берёт «по умолчанию» без страницы: выдернули USB-микрофон — и Windows нередко
/// назначает «по умолчанию» `CABLE Output`, то есть наш же выход. Правила — часть правил страницы
/// (`isUnsuitableMicLabel` и `wouldLoop` в `src/audio/virtualMic.ts`), не строже их: страница уже проверила
/// устройство при запуске, и отвергать одобренное ею здесь нельзя.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn unsuitable_default_mic(mic: &str, output: &str) -> bool {
    let (m, o) = (mic.to_lowercase(), output.to_lowercase());
    // микрофоны, обработанные другой программой, разрешены — кроме случая, когда голос уходит в неё же
    const PROGRAMS: [&[&str]; 4] = [&["voicemeeter"], &["wave link", "wavelink", "elgato"], &["sonar", "steelseries"], &["goxlr"]];
    for family in PROGRAMS {
        let has = |s: &str| family.iter().any(|w| s.contains(w));
        if has(&m) {
            return has(&o);
        }
    }
    let cable = ["cable output", "vb-audio virtual cable", "vb-cable", "hi-fi cable", "virtual audio cable"];
    let speakers = ["stereo mix", "стерео микшер", "what u hear", "what you hear", "wave out", "loopback"];
    let cable_letter = ['a', 'b', 'c', 'd'].iter().any(|c| m.contains(&format!("cable-{c} output")));
    cable_letter || cable.iter().chain(&speakers).any(|w| m.contains(w))
}

/// Моно из чередующихся каналов: среднее значение.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn downmix<T: Copy>(data: &[T], channels: usize, conv: impl Fn(T) -> f32) -> Vec<f32> {
    let ch = channels.max(1);
    if ch == 1 {
        return data.iter().map(|&x| conv(x)).collect();
    }
    data.chunks_exact(ch)
        .map(|frame| frame.iter().map(|&x| conv(x)).sum::<f32>() / ch as f32)
        .collect()
}

#[cfg(windows)]
pub(crate) use imp::raise_thread_priority;

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::wasapi_ll;
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{SampleFormat, Stream, StreamConfig};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{mpsc, Mutex};
    use std::thread::JoinHandle;
    use std::time::Duration;

    struct Running {
        session: u32,
        stop: mpsc::Sender<()>,
        thread: Option<JoinHandle<()>>,
    }

    static CURRENT: Mutex<Option<Running>> = Mutex::new(None);
    static SESSIONS: AtomicU32 = AtomicU32::new(0);

    extern "system" {
        fn GetCurrentThread() -> isize;
        fn SetThreadPriority(thread: isize, priority: i32) -> i32;
    }

    #[link(name = "avrt")]
    extern "system" {
        fn AvSetMmThreadCharacteristicsW(task_name: *const u16, task_index: *mut u32) -> isize;
    }

    /// Поднимает приоритет текущего потока: THREAD_PRIORITY_HIGHEST + регистрация в MMCSS как «Pro Audio» (так делают звуковые
    /// программы; планировщик гарантирует таким потокам процессорное время даже при полной загрузке в игре). Сбой не критичен —
    /// работаем с обычным приоритетом. Регистрация снимается сама, когда поток завершается.
    pub(crate) fn raise_thread_priority() {
        const THREAD_PRIORITY_HIGHEST: i32 = 2;
        let task: Vec<u16> = "Pro Audio\0".encode_utf16().collect();
        let mut index: u32 = 0;
        // SAFETY: обычный WinAPI; строка завершена нулём и живёт до конца вызова, `index` — валидный указатель на u32;
        // псевдодескриптор текущего потока не требует закрытия, дескриптор MMCSS освобождается при завершении потока.
        unsafe {
            let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
            let _ = AvSetMmThreadCharacteristicsW(task.as_ptr(), &mut index);
        }
    }

    /// Поднимает приоритет потока, в котором WASAPI вызывает обработчик звука (поток создаёт cpal и сам приоритет не повышает):
    /// без этого в игре обработчик просыпался с опозданием, блоки приходили пачками и приёмник увеличивал запас (задержку).
    /// Делается один раз — при первом вызове обработчика, уже из нужного потока.
    #[derive(Default)]
    struct CaptureBoost(bool);

    impl CaptureBoost {
        fn once(&mut self) {
            if !self.0 {
                self.0 = true;
                raise_thread_priority();
            }
        }
    }

    pub fn list() -> Vec<String> {
        let host = cpal::default_host();
        host.input_devices()
            .map(|it| it.filter_map(|d| d.name().ok()).collect())
            .unwrap_or_default()
    }

    fn pick_device(label: &str) -> Result<cpal::Device, String> {
        let host = cpal::default_host();
        let default = || host.default_input_device().ok_or_else(|| "В Windows нет микрофона по умолчанию.".to_string());
        if label.trim().is_empty() {
            return default();
        }
        let devices: Vec<cpal::Device> = host
            .input_devices()
            .map_err(|e| format!("Не удалось получить список микрофонов Windows: {e}"))?
            .collect();
        let names: Vec<String> = devices.iter().map(|d| d.name().unwrap_or_default()).collect();
        match match_device(&names, label) {
            Some(i) => devices.into_iter().nth(i).ok_or_else(|| "Микрофон пропал из списка.".to_string()),
            // «Default - …» без точного совпадения — это микрофон по умолчанию
            None if is_alias(label) => default(),
            None => Err(format!("Микрофон «{}» не найден среди устройств записи Windows.", split_nth(label).0)),
        }
    }

    /// Поток пересылки звука в окно: собирает не меньше ~5 мс и шлёт одним куском. Пустой блок означает «захват умер».
    /// Очередь ограничена: если окно надолго «зависло», лишние блоки отбрасываются, а не копятся в памяти.
    fn spawn_forwarder(out: Channel<InvokeResponseBody>) -> Result<mpsc::SyncSender<Vec<f32>>, String> {
        let (tx, rx) = mpsc::sync_channel::<Vec<f32>>(1024);
        std::thread::Builder::new()
            .name("native-mic-forward".into())
            .spawn(move || {
                // В игре обычный поток просыпается с опозданием, блоки приходят пачками и приёмник увеличивает запас.
                raise_thread_priority();
                // 240 отсчётов = 5 мс при 48 кГц. Мелкие сообщения Tauri исполняет как отдельные скрипты — память окна растёт.
                const MIN_SEND: usize = 240;
                let mut acc: Vec<f32> = Vec::with_capacity(1024);
                while let Ok(block) = rx.recv() {
                    let lost = block.is_empty();
                    acc.extend_from_slice(&block);
                    if acc.len() >= MIN_SEND {
                        let mut bytes = Vec::with_capacity(acc.len() * 4);
                        for s in acc.drain(..) {
                            bytes.extend_from_slice(&s.to_le_bytes());
                        }
                        if out.send(InvokeResponseBody::Raw(bytes)).is_err() {
                            break; // окно закрыто
                        }
                    }
                    if lost {
                        let _ = out.send(InvokeResponseBody::Raw(Vec::new()));
                    }
                }
            })
            .map_err(|e| format!("Не удалось запустить поток захвата: {e}"))?;
        Ok(tx)
    }

    /// Запасной путь: cpal (`IAudioClient::Initialize`, период по умолчанию ≈ 10 мс).
    fn build(label: &str, session: u32, tx: mpsc::SyncSender<Vec<f32>>) -> Result<(Stream, NativeMicInfo), String> {
        let device = pick_device(label)?;
        let name = device.name().unwrap_or_else(|_| "микрофон".into());

        // Формат смешивания (то, что отдаёт аудиодвижок Windows после APO).
        let supported = device
            .default_input_config()
            .map_err(|e| format!("Не удалось узнать формат микрофона «{name}»: {e}"))?;
        let format = supported.sample_format();
        let config: StreamConfig = supported.config();
        let channels = config.channels as usize;
        let rate = config.sample_rate.0;

        let lost = tx.clone();
        let err_fn = move |e: cpal::StreamError| {
            eprintln!("native-mic: ошибка потока: {e}");
            let _ = lost.try_send(Vec::new()); // окно должно узнать, что микрофон замолчал
        };
        let mut boost = CaptureBoost::default();
        let built = match format {
            SampleFormat::F32 => device.build_input_stream(
                &config,
                move |d: &[f32], _: &cpal::InputCallbackInfo| {
                    boost.once();
                    let _ = tx.try_send(downmix(d, channels, |x| x));
                },
                err_fn,
                None,
            ),
            SampleFormat::I16 => device.build_input_stream(
                &config,
                move |d: &[i16], _: &cpal::InputCallbackInfo| {
                    boost.once();
                    let _ = tx.try_send(downmix(d, channels, |x| x as f32 / 32768.0));
                },
                err_fn,
                None,
            ),
            SampleFormat::I32 => device.build_input_stream(
                &config,
                move |d: &[i32], _: &cpal::InputCallbackInfo| {
                    boost.once();
                    let _ = tx.try_send(downmix(d, channels, |x| x as f32 / 2_147_483_648.0));
                },
                err_fn,
                None,
            ),
            SampleFormat::U16 => device.build_input_stream(
                &config,
                move |d: &[u16], _: &cpal::InputCallbackInfo| {
                    boost.once();
                    let _ = tx.try_send(downmix(d, channels, |x| (x as f32 - 32768.0) / 32768.0));
                },
                err_fn,
                None,
            ),
            other => return Err(format!("Формат звука {other:?} не поддерживается.")),
        }
        .map_err(|e| format!("Не удалось открыть микрофон «{name}»: {e}"))?;

        built.play().map_err(|e| format!("Не удалось запустить захват с «{name}»: {e}"))?;
        let info = NativeMicInfo {
            device: name,
            sample_rate: rate,
            channels: config.channels,
            session,
            period_frames: 0,
            low_latency: false,
        };
        Ok((built, info))
    }

    /// Останавливает захват; с номером — только если работает именно он.
    pub fn stop(session: Option<u32>) {
        let running = CURRENT.lock().ok().and_then(|mut g| {
            if session.is_some() && g.as_ref().map(|r| r.session) != session {
                return None;
            }
            g.take()
        });
        if let Some(mut r) = running {
            let _ = r.stop.send(());
            if let Some(t) = r.thread.take() {
                let _ = t.join();
            }
        }
    }

    type Ready = mpsc::Sender<Result<NativeMicInfo, String>>;

    /// Тело потока захвата: сначала путь с минимальным периодом, при любой неудаче открытия — cpal.
    fn capture_thread(
        label: String,
        low_latency: bool,
        session: u32,
        out: Channel<InvokeResponseBody>,
        ready: Ready,
        stop: mpsc::Receiver<()>,
    ) {
        let tx = match spawn_forwarder(out) {
            Ok(tx) => tx,
            Err(e) => {
                let _ = ready.send(Err(e));
                return;
            }
        };
        if low_latency {
            match wasapi_ll::Capture::open(&label) {
                Ok(capture) => {
                    raise_thread_priority();
                    let _ = ready.send(Ok(NativeMicInfo {
                        device: capture.device.clone(),
                        sample_rate: capture.sample_rate,
                        channels: 1,
                        session,
                        period_frames: capture.period_frames,
                        low_latency: true,
                    }));
                    let ended = capture.run(
                        || matches!(stop.try_recv(), Err(mpsc::TryRecvError::Empty)),
                        |block| {
                            if !block.is_empty() {
                                let _ = tx.try_send(block);
                            }
                        },
                    );
                    if let Err(e) = ended {
                        eprintln!("native-mic: захват прерван: {e}");
                        let _ = tx.send(Vec::new());
                    }
                    return;
                }
                Err(e) => eprintln!("native-mic: малый период недоступен ({e}), открываем обычным способом"),
            }
        }
        match build(&label, session, tx) {
            Ok((stream, info)) => {
                let _ = ready.send(Ok(info));
                let _ = stop.recv();
                drop(stream);
            }
            Err(e) => {
                let _ = ready.send(Err(e));
            }
        }
    }

    pub fn start(label: &str, low_latency: bool, out: Channel<InvokeResponseBody>) -> Result<NativeMicInfo, String> {
        stop(None);
        let session = SESSIONS.fetch_add(1, Ordering::SeqCst) + 1;
        let label = label.to_string();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<NativeMicInfo, String>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        // Поток владеет объектами захвата (они не Send) и закрывает их по сигналу.
        let thread = std::thread::Builder::new()
            .name("native-mic".into())
            .spawn(move || capture_thread(label, low_latency, session, out, ready_tx, stop_rx))
            .map_err(|e| format!("Не удалось запустить поток захвата: {e}"))?;

        match ready_rx.recv_timeout(Duration::from_secs(8)) {
            Ok(Ok(info)) => {
                if let Ok(mut g) = CURRENT.lock() {
                    *g = Some(Running { session, stop: stop_tx, thread: Some(thread) });
                }
                Ok(info)
            }
            Ok(Err(e)) => {
                let _ = thread.join();
                Err(e)
            }
            Err(_) => {
                let _ = stop_tx.send(());
                Err("Windows слишком долго открывает микрофон.".into())
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn list() -> Vec<String> {
        Vec::new()
    }
    pub fn stop(_session: Option<u32>) {}
    pub fn start(_label: &str, _low_latency: bool, _out: Channel<InvokeResponseBody>) -> Result<NativeMicInfo, String> {
        Err("Захват через Windows доступен только в Windows-версии приложения.".into())
    }
}

/// Поддерживается ли захват через Windows в этой сборке.
#[tauri::command]
pub fn native_mic_available() -> bool {
    cfg!(windows)
}

/// Названия микрофонов, как их видит Windows.
#[tauri::command]
pub fn native_mic_devices() -> Vec<String> {
    imp::list()
}

/// Запускает захват. `label` — название микрофона из браузера (пусто — микрофон по умолчанию).
/// Звук приходит в `on_data` блоками: моно, `f32` little-endian; пустой блок — захват умер.
/// `low_latency = false` — сразу обычный способ (если с малым периодом звук не пошёл).
#[tauri::command]
pub async fn native_mic_start(
    label: String,
    low_latency: bool,
    on_data: Channel<InvokeResponseBody>,
) -> Result<NativeMicInfo, String> {
    tauri::async_runtime::spawn_blocking(move || imp::start(&label, low_latency, on_data))
        .await
        .map_err(|e| format!("Внутренняя ошибка: {e}"))?
}

#[tauri::command]
pub async fn native_mic_stop(session: Option<u32>) {
    let _ = tauri::async_runtime::spawn_blocking(move || imp::stop(session)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn normalizes_chromium_labels() {
        assert_eq!(normalize("Default - Microphone (Realtek Audio)"), "microphone (realtek audio)");
        assert_eq!(normalize("Communications - Микрофон (USB)"), "микрофон (usb)");
        assert_eq!(normalize("Microphone (USB Audio Device) (0d8c:0014)"), "microphone (usb audio device)");
        // скобки без id остаются
        assert_eq!(normalize("Microphone (Realtek Audio)"), "microphone (realtek audio)");
    }

    #[test]
    fn detects_alias_labels() {
        assert!(is_alias("Default - Microphone (X)"));
        assert!(is_alias("  Communications - Microphone (X)"));
        assert!(!is_alias("Microphone (X)"));
    }

    #[test]
    fn default_mic_never_becomes_our_own_output() {
        let cable = "CABLE Input (VB-Audio Virtual Cable)";
        for bad in [
            "CABLE Output (VB-Audio Virtual Cable)",
            "CABLE-A Output (VB-Audio Cable A)",
            "Stereo Mix (Realtek(R) Audio)",
            "Стерео микшер (Realtek High Definition Audio)",
            "Line 1 (Virtual Audio Cable)",
        ] {
            assert!(unsuitable_default_mic(bad, cable), "{bad}");
        }
        let vm_out = "VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)";
        assert!(unsuitable_default_mic(vm_out, "VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)"));
        for good in [
            vm_out,
            "Микрофон (USB Audio Device)",
            "Microphone (NVIDIA Broadcast)",
            "Krisp Microphone",
            "Headset Microphone (Oculus Virtual Audio Device)",
        ] {
            assert!(!unsuitable_default_mic(good, cable), "{good}");
        }
    }

    #[test]
    fn virtual_devices_are_told_apart_from_speakers() {
        assert!(is_virtual_device("CABLE Input (VB-Audio Virtual Cable)"));
        assert!(!is_virtual_device("Динамики (Realtek(R) Audio)"));
    }

    #[test]
    fn matches_exact_name_ignoring_case_and_prefix() {
        let n = names(&["Headset (Bluetooth)", "Microphone (Realtek Audio)"]);
        assert_eq!(match_device(&n, "Default - microphone (realtek audio)"), Some(1));
        assert_eq!(match_device(&n, "Microphone (Realtek Audio)"), Some(1));
    }

    #[test]
    fn picks_the_requested_one_of_same_named_devices() {
        let n = names(&["USB Mic", "Other", "USB Mic"]);
        assert_eq!(match_device(&n, "USB Mic"), Some(0));
        assert_eq!(match_device(&n, "USB Mic|vm-nth=1"), Some(2));
        assert_eq!(match_device(&n, "USB Mic (046d:0825)|vm-nth=1"), Some(2));
        assert_eq!(match_device(&n, "USB Mic|vm-nth=7"), Some(0)); // второго уже нет
    }

    #[test]
    fn matches_partial_name_only_when_unambiguous() {
        let n = names(&["Microphone (Realtek High Definition Audio)", "Line In (Realtek High Definition Audio)"]);
        assert_eq!(match_device(&n, "Microphone (Realtek High Definit"), Some(0));
        assert_eq!(match_device(&n, "(Realtek High Definition Audio)"), None); // подходят оба
        let dup = names(&["Mic (A)", "Mic (A) 2"]);
        assert_eq!(match_device(&dup, "Mic (A) 2x"), None); // подходят оба
        assert_eq!(match_device(&dup, "Mic (A) 3"), Some(0)); // подходит только первое
    }

    #[test]
    fn no_match_for_empty_or_unknown() {
        let n = names(&["Mic"]);
        assert_eq!(match_device(&n, ""), None);
        assert_eq!(match_device(&n, "Something else"), None);
    }

    /// Живой захват на настоящем устройстве записи (в CI — виртуальный кабель). Запускается явно: `--ignored`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn low_latency_capture_delivers_audio() {
        use std::time::{Duration, Instant};
        let label = std::env::var("VM_TEST_MIC").unwrap_or_default();
        let capture = crate::wasapi_ll::Capture::open(&label).expect("IAudioClient3 capture");
        let (rate, period) = (capture.sample_rate, capture.period_frames);
        println!("device={} rate={rate} period_frames={period}", capture.device);
        let started = Instant::now();
        let (mut total, mut blocks) = (0usize, 0usize);
        capture
            .run(
                || started.elapsed() < Duration::from_secs(3),
                |b| {
                    total += b.len();
                    blocks += 1;
                },
            )
            .expect("capture loop");
        println!("samples={total} blocks={blocks} in {:?}", started.elapsed());
        assert!(total as f64 > f64::from(rate) * 2.5, "too few samples: {total}");
    }

    #[test]
    fn downmix_averages_channels() {
        assert_eq!(downmix(&[1.0f32, 3.0, 2.0, 4.0], 2, |x| x), vec![2.0, 3.0]);
        assert_eq!(downmix(&[0.5f32, -0.5], 1, |x| x), vec![0.5, -0.5]);
        assert_eq!(downmix(&[16384i16, 0], 2, |x| x as f32 / 32768.0), vec![0.25]);
    }
}
