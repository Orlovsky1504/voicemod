//! Автозапуск вместе с Windows.
//!
//! Нужен потому, что VB-CABLE — это только «труба»: драйвер живёт в Windows сам по себе, но звук в
//! `CABLE Input` кладёт приложение. Нет приложения — в `CABLE Output` тишина, и Discord / OBS / игры не
//! слышат изменённый голос. Поэтому приложение умеет запускаться при входе в Windows (сразу в трей).
//!
//! Реализация — ключ `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (права администратора не нужны,
//! затрагивается только текущий пользователь). Включается только по желанию пользователя.
//!
//! Учтено:
//!  - путь к `.exe` берётся в кавычки (в `C:\Users\Имя\AppData\Local\Voicemod Studio\` есть пробел);
//!  - если автозапуск отключён в «Диспетчере задач → Автозагрузка» (`StartupApproved`), мы считаем его
//!    выключенным, а при повторном включении из приложения — снимаем этот запрет;
//!  - при запуске путь в реестре обновляется, если `.exe` переехал (портативная папка, обновление), но портативная
//!    копия не отбирает автозапуск у установленной программы и наоборот.

use std::path::Path;

/// Имя значения в ключе `Run`.
pub const RUN_VALUE_NAME: &str = "VoicemodStudio";
/// Аргумент, с которым программа стартует при входе в Windows: окно не показывается, программа сразу в трее.
pub const MINIMIZED_ARG: &str = "--minimized";

/// Команда для ключа `Run`: путь в кавычках + аргумент.
pub fn run_command(exe: &Path) -> String {
    format!("\"{}\" {}", exe.display(), MINIMIZED_ARG)
}

/// Путь к `.exe` из команды ключа `Run` (`"C:\…\app.exe" --minimized`).
#[cfg_attr(not(windows), allow(dead_code))]
fn command_exe(command: &str) -> Option<&str> {
    command.strip_prefix('"')?.split('"').next().filter(|p| !p.is_empty())
}

/// Переписывать ли путь автозапуска на запущенный сейчас `.exe`. Да — если прежнего файла больше нет или это та же
/// разновидность программы (новая версия портативной вместо старой). Портативная копия, запущенная один раз рядом с
/// установленной программой, чужую запись в реестре не трогает.
#[cfg_attr(not(windows), allow(dead_code))]
fn should_repoint(registered_exists: bool, registered_portable: bool, current_portable: bool) -> bool {
    !registered_exists || registered_portable == current_portable
}

/// Путь из записи автозапуска, если она запускает не этот `.exe` (регистр букв в путях Windows не важен).
#[cfg_attr(not(windows), allow(dead_code))]
fn other_target(command: &str, current: &Path) -> Option<String> {
    let registered = command_exe(command)?;
    (registered.to_lowercase() != current.to_string_lossy().to_lowercase()).then(|| registered.to_string())
}

/// Запущено ли приложение «тихо» (из автозагрузки).
pub fn is_minimized_launch<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().any(|a| a.as_ref().eq_ignore_ascii_case(MINIMIZED_ARG))
}

