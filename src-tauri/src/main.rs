//! Voicemod Studio — тонкая оболочка на Rust (Tauri 2) вокруг веб-интерфейса.
//!
//! Голос в Windows обрабатывается здесь же, в Rust (`live.rs` + `dsp.rs`); интерфейс — в системном WebView2
//! (встроенного Chromium нет, .exe занимает несколько МБ) и выгружается, пока окно в трее.
//!
//! Безопасность:
//!  - строгий CSP (см. tauri.conf.json), плагинов с доступом к ФС/сети нет;
//!  - любая навигация за пределы приложения блокируется (внешних ссылок в UI нет);
//!  - один экземпляр приложения, повторный запуск просто возвращает фокус окну (и показывает его из трея);
//!  - значок в трее, крестик прячет окно в трей (голос продолжает идти), автозапуск с Windows — см. `shell.rs`, `autostart.rs`;
//!  - IPC-команды: `shell_*` (трей, автозапуск), `vbcable_info` / `vbcable_install` (встроенный драйвер VB-CABLE, см. `vbcable.rs`), `app_mode`
//!    и `native_mic_*` (захват микрофона через Windows в обычном, не raw-режиме — чтобы работал Equalizer APO,
//!    см. `native_mic.rs`), `engine_*` (прямой звуковой тракт без WebView2, см. `live.rs`), `rvc_*` (AI-голоса: локальный сервер
//!    MMVCServerSIO, только `127.0.0.1`, файлы — только из системного диалога, см. `rvc.rs`); страница не передаёт путей и адресов.
//!
//! Портативный режим: если файл называется `*portable*.exe` или рядом лежит `portable.flag`, всё, что обычно
//! уходит в `%LOCALAPPDATA%` (настройки, кэш WebView2), хранится в папке `Voicemod-Studio-Data` рядом с `.exe`.

// В релизе не показывать консольное окно на Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod autostart;
mod dsp;
mod live;
mod memory;
mod native_mic;
mod rvc;
mod rvc_http;
mod shell;
mod vbcable;
#[cfg(windows)]
mod wasapi_ll;

use std::path::PathBuf;
use std::sync::atomic::Ordering;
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

/// Запущена ли портативная версия: по имени файла или по `portable.flag` рядом.
fn is_portable() -> bool {
    std::env::current_exe().is_ok_and(|exe| is_portable_exe(&exe))
}

/// Является ли этот `.exe` портативной версией.
pub(crate) fn is_portable_exe(exe: &std::path::Path) -> bool {
    let named = exe.file_stem().is_some_and(|n| n.to_string_lossy().to_lowercase().contains("portable"));
    named || exe.parent().is_some_and(|d| d.join("portable.flag").is_file())
}

/// Папка данных портативного режима (`None` — обычный режим или папка только для чтения).
fn portable_data_dir() -> Option<&'static PathBuf> {
    static DIR: OnceLock<Option<PathBuf>> = OnceLock::new();
    DIR.get_or_init(|| {
        let exe = std::env::current_exe().ok()?;
        let dir = exe.parent()?;
        if !is_portable() {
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

/// Окно создаётся здесь (а не из конфига), чтобы в портативном режиме подставить папку данных WebView2.
fn build_window(app: &tauri::AppHandle, visible: bool) -> Result<(), Box<dyn std::error::Error>> {
    let cfg = app.config().app.windows.first().cloned().ok_or("в tauri.conf.json не описано окно")?;
    let mut builder = WebviewWindowBuilder::from_config(app, &cfg)?.visible(visible);
    if let Some(dir) = portable_data_dir() {
        builder = builder.data_directory(dir.clone());
    }
    builder.build()?;
    Ok(())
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
    // портативная версия в папке только для чтения хранит данные в профиле, но остаётся портативной:
    // сама себя в автозагрузку она не добавляет
    AppMode { portable: is_portable(), data_dir: dir.map(|d| d.to_string_lossy().into_owned()) }
}

fn main() {
    let navigation_guard = PluginBuilder::<tauri::Wry>::new("navigation-guard")
        .on_navigation(|_webview, url| is_own_url(url))
        .build();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // Автозапуск Windows при уже работающей программе не должен выдёргивать окно на экран
            if !autostart::is_minimized_launch(args.iter()) {
                shell::show_main(app);
            }
        }))
        .plugin(navigation_guard)
        .manage(rvc::RvcState::default())
        .manage(shell::ShellState::new(autostart::is_minimized_launch(std::env::args().skip(1))))
        .on_window_event(|window, event| shell::on_window_event(window, event))
        .invoke_handler(tauri::generate_handler![
            app_mode,
            shell::shell_info,
            shell::shell_take_start_request,
            shell::shell_set_autostart,
            shell::shell_set_close_to_tray,
            shell::shell_hide_to_tray,
            shell::shell_set_running,
            shell::shell_show,
            shell::shell_quit,
            vbcable::vbcable_info,
            vbcable::vbcable_install,
            native_mic::native_mic_available,
            native_mic::native_mic_devices,
            native_mic::native_mic_start,
            native_mic::native_mic_stop,
            shell::shell_set_unloadable,
            live::engine_start,
            live::engine_stop,
            live::engine_forget,
            live::engine_update,
            live::engine_set_meta,
            live::engine_state,
            live::engine_tap_start,
            live::engine_tap_stop,
            rvc::rvc_status,
            rvc::rvc_pick_server,
            rvc::rvc_start,
            rvc::rvc_stop,
            rvc::rvc_info,
            rvc::rvc_set,
            rvc::rvc_import_model,
            rvc::rvc_export_onnx
        ])
        .setup(|app| {
            // Значок в трее. Если создать не удалось — окно всегда показывается (иначе программу нельзя было бы вернуть).
            if let Err(e) = shell::init_tray(app.handle()) {
                eprintln!("значок в трее не создан: {e}");
            }
            // окно в трее выгружается, поэтому о пропавшем устройстве значок должен узнавать без страницы
            live::watch_tray(app.handle().clone());
            let state = app.state::<shell::ShellState>();
            let start_hidden = state.minimized_launch && state.tray_ok();
            // Путь автозапуска в реестре обновляется, если программу перенесли (в отладочной сборке не трогаем)
            if !cfg!(debug_assertions) {
                autostart::refresh_path();
            }
            build_window(app.handle(), !start_hidden)?;
            if start_hidden {
                memory::set_low(app.handle(), true); // стартовали скрыто, в трее — интерфейс никто не видит
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("не удалось запустить Voicemod Studio")
        .run(|app, event| {
            // «Выход»: сервер AI-голосов не должен пережить программу и держать микрофон
            if let tauri::RunEvent::Exit = event {
                rvc::shutdown(app);
                return;
            }
            // окно выгружено ради памяти — программа остаётся в трее; «Выход» приходит с кодом и проходит
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = event {
                if app.state::<shell::ShellState>().unloaded.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
        });
}
