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
//!  - при каждом запуске путь в реестре обновляется, если `.exe` переехал (портативная папка, обновление).

use std::path::Path;

/// Имя значения в ключе `Run`.
pub const RUN_VALUE_NAME: &str = "VoicemodStudio";
/// Аргумент, с которым программа стартует при входе в Windows: окно не показывается, программа сразу в трее.
pub const MINIMIZED_ARG: &str = "--minimized";

/// Команда для ключа `Run`: путь в кавычках + аргумент.
pub fn run_command(exe: &Path) -> String {
    format!("\"{}\" {}", exe.display(), MINIMIZED_ARG)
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
        if current != wanted {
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
}

pub use imp::{is_enabled, refresh_path, set_enabled};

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