/// Запись в `StartupApproved\Run`: первый байт с младшим битом = 1 (0x03, 0x07) означает «отключено пользователем».
#[cfg_attr(not(windows), allow(dead_code))]
fn approved_is_disabled(bytes: &[u8]) -> bool {
    bytes.first().is_some_and(|b| b & 1 == 1)
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::io::ErrorKind;
    use winreg::{enums::*, RegKey};

    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    fn hkcu() -> RegKey {
        RegKey::predef(HKEY_CURRENT_USER)
    }

    fn registered() -> Option<String> {
        hkcu().open_subkey(RUN_KEY).ok()?.get_value::<String, _>(RUN_VALUE_NAME).ok()
    }

    fn disabled_in_task_manager() -> bool {
        hkcu()
            .open_subkey(APPROVED_KEY)
            .ok()
            .and_then(|k| k.get_raw_value(RUN_VALUE_NAME).ok())
            .is_some_and(|v| approved_is_disabled(&v.bytes))
    }

    pub fn is_enabled() -> bool {
        registered().is_some() && !disabled_in_task_manager()
    }

    /// Автозапуск включён, но запускает другую копию (портативную рядом с установленной и наоборот).
    pub fn other_copy() -> Option<String> {
        if !is_enabled() {
            return None;
        }
        other_target(&registered()?, &std::env::current_exe().ok()?)
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let hkcu = hkcu();
        if enabled {
            let exe = std::env::current_exe().map_err(|e| format!("Не удалось определить путь программы: {e}"))?;
            let (run, _) = hkcu
                .create_subkey(RUN_KEY)
                .map_err(|e| format!("Не удалось открыть автозагрузку Windows: {e}"))?;
            run.set_value(RUN_VALUE_NAME, &run_command(&exe))
                .map_err(|e| format!("Не удалось записать автозапуск: {e}"))?;
            // Если пользователь когда-то отключил запись в «Диспетчере задач», Windows её игнорирует — снимаем запрет.
            if let Ok(k) = hkcu.open_subkey_with_flags(APPROVED_KEY, KEY_WRITE) {
                let _ = k.delete_value(RUN_VALUE_NAME);
            }
            Ok(())
        } else {
            match hkcu.open_subkey_with_flags(RUN_KEY, KEY_WRITE) {
                Ok(run) => match run.delete_value(RUN_VALUE_NAME) {
                    Ok(()) => Ok(()),
                    Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
                    Err(e) => Err(format!("Не удалось убрать автозапуск: {e}")),
                },
                Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
                Err(e) => Err(format!("Не удалось открыть автозагрузку Windows: {e}")),
            }
        }
    }

    /// Если автозапуск включён, но указывает на другой путь (программу перенесли / обновили) — исправляет путь.
    pub fn refresh_path() {
        let Some(current) = registered() else { return };
        let Ok(exe) = std::env::current_exe() else { return };
        let wanted = run_command(&exe);
        let old = command_exe(&current).map(Path::new);
        let repoint = should_repoint(
            old.is_some_and(Path::is_file),
            old.is_some_and(crate::is_portable_exe),
            crate::is_portable_exe(&exe),
        );
        if current != wanted && repoint {
            if let Ok(run) = hkcu().open_subkey_with_flags(RUN_KEY, KEY_WRITE) {
                let _ = run.set_value(RUN_VALUE_NAME, &wanted);
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn is_enabled() -> bool {
        false
    }
    pub fn set_enabled(_enabled: bool) -> Result<(), String> {
        Err("Автозапуск доступен только в Windows.".into())
    }
    pub fn refresh_path() {}
    pub fn other_copy() -> Option<String> {
        None
    }
}

pub use imp::{is_enabled, other_copy, refresh_path, set_enabled};

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn command_quotes_path_with_spaces() {
        let p = PathBuf::from(r"C:\Users\Иван\AppData\Local\Voicemod Studio\voicemod-studio.exe");
        assert_eq!(
            run_command(&p),
            "\"C:\\Users\\Иван\\AppData\\Local\\Voicemod Studio\\voicemod-studio.exe\" --minimized"
        );
    }

    #[test]
    fn exe_is_read_back_from_run_command() {
        let p = PathBuf::from(r"C:\Program Files\Voicemod Studio\voicemod-studio.exe");
        assert_eq!(command_exe(&run_command(&p)), p.to_str());
        assert_eq!(command_exe("voicemod.exe --minimized"), None);
        assert_eq!(command_exe("\"\""), None);
    }

    #[test]
    fn portable_copy_does_not_take_over_installed_autostart() {
        assert!(!should_repoint(true, false, true)); // установленная записана, запустили портативную
        assert!(!should_repoint(true, true, false));
        assert!(should_repoint(true, true, true)); // новая портативная версия вместо старой
        assert!(should_repoint(true, false, false));
        assert!(should_repoint(false, false, true)); // прежнего файла нет — чиним путь
    }

    #[test]
    fn reports_autostart_of_another_copy() {
        let me = PathBuf::from(r"D:\Tools\voicemod-portable.exe");
        assert_eq!(other_target(&run_command(&me), &me), None);
        assert_eq!(other_target(r#""d:\tools\VOICEMOD-portable.exe" --minimized"#, &me), None);
        assert_eq!(other_target(r#""C:\Apps\voicemod-studio.exe" --minimized"#, &me), Some(r"C:\Apps\voicemod-studio.exe".into()));
        assert_eq!(other_target("broken", &me), None);
    }

    #[test]
    fn detects_minimized_launch() {
        assert!(is_minimized_launch(["--minimized"]));
        assert!(is_minimized_launch(["x", "--MINIMIZED"]));
        assert!(!is_minimized_launch(["--minimize", "minimized"]));
        assert!(!is_minimized_launch(Vec::<String>::new()));
    }

    #[test]
    fn task_manager_disabled_flag() {
        assert!(!approved_is_disabled(&[0x02, 0, 0, 0]));
        assert!(!approved_is_disabled(&[0x06, 0, 0, 0]));
        assert!(approved_is_disabled(&[0x03, 0, 0, 0]));
        assert!(approved_is_disabled(&[0x07, 0, 0, 0]));
        assert!(!approved_is_disabled(&[]));
    }
}
