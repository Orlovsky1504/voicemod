//! VB-CABLE, встроенный в приложение.
//!
//! Внутрь `.exe` зашит **оригинальный, неизменённый** пакет драйвера VB-CABLE (VB-Audio Software,
//! www.vb-cable.com, donationware) — см. `vendor/vb-cable/README.md`. Распространение пакета «как есть»
//! вместе с приложением разрешено лицензией VB-Audio при условии, что пользователю видно происхождение
//! драйвера и возможность его поддержать (это показывает мастер «Создать виртуальный микрофон»).
//!
//! Приложение само ничего не ставит в систему: оно распаковывает пакет во временную папку и запускает
//! оригинальный установщик `VBCABLE_Setup_x64.exe` с запросом прав администратора (UAC). Пользователь
//! видит окно установщика VB-Audio и сам нажимает «Install Driver».

use serde::Serialize;

/// Версия встроенного пакета (должна совпадать с именем файла ниже).
pub const VBCABLE_VERSION: &str = "4.6";

/// Оригинальный архив VBCABLE_Driver_Pack46.zip с vb-audio.com.
#[cfg(windows)]
static PACK_ZIP: &[u8] = include_bytes!("../../vendor/vb-cable/VBCABLE_Driver_Pack46.zip");
#[cfg(not(windows))]
static PACK_ZIP: &[u8] = &[];

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VbCableInfo {
    /// Установка встроенного пакета возможна (только Windows и только если пакет зашит в сборку).
    pub available: bool,
    pub version: &'static str,
    pub package_bytes: usize,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InstallOutcome {
    /// Установщик отработал и был закрыт пользователем (успех установки определяет приложение по списку устройств).
    pub finished: bool,
    /// Windows просит перезагрузку, чтобы устройства появились везде.
    pub reboot_recommended: bool,
}

pub fn info() -> VbCableInfo {
    VbCableInfo {
        available: cfg!(windows) && !PACK_ZIP.is_empty(),
        version: VBCABLE_VERSION,
        package_bytes: PACK_ZIP.len(),
    }
}

/// Экранирование строки для одинарных кавычек PowerShell.
///
/// PowerShell считает кавычкой не только ASCII `'`, но и типографские `‘` `’` `‚` `‛` (U+2018, U+2019, U+201A, U+201B).
/// Путь к временной папке может содержать любую из них (например, имя пользователя `O’Brien`), и без удвоения такая
/// кавычка закрывала бы строку раньше времени: распаковка и запуск установщика VB-CABLE падали бы с ошибкой разбора.
#[cfg_attr(not(windows), allow(dead_code))]
fn ps_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        out.push(c);
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            out.push(c); // удвоенная кавычка — это сама кавычка
        }
    }
    out.push('\'');
    out
}

/// Полный путь к PowerShell из Windows. По одному имени Rust сначала ищет программу в папке самого приложения:
/// портативный .exe часто лежит в «Загрузках», и подброшенный туда `powershell.exe` запустился бы вместо системного.
#[cfg_attr(not(windows), allow(dead_code))]
fn powershell_path(system_root: Option<std::ffi::OsString>) -> std::path::PathBuf {
    let root = system_root.filter(|r| !r.is_empty()).unwrap_or_else(|| "C:\\Windows".into());
    std::path::PathBuf::from(root).join("System32").join("WindowsPowerShell").join("v1.0").join("powershell.exe")
}

