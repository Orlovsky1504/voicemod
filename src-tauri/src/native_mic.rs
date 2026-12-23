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
fn is_alias(s: &str) -> bool {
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

/// Какое из устройств Windows соответствует названию из браузера. `None` — не нашли или неоднозначно.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn match_device(names: &[String], wanted: &str) -> Option<usize> {
    let w = normalize(wanted);
    if w.is_empty() {
        return None;
    }
    let norm: Vec<String> = names.iter().map(|n| normalize(n)).collect();
    if let Some(i) = norm.iter().position(|n| *n == w) {
        return Some(i);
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

/// Моно из чередующихся каналов: среднее значение.
#[cfg_attr(not(windows), allow(dead_code))]
fn downmix<T: Copy>(data: &[T], channels: usize, conv: impl Fn(T) -> f32) -> Vec<f32> {
    let ch = channels.max(1);
    if ch == 1 {
        return data.iter().map(|&x| conv(x)).collect();
    }
    data.chunks_exact(ch)
        .map(|frame| frame.iter().map(|&x| conv(x)).sum::<f32>() / ch as f32)
        .collect()
}

#[cfg(windows)]
mod imp {
    use super::*;
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{SampleFormat, Stream, StreamConfig};
    use std::sync::{mpsc, Mutex};
    use std::thread::JoinHandle;
    use std::time::Duration;

    struct Running {
        stop: mpsc::Sender<()>,
        thread: Option<JoinHandle<()>>,
    }

    static CURRENT: Mutex<Option<Running>> = Mutex::new(None);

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
    fn raise_thread_priority() {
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
            None => Err(format!("Микрофон «{label}» не найден среди устройств записи Windows.")),
        }
    }

    fn build(label: &str, out: Channel<InvokeResponseBody>) -> Result<(Stream, NativeMicInfo), String> {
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

        // Из обработчика звука WASAPI ничего тяжёлого не делаем: кладём блок в очередь,
        // а отдельный поток собирает блоки не меньше ~5 мс и отправляет их в окно.
        // Очередь ограничена (≈ 2,5 с звука): если окно надолго «зависло», лишние блоки отбрасываются, а не копятся в памяти.
        let (tx, rx) = mpsc::sync_channel::<Vec<f32>>(256);
        let chunk = ((rate / 200) as usize).max(64);
        std::thread::Builder::new()
            .name("native-mic-forward".into())
            .spawn(move || {
                // Поток пересылки делает мало работы, но ждать своей очереди он не должен: в игре процессор занят, обычный поток
                // просыпается с опозданием, блоки приходят в окно пачками, приёмник «рвётся» и сам увеличивает запас (то есть задержку).
                raise_thread_priority();
                let mut acc: Vec<f32> = Vec::with_capacity(chunk * 4);
                while let Ok(block) = rx.recv() {
                    acc.extend_from_slice(&block);
                    // накопившееся (если окно подтормозило) уходит одним куском
                    if acc.len() >= chunk {
                        let mut bytes = Vec::with_capacity(acc.len() * 4);
                        for s in acc.drain(..) {
                            bytes.extend_from_slice(&s.to_le_bytes());
                        }
                        if out.send(InvokeResponseBody::Raw(bytes)).is_err() {
                            break; // окно закрыто
                        }
                    }
                }
            })
            .map_err(|e| format!("Не удалось запустить поток захвата: {e}"))?;

        let err_fn = |e: cpal::StreamError| eprintln!("native-mic: ошибка потока: {e}");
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
        Ok((built, NativeMicInfo { device: name, sample_rate: rate, channels: config.channels }))
    }

    pub fn stop() {
        let running = CURRENT.lock().ok().and_then(|mut g| g.take());
        if let Some(mut r) = running {
            let _ = r.stop.send(());
            if let Some(t) = r.thread.take() {
                let _ = t.join();
            }
        }
    }

    pub fn start(label: &str, out: Channel<InvokeResponseBody>) -> Result<NativeMicInfo, String> {
        stop();
        let label = label.to_string();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<NativeMicInfo, String>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        // Поток владеет `Stream` (он не Send) и закрывает его по сигналу.
        let thread = std::thread::Builder::new()
            .name("native-mic".into())
            .spawn(move || match build(&label, out) {
                Ok((stream, info)) => {
                    let _ = ready_tx.send(Ok(info));
                    let _ = stop_rx.recv();
                    drop(stream);
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            })
            .map_err(|e| format!("Не удалось запустить поток захвата: {e}"))?;

        match ready_rx.recv_timeout(Duration::from_secs(8)) {
            Ok(Ok(info)) => {
                if let Ok(mut g) = CURRENT.lock() {
                    *g = Some(Running { stop: stop_tx, thread: Some(thread) });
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
    pub fn stop() {}
    pub fn start(_label: &str, _out: Channel<InvokeResponseBody>) -> Result<NativeMicInfo, String> {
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
/// Звук приходит в `on_data` блоками по ~10 мс: моно, `f32` little-endian.
#[tauri::command]
pub async fn native_mic_start(label: String, on_data: Channel<InvokeResponseBody>) -> Result<NativeMicInfo, String> {
    tauri::async_runtime::spawn_blocking(move || imp::start(&label, on_data))
        .await
        .map_err(|e| format!("Внутренняя ошибка: {e}"))?
}

#[tauri::command]
pub async fn native_mic_stop() {
    let _ = tauri::async_runtime::spawn_blocking(imp::stop).await;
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
    fn matches_exact_name_ignoring_case_and_prefix() {
        let n = names(&["Headset (Bluetooth)", "Microphone (Realtek Audio)"]);
        assert_eq!(match_device(&n, "Default - microphone (realtek audio)"), Some(1));
        assert_eq!(match_device(&n, "Microphone (Realtek Audio)"), Some(1));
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

    #[test]
    fn downmix_averages_channels() {
        assert_eq!(downmix(&[1.0f32, 3.0, 2.0, 4.0], 2, |x| x), vec![2.0, 3.0]);
        assert_eq!(downmix(&[0.5f32, -0.5], 1, |x| x), vec![0.5, -0.5]);
        assert_eq!(downmix(&[16384i16, 0], 2, |x| x as f32 / 32768.0), vec![0.25]);
    }
}
