//! AI-голоса (RVC): запуск и управление сторонним сервером MMVCServerSIO из проекта w-okada/voice-changer.
//!
//! Сервер не входит в программу (это гигабайты PyTorch и CUDA): пользователь один раз указывает его папку.
//! Нейросеть, микрофон и вывод в VB-CABLE работают внутри сервера (режим «Server audio»), здесь — только управление.
//!
//! Безопасность: страница не передаёт сюда путей и адресов. Файлы выбираются системным диалогом,
//! запускается только файл с именем `MMVCServerSIO.exe`, запросы идут только на `127.0.0.1`,
//! менять можно только настройки из списка `SETTINGS`.

use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::rvc_http::{self as http, Part};

pub const PORT: u16 = 18888;
const EXE: &str = "MMVCServerSIO.exe";
const CONFIG: &str = "rvc-server.txt";
const LOG: &str = "rvc-server.log";

const QUICK: Duration = Duration::from_secs(20);
/// Загрузка модели в видеопамять и экспорт ONNX идут долго.
const SLOW: Duration = Duration::from_secs(600);

const SETTINGS: &[&str] = &[
    "modelSlotIndex", "gpu", "tran", "indexRatio", "protect", "f0Detector", "silentThreshold", "extraConvertSize",
    "passThrough", "enableServerAudio", "serverAudioStated", "serverAudioSampleRate", "serverInputDeviceId",
    "serverOutputDeviceId", "serverMonitorDeviceId", "serverReadChunkSize", "serverInputAudioGain",
    "serverOutputAudioGain", "serverMonitorAudioGain",
];

#[derive(Default)]
pub struct RvcState {
    child: Mutex<Option<Child>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RvcStatus {
    exe_path: Option<String>,
    /// Процесс запущен этой программой и ещё жив.
    owned: bool,
    /// Сервер отвечает (в том числе запущенный вручную).
    reachable: bool,
    port: u16,
    log_tail: String,
    /// Сборка сервера с ONNX Runtime DirectML: видеокарты он не перечисляет, но считать на них умеет.
    directml: bool,
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = match crate::portable_data_dir() {
        Some(d) => d.clone(),
        None => app.path().app_config_dir().map_err(|e| e.to_string())?,
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn is_server_exe(path: &Path) -> bool {
    path.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(EXE)) && path.is_file()
}

fn has_directml(exe: &Path) -> bool {
    exe.parent().is_some_and(|d| d.join("onnxruntime").join("capi").join("DirectML.dll").is_file())
}

/// Ищет сервер в выбранной папке и на один уровень глубже (архив часто распаковывают в подпапку).
fn find_server(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join(EXE);
    if is_server_exe(&direct) {
        return Some(direct);
    }
    std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path().join(EXE)).find(|p| is_server_exe(p))
}

fn saved_exe(app: &AppHandle) -> Option<PathBuf> {
    let text = std::fs::read_to_string(data_dir(app).ok()?.join(CONFIG)).ok()?;
    Some(PathBuf::from(text.trim())).filter(|p| is_server_exe(p))
}

fn child_alive(state: &RvcState) -> bool {
    let Ok(mut guard) = state.child.lock() else { return false };
    let alive = guard.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None)));
    if !alive {
        *guard = None;
    }
    alive
}

fn log_tail(app: &AppHandle) -> String {
    let Ok(dir) = data_dir(app) else { return String::new() };
    tail(&dir.join(LOG), 4000)
}

fn tail(path: &Path, max: u64) -> String {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let _ = f.seek(SeekFrom::Start(len.saturating_sub(max)));
    let mut buf = Vec::new();
    let _ = f.read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

#[tauri::command(async)]
pub fn rvc_status(app: AppHandle) -> RvcStatus {
    let exe = saved_exe(&app);
    RvcStatus {
        directml: exe.as_deref().is_some_and(has_directml),
        exe_path: exe.map(|p| p.to_string_lossy().into_owned()),
        owned: child_alive(&app.state::<RvcState>()),
        reachable: http::port_open(PORT),
        port: PORT,
        log_tail: log_tail(&app),
    }
}

/// Выбор папки с сервером. `false` — пользователь закрыл диалог.
#[tauri::command(async)]
pub fn rvc_pick_server(app: AppHandle) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let Some(dir) = rfd::FileDialog::new().set_title("Папка с MMVCServerSIO.exe").pick_folder() else {
            return Ok(false);
        };
        let exe = find_server(&dir).ok_or("В этой папке нет MMVCServerSIO.exe")?;
        std::fs::write(data_dir(&app)?.join(CONFIG), exe.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, find_server as fn(&Path) -> Option<PathBuf>);
        Err("AI-голоса доступны только в Windows".into())
    }
}