#[cfg(windows)]
fn install_blocking() -> Result<InstallOutcome, String> {
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::Command;

    /// Не показывать мелькающее окно консоли PowerShell.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn powershell(script: &str) -> Result<std::process::Output, String> {
        Command::new(powershell_path(std::env::var_os("SystemRoot")))
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("Не удалось запустить PowerShell: {e}"))
    }

    fn cleanup(dir: &Path) {
        let _ = std::fs::remove_dir_all(dir);
    }

    if PACK_ZIP.is_empty() {
        return Err("Пакет VB-CABLE не встроен в эту сборку.".into());
    }

    // Уникальная папка на каждую установку — не конфликтует с прошлыми запусками и другими пользователями.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("VoicemodStudio-VBCABLE-{VBCABLE_VERSION}-{stamp}"));
    let pack_dir = dir.join("pack");
    let zip_path = dir.join("VBCABLE_Driver_Pack.zip");

    std::fs::create_dir_all(&dir).map_err(|e| format!("Не удалось создать временную папку: {e}"))?;

    let result = (|| -> Result<InstallOutcome, String> {
        std::fs::write(&zip_path, PACK_ZIP).map_err(|e| format!("Не удалось записать пакет VB-CABLE: {e}"))?;

        // 1) распаковка (Expand-Archive есть в Windows 10/11 из коробки)
        let unzip = powershell(&format!(
            "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath {} -DestinationPath {} -Force",
            ps_quote(&zip_path.to_string_lossy()),
            ps_quote(&pack_dir.to_string_lossy())
        ))?;
        if !unzip.status.success() {
            return Err(format!(
                "Не удалось распаковать VB-CABLE: {}",
                String::from_utf8_lossy(&unzip.stderr).trim()
            ));
        }

        // 2) оригинальный установщик: 64-битный для 64-битной Windows (в т.ч. ARM64)
        let setup_name = if cfg!(target_pointer_width = "64") { "VBCABLE_Setup_x64.exe" } else { "VBCABLE_Setup.exe" };
        let setup = pack_dir.join(setup_name);
        if !setup.is_file() {
            return Err(format!("В пакете VB-CABLE нет {setup_name}."));
        }

        // 3) запуск от имени администратора и ожидание закрытия установщика
        let run = powershell(&format!(
            "$ErrorActionPreference='Stop'; try {{ Start-Process -FilePath {} -WorkingDirectory {} -Verb RunAs -Wait }} catch {{ if ($_.Exception.NativeErrorCode -eq 1223) {{ exit 4 }}; [Console]::Error.Write($_.Exception.Message); exit 3 }}",
            ps_quote(&setup.to_string_lossy()),
            ps_quote(&pack_dir.to_string_lossy())
        ))?;
        if !run.status.success() {
            let msg = String::from_utf8_lossy(&run.stderr).trim().to_string();
            // UAC отклонён пользователем: «The operation was canceled by the user.» / «Операция была отменена пользователем.»
            // Код 4 — Windows вернула ERROR_CANCELLED (1223): надёжно в любой локали (текст ошибки PowerShell в русской
            // Windows приходит в кодировке OEM и читается как мусор). Разбор текста оставлен запасным путём.
            let cancelled = run.status.code() == Some(4) || msg.to_lowercase().contains("cancel") || msg.contains("отменен");
            return Err(if cancelled {
                "Установка отменена: не получено разрешение администратора (окно UAC).".into()
            } else if msg.is_empty() {
                "Не удалось запустить установщик VB-CABLE.".into()
            } else {
                format!("Не удалось запустить установщик VB-CABLE: {msg}")
            });
        }

        Ok(InstallOutcome { finished: true, reboot_recommended: true })
    })();

    cleanup(&dir);
    result
}

#[cfg(not(windows))]
fn install_blocking() -> Result<InstallOutcome, String> {
    Err("Установка VB-CABLE из приложения доступна только в Windows. На macOS используйте BlackHole, на Linux — PipeWire/PulseAudio (виртуальный sink).".into())
}

#[tauri::command]
pub fn vbcable_info() -> VbCableInfo {
    info()
}

#[tauri::command]
pub async fn vbcable_install() -> Result<InstallOutcome, String> {
    tauri::async_runtime::spawn_blocking(install_blocking)
        .await
        .map_err(|e| format!("Внутренняя ошибка: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn powershell_is_taken_from_windows_not_from_app_folder() {
        for root in [None, Some("".into()), Some("C:\\Windows".into())] {
            let p = powershell_path(root);
            assert!(p.components().count() > 4, "нужен полный путь: {p:?}");
            assert!(p.ends_with("powershell.exe"));
            assert!(p.to_string_lossy().starts_with("C:\\Windows"));
        }
    }

    #[test]
    fn quotes_single_quotes_for_powershell() {
        assert_eq!(ps_quote(r"C:\Users\O'Brien\Temp"), r"'C:\Users\O''Brien\Temp'");
        assert_eq!(ps_quote("plain"), "'plain'");
    }

    #[test]
    fn quotes_typographic_quotes_for_powershell() {
        // PowerShell воспринимает ‘ ’ ‚ ‛ как одинарную кавычку — их тоже нужно удваивать
        assert_eq!(ps_quote("C:\\Users\\O\u{2019}Brien\\Temp"), "'C:\\Users\\O\u{2019}\u{2019}Brien\\Temp'");
        assert_eq!(ps_quote("\u{2018}a\u{201A}\u{201B}"), "'\u{2018}\u{2018}a\u{201A}\u{201A}\u{201B}\u{201B}'");
    }

    #[test]
    fn info_reports_version() {
        assert_eq!(info().version, VBCABLE_VERSION);
    }
}
