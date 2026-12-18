//! Voicemod Studio — тонкая оболочка на Rust (Tauri 2) вокруг веб-интерфейса.
//!
//! Весь звук обрабатывается в WebView2 (Web Audio / AudioWorklet), поэтому оболочка
//! ничего не тянет с собой: нет встроенного Chromium, .exe занимает несколько МБ.
//!
//! Безопасность:
//!  - строгий CSP (см. tauri.conf.json), IPC-команд и плагинов с доступом к ФС/сети нет;
//!  - любая навигация за пределы приложения блокируется (внешних ссылок в UI нет);
//!  - один экземпляр приложения, повторный запуск просто возвращает фокус окну;
//!  - IPC-команды: `vbcable_info` / `vbcable_install` (встроенный драйвер VB-CABLE, см. `vbcable.rs`), `app_mode`
//!    и `native_mic_*` (захват микрофона через Windows в обычном, не raw-режиме — чтобы работал Equalizer APO,
//!    см. `native_mic.rs`); ничего, что читает или пишет произвольные файлы или ходит в сеть.
//!
//! Портативный режим: если файл называется `*portable*.exe` или рядом лежит `portable.flag`, всё, что обычно
//! уходит в `%LOCALAPPDATA%` (настройки, кэш WebView2), хранится в папке `Voicemod-Studio-Data` рядом с `.exe`.

// В релизе не показывать консольное окно на Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod native_mic;
mod vbcable;

use std::path::PathBuf;
use std::sync::OnceLock;

use serde::Serialize;
use tauri::{plugin::Builder as PluginBuilder, Manager, Url, WebviewWindowBuilder};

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

/// Папка данных портативного режима (`None` — обычный режим).
fn portable_data_dir() -> Option<&'static PathBuf> {
    static DIR: OnceLock<Option<PathBuf>> = OnceLock::new();
    DIR.get_or_init(|| {
        let exe = std::env::current_exe().ok()?;
        let dir = exe.parent()?;
        let name = exe.file_stem()?.to_string_lossy().to_lowercase();
        let flagged = name.contains("portable") || dir.join("portable.flag").is_file();
        if !flagged {
            return None;
        }
        let data = dir.join("Voicemod-Studio-Data");
        std::fs::create_dir_all(&data).ok()?;
        // Папка рядом с .exe может быть только для чтения (Program Files, DVD) — тогда работаем как обычно.
        let probe = data.join(".write-test");
        std::fs::write(&probe, b"ok").ok()?;
        let _ = std::fs::remove_file(&probe);
        Some(data)
    })
    .as_ref()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppMode {
    portable: bool,
    data_dir: Option<String>,
}

#[tauri::command]
fn app_mode() -> AppMode {
    let dir = portable_data_dir();
    AppMode { portable: dir.is_some(), data_dir: dir.map(|d| d.to_string_lossy().into_owned()) }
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
        .invoke_handler(tauri::generate_handler![
            app_mode,
            vbcable::vbcable_info,
            vbcable::vbcable_install,
            native_mic::native_mic_available,
            native_mic::native_mic_devices,
            native_mic::native_mic_start,
            native_mic::native_mic_stop
        ])
        // Окно создаётся здесь (а не из конфига), чтобы в портативном режиме подставить папку данных WebView2.
        .setup(|app| {
            let cfg = app.config().app.windows.first().cloned().ok_or("в tauri.conf.json не описано окно")?;
            let mut builder = WebviewWindowBuilder::from_config(app.handle(), &cfg)?;
            if let Some(dir) = portable_data_dir() {
                builder = builder.data_directory(dir.clone());
            }
            builder.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("не удалось запустить Voicemod Studio");
}