#[tauri::command(async)]
pub fn rvc_start(app: AppHandle) -> Result<(), String> {
    let state = app.state::<RvcState>();
    // сервер уже работает (наш или запущенный вручную) — подключаемся к нему
    if child_alive(&state) || http::port_open(PORT) {
        return Ok(());
    }
    let exe = saved_exe(&app).ok_or("Сначала укажите папку с MMVCServerSIO.exe")?;
    let dir = exe.parent().ok_or("неверный путь к серверу")?;
    let log = std::fs::File::create(data_dir(&app)?.join(LOG)).map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new(&exe);
    cmd.current_dir(dir)
        .args(["-p", &PORT.to_string(), "--https", "false"])
        .env("PYTHONUNBUFFERED", "1")
        .stdin(std::process::Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: лог показывается в самой программе
    }
    let child = cmd.spawn().map_err(|e| format!("не удалось запустить сервер: {e}"))?;
    *state.child.lock().map_err(|e| e.to_string())? = Some(child);
    Ok(())
}

/// Останавливает сервер вместе с дочерними процессами. Вызывается и при выходе из программы.
pub fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<RvcState>() else { return };
    let Ok(mut guard) = state.child.lock() else { return };
    let Some(mut child) = guard.take() else { return };
    // Сервер порождает свои процессы Python: без /T они остались бы держать микрофон и порт.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        if matches!(child.try_wait(), Ok(None)) {
            let _ = std::process::Command::new("taskkill")
                .args(["/T", "/F", "/PID", &child.id().to_string()])
                .creation_flags(0x0800_0000)
                .status();
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[tauri::command(async)]
pub fn rvc_stop(app: AppHandle) -> Result<(), String> {
    if child_alive(&app.state::<RvcState>()) {
        shutdown(&app);
        return Ok(());
    }
    if http::port_open(PORT) {
        // чужой процесс не убиваем, но микрофон у него забираем
        let _ = set_setting("serverAudioStated", "0");
        return Err("Сервер запущен не этой программой: звук остановлен, сам сервер закройте вручную".into());
    }
    Ok(())
}

/// Сервер отвечает `null` с кодом 200, когда внутри него случилась ошибка.
fn parse(body: Vec<u8>) -> Result<Value, String> {
    match serde_json::from_slice::<Value>(&body) {
        Ok(Value::Null) => Err("RVC-сервер сообщил об ошибке — подробности в логе сервера".into()),
        Ok(v) => Ok(v),
        Err(e) => Err(format!("непонятный ответ сервера: {e}")),
    }
}

fn info() -> Result<Value, String> {
    parse(http::get(PORT, "/info", QUICK)?)
}

fn set_setting(key: &str, val: &str) -> Result<Value, String> {
    let timeout = if matches!(key, "modelSlotIndex" | "gpu" | "f0Detector") { SLOW } else { QUICK };
    let parts = [Part::Text("key", key.into()), Part::Text("val", val.into())];
    parse(http::post_multipart(PORT, "/update_settings", &parts, timeout)?)
}

#[tauri::command(async)]
pub fn rvc_info() -> Result<Value, String> {
    info()
}

#[tauri::command(async)]
pub fn rvc_set(key: String, val: String) -> Result<Value, String> {
    if !SETTINGS.contains(&key.as_str()) {
        return Err(format!("неизвестная настройка: {key}"));
    }
    set_setting(&key, &val)
}

/// Первый свободный слот модели (сервер очищает папку слота при загрузке, поэтому занятые не трогаем).
fn free_slot(info: &Value) -> Option<u64> {
    info["modelSlots"].as_array()?.iter().find(|s| {
        s["voiceChangerType"].is_null() && s["slotIndex"].is_u64()
    })?["slotIndex"].as_u64()
}

