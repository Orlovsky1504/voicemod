//! Voicemod Studio — тонкая оболочка на Rust (Tauri 2) вокруг веб-интерфейса.
//!
//! Весь звук обрабатывается в WebView2 (Web Audio / AudioWorklet), поэтому оболочка
//! ничего не тянет с собой: нет встроенного Chromium, .exe занимает несколько МБ.
//!
//! Безопасность:
//!  - строгий CSP (см. tauri.conf.json), IPC-команд и плагинов с доступом к ФС/сети нет;
//!  - любая навигация за пределы приложения блокируется (внешних ссылок в UI нет);
//!  - один экземпляр приложения, повторный запуск просто возвращает фокус окну.

// В релизе не показывать консольное окно на Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{plugin::Builder as PluginBuilder, Manager, Url};

/// Разрешены только внутренние адреса приложения (и dev-сервер Vite в debug-сборке).
fn is_own_url(url: &Url) -> bool {
    match url.scheme() {
        // macOS / Linux: tauri://localhost
        "tauri" => url.host_str() == Some("localhost"),
        // Windows / Android: http(s)://tauri.localhost
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost") => true,
            Some("localhost") | Some("127.0.0.1") => cfg!(debug_assertions),
            _ => false,
        },
        "about" => url.as_str() == "about:blank",
        _ => false,
    }
}

fn main() {
    let navigation_guard = PluginBuilder::<tauri::Wry>::new("navigation-guard")
        .on_navigation(|_webview, url| is_own_url(url))
        .build();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(navigation_guard)
        .run(tauri::generate_context!())
        .expect("не удалось запустить Voicemod Studio");
}
