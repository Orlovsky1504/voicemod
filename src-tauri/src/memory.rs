//! Экономия памяти WebView2, пока окно спрятано в трей.
//!
//! Когда голос идёт прямым трактом или выключен, окно выгружается целиком (`shell.rs`). Но иногда страница нужна и в
//! трее (голос идёт через веб-движок, автозапуск ждёт устройство), а интерфейс в этот момент никто не видит. WebView2
//! умеет по просьбе «приглушать» себя: `MemoryUsageTargetLevel = Low` заставляет браузерные процессы сбросить кэши и
//! вытеснить неиспользуемые страницы памяти (звук при этом продолжает идти — так же Edge экономит память фоновых
//! вкладок). При показе окна возвращается обычный режим.
//!
//! Это лишь пожелание рантайму: на старых версиях WebView2 (до 114) интерфейса нет — тогда вызов тихо ничего не делает.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager};

/// Какой режим сейчас запрошен у WebView2. Нужен, чтобы не дёргать рантайм на каждое событие изменения размера окна.
#[cfg_attr(not(windows), allow(dead_code))]
static LOW: AtomicBool = AtomicBool::new(false);

/// Окно уничтожено: у нового WebView2 режим памяти обычный.
pub fn reset() {
    LOW.store(false, Ordering::SeqCst);
}

/// Попросить WebView2 снизить (`low = true`) или вернуть обычное потребление памяти. Ошибки игнорируются.
/// Повторный вызов с тем же значением ничего не делает.
pub fn set_low(app: &AppHandle, low: bool) {
    #[cfg(windows)]
    {
        if let Some(w) = app.get_webview_window("main") {
            if LOW.swap(low, Ordering::SeqCst) != low {
                let _ = w.with_webview(move |webview| imp::apply(&webview, low));
                if low {
                    imp::trim_host_later();
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (app, low);
        let _ = LOW.load(Ordering::SeqCst);
    }
}

#[cfg(windows)]
mod imp {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use std::sync::atomic::Ordering;
    use std::time::Duration;
    use windows_core::Interface;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> isize;
        fn SetProcessWorkingSetSize(process: isize, min: usize, max: usize) -> i32;
    }

    /// Через несколько секунд после перехода в режим экономии сбрасывает рабочий набор самого процесса оболочки
    /// (Rust + Tauri + трей): страницы, которые больше не нужны, уходят из «Памяти» в диспетчере задач и возвращаются
    /// по мере надобности. Процессы WebView2 подрезает сам рантайм (`MemoryUsageTargetLevel = Low`).
    /// Пока ждём, окно могли показать снова — тогда подрезать ничего не нужно.
    pub fn trim_host_later() {
        let _ = std::thread::Builder::new().name("memory-trim".into()).spawn(|| {
            std::thread::sleep(Duration::from_secs(4));
            if super::LOW.load(Ordering::SeqCst) {
                // SAFETY: псевдодескриптор текущего процесса; (usize::MAX, usize::MAX) — документированный способ
                // «сбросить рабочий набор» без смены его пределов. Результат не важен: это лишь просьба системе.
                unsafe {
                    let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
                }
            }
        });
    }

    pub fn apply(webview: &tauri::webview::PlatformWebview, low: bool) {
        // SAFETY: вызываем методы COM-интерфейсов WebView2 из потока интерфейса (with_webview выполняется в нём).
        unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else { return };
            let Ok(core19) = core.cast::<ICoreWebView2_19>() else { return };
            let level = if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            };
            let _ = core19.SetMemoryUsageTargetLevel(level);
        }
    }
}