fn extension(path: &Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// Из выбранных файлов — ровно одна модель и не больше одного индекса.
fn split_model_files(files: &[PathBuf]) -> Result<(PathBuf, Option<PathBuf>), String> {
    let models: Vec<_> = files.iter().filter(|f| matches!(extension(f).as_str(), "pth" | "onnx")).collect();
    let indexes: Vec<_> = files.iter().filter(|f| extension(f) == "index").collect();
    if models.len() != 1 || indexes.len() > 1 {
        return Err("Выберите одну модель (.pth или .onnx) и, если есть, один файл .index".into());
    }
    Ok((models[0].clone(), indexes.first().map(|p| (*p).clone())))
}

fn import_model(model: &Path, index: Option<&Path>) -> Result<Value, String> {
    let slot = free_slot(&info()?).ok_or("Все слоты моделей заняты")?;
    let mut files = Vec::new();
    for (path, kind) in [(Some(model), "rvcModel"), (index, "rvcIndex")] {
        let Some(path) = path else { continue };
        let name = http::safe_file_name(path)?;
        let parts = [Part::File("file", path.into()), Part::Text("filename", name.clone())];
        parse(http::post_multipart(PORT, "/upload_file", &parts, SLOW)?)?;
        files.push(json!({ "name": name, "kind": kind, "dir": "" }));
    }
    let params = json!({
        "voiceChangerType": "RVC", "slot": slot, "isSampleMode": false, "sampleId": "", "files": files, "params": {}
    });
    let parts = [
        Part::Text("slot", slot.to_string()),
        Part::Text("isHalf", "true".into()),
        Part::Text("params", params.to_string()),
    ];
    // ответ `null` и при успехе, и при ошибке — поэтому проверяем, появился ли слот
    http::post_multipart(PORT, "/load_model", &parts, SLOW)?;
    let after = info()?;
    let loaded = after["modelSlots"]
        .as_array()
        .is_some_and(|all| all.iter().any(|s| s["slotIndex"].as_u64() == Some(slot) && s["voiceChangerType"] == "RVC"));
    if !loaded {
        return Err("Сервер не принял модель (это точно RVC?) — подробности в логе сервера".into());
    }
    Ok(after)
}

/// Диалог выбора `.pth`/`.onnx` и `.index`. `None` — пользователь передумал.
#[tauri::command(async)]
pub fn rvc_import_model() -> Result<Option<Value>, String> {
    #[cfg(windows)]
    {
        let Some(files) = rfd::FileDialog::new()
            .set_title("Модель RVC: .pth/.onnx и (необязательно) .index")
            .add_filter("Модель RVC", &["pth", "onnx", "index"])
            .pick_files()
        else {
            return Ok(None);
        };
        let (model, index) = split_model_files(&files)?;
        import_model(&model, index.as_deref()).map(Some)
    }
    #[cfg(not(windows))]
    {
        let _ = (split_model_files as fn(&[PathBuf]) -> _, import_model as fn(&Path, Option<&Path>) -> _);
        Err("AI-голоса доступны только в Windows".into())
    }
}

fn export_onnx(target: impl FnOnce(&str) -> Option<PathBuf>) -> Result<Option<String>, String> {
    let res = parse(http::get(PORT, "/onnx", SLOW)?)?;
    let name = res["filename"].as_str().unwrap_or("");
    let plain = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    if res["status"] != "ok" {
        return Err("Эту модель нельзя экспортировать (возможно, она уже ONNX)".into());
    }
    // имя с пробелами или кириллицей кодируется для адреса
    let encoded = if plain { name.to_string() } else { percent_encode(name) };
    let Some(path) = target(name) else { return Ok(None) };
    let data = http::get(PORT, &format!("/tmp/{encoded}"), SLOW)?;
    std::fs::write(&path, data).map_err(|e| format!("не удалось сохранить файл: {e}"))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"._-".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

#[tauri::command(async)]
pub fn rvc_export_onnx() -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        export_onnx(|name| {
            rfd::FileDialog::new().set_title("Сохранить ONNX-модель").set_file_name(name).add_filter("ONNX", &["onnx"]).save_file()
        })
    }
    #[cfg(not(windows))]
    {
        let _ = export_onnx::<fn(&str) -> Option<PathBuf>>;
        Err("AI-голоса доступны только в Windows".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn free_slot_skips_occupied_and_static_slots() {
        let info = json!({ "modelSlots": [
            { "slotIndex": 0, "voiceChangerType": "RVC" },
            { "slotIndex": "Beatrice-JVS", "voiceChangerType": null },
            { "slotIndex": 2, "voiceChangerType": null },
        ]});
        assert_eq!(free_slot(&info), Some(2));
    }

    #[test]
    fn model_files_are_sorted_by_extension() {
        let files = [PathBuf::from("a.index"), PathBuf::from("a.PTH")];
        assert_eq!(split_model_files(&files).unwrap(), (PathBuf::from("a.PTH"), Some(PathBuf::from("a.index"))));
        assert!(split_model_files(&[PathBuf::from("a.index")]).is_err());
        assert!(split_model_files(&[PathBuf::from("a.pth"), PathBuf::from("b.pth")]).is_err());
    }

    #[test]
    fn server_errors_are_not_mistaken_for_success() {
        assert!(parse(b"null".to_vec()).is_err());
        assert_eq!(percent_encode("a б.onnx"), "a%20%D0%B1.onnx");
    }
}
