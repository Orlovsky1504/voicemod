//! Оболочка окна: значок в трее, «закрыть = свернуть в трей», тихий запуск, автозапуск с Windows.
//!
//! Зачем. Голос идёт в Discord / OBS / игры, пока работает это приложение (VB-CABLE только передаёт звук, который
//! в него кладёт программа). Закрытие окна не должно обрывать голос — поэтому крестик по умолчанию прячет окно в
//! трей, а полный выход — пункт «Выход» в меню значка (или кнопка в настройках).
//!
//! Безопасность: IPC-команды ниже только переключают окно/автозапуск и ничего не читают и не пишут в файлы.
//! Страница получает события трея через `window.dispatchEvent` с фиксированной строкой — без пользовательских данных.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, Window, WindowEvent, Wry};

use crate::autostart;

const MAIN: &str = "main";
const ID_SHOW: &str = "show";
const ID_TOGGLE: &str = "toggle-voice";
const ID_QUIT: &str = "quit";

const TIP_IDLE: &str = "Voicemod Studio — голос выключен";
const TIP_LIVE: &str = "Voicemod Studio — голос работает";

pub struct ShellState {
    /// Крестик прячет окно в трей (по умолчанию включено; только если трей удалось создать).
    close_to_tray: AtomicBool,
    /// Идёт полный выход — закрытие окна не перехватывается.
    quitting: AtomicBool,
    /// Значок в трее создан.
    tray_ok: AtomicBool,
    /// Запущено из автозагрузки (`--minimized`).
    pub minimized_launch: bool,
    tray: Mutex<Option<TrayIcon<Wry>>>,
    toggle_item: Mutex<Option<MenuItem<Wry>>>,
}

impl ShellState {
    pub fn new(minimized_launch: bool) -> Self {
        Self {
            close_to_tray: AtomicBool::new(true),
            quitting: AtomicBool::new(false),
            tray_ok: AtomicBool::new(false),
            minimized_launch,
            tray: Mutex::new(None),
            toggle_item: Mutex::new(None),
        }
    }

    pub fn tray_ok(&self) -> bool {
        self.tray_ok.load(Ordering::SeqCst)
    }
}

/// Показывает главное окно (из трея, из второго запуска).
pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        crate::memory::set_low(app, false); // окно снова видно — обычный режим памяти
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Полный выход: голос останавливается вместе с процессом.
pub fn quit(app: &AppHandle) {
    app.state::<ShellState>().quitting.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Создаёт значок в трее. `Err` — трея нет (например, нет панели задач): тогда окно не прячется.
pub fn init_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let show = MenuItem::with_id(app, ID_SHOW, "Открыть Voicemod Studio", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, ID_TOGGLE, "Запустить голос", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, ID_QUIT, "Выход", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &toggle, &sep, &quit_item])?;

    let tray = TrayIconBuilder::with_id("main")
        .icon(tauri::include_image!("icons/32x32.png"))
        .tooltip(TIP_IDLE)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            ID_SHOW => show_main(app),
            ID_TOGGLE => notify_page(app, "toggle-voice"),
            ID_QUIT => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // Левый клик (или двойной) — открыть окно; правый — меню
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }
            | TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } = event
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;

    let state = app.state::<ShellState>();
    *state.tray.lock().unwrap_or_else(|e| e.into_inner()) = Some(tray);
    *state.toggle_item.lock().unwrap_or_else(|e| e.into_inner()) = Some(toggle);
    state.tray_ok.store(true, Ordering::SeqCst);
    Ok(())
}

/// Сообщает странице о событии трея. Строки — только из этого файла.
fn notify_page(app: &AppHandle, what: &'static str) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.eval(format!("window.dispatchEvent(new CustomEvent('vm-tray',{{detail:'{what}'}}))"));
    }
}

/// Обработчик событий окон: крестик прячет окно в трей.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != MAIN {
        return;
    }
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            let state = window.state::<ShellState>();
            if state.quitting.load(Ordering::SeqCst) {
                return;
            }
            if state.close_to_tray.load(Ordering::SeqCst) && state.tray_ok() {
                api.prevent_close();
                if window.hide().is_ok() {
                    crate::memory::set_low(window.app_handle(), true);
                }
            }
        }
        // Окно свернуто на панель задач — его так же никто не видит, как и в трее: просим WebView2 сжать память.
        // Возврат из свёрнутого состояния (и любое изменение размера видимого окна) возвращает обычный режим.
        // Скрытое в трей окно (`is_visible() == false`) здесь не трогаем — им управляют `hide`/`show_main`.
        WindowEvent::Resized(_) => {
            if window.is_minimized().unwrap_or(false) {
                crate::memory::set_low(window.app_handle(), true);
            } else if window.is_visible().unwrap_or(false) {
                crate::memory::set_low(window.app_handle(), false);
            }
        }
        _ => {}
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    /// Автозапуск с Windows включён.
    autostart: bool,
    autostart_supported: bool,
    /// Крестик сворачивает в трей.
    close_to_tray: bool,
    tray_available: bool,
    /// Программа запущена из автозагрузки.
    minimized_launch: bool,
}

#[tauri::command]
pub fn shell_info(state: State<'_, ShellState>) -> ShellInfo {
    ShellInfo {
        autostart: autostart::is_enabled(),
        autostart_supported: cfg!(windows),
        close_to_tray: state.close_to_tray.load(Ordering::SeqCst) && state.tray_ok(),
        tray_available: state.tray_ok(),
        minimized_launch: state.minimized_launch,
    }
}

/// Включает / выключает автозапуск. Возвращает фактическое состояние.
#[tauri::command]
pub fn shell_set_autostart(enabled: bool) -> Result<bool, String> {
    autostart::set_enabled(enabled)?;
    Ok(autostart::is_enabled())
}

#[tauri::command]
pub fn shell_set_close_to_tray(enabled: bool, state: State<'_, ShellState>) -> bool {
    state.close_to_tray.store(enabled, Ordering::SeqCst);
    enabled && state.tray_ok()
}

/// Прячет окно в трей (кнопка «Свернуть в трей»). Без трея окно прятать нельзя — его было бы не вернуть.
#[tauri::command]
pub fn shell_hide_to_tray(window: tauri::WebviewWindow, state: State<'_, ShellState>) -> bool {
    if state.tray_ok() {
        let hidden = window.hide().is_ok();
        if hidden {
            crate::memory::set_low(window.app_handle(), true);
        }
        hidden
    } else {
        false
    }
}

/// Показывает окно (страница просит об этом, когда голос не запустился по команде из меню значка).
#[tauri::command]
pub fn shell_show(app: AppHandle) {
    show_main(&app);
}

#[tauri::command]
pub fn shell_quit(app: AppHandle) {
    quit(&app);
}

/// Страница сообщает, работает ли голос: обновляются подсказка и пункт меню значка.
#[tauri::command]
pub fn shell_set_running(running: bool, state: State<'_, ShellState>) {
    if let Some(tray) = state.tray.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        let _ = tray.set_tooltip(Some(if running { TIP_LIVE } else { TIP_IDLE }));
    }
    if let Some(item) = state.toggle_item.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        let _ = item.set_text(if running { "Остановить голос" } else { "Запустить голос" });
    }
}
