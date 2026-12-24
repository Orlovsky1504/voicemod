//! Захват микрофона с минимальным периодом аудиодвижка (IAudioClient3, общий режим, НЕ raw).
//!
//! cpal открывает поток через `IAudioClient::Initialize`, а это всегда период по умолчанию (10 мс). `IAudioClient3`
//! (Windows 10+) позволяет попросить минимальный период драйвера — у стандартного драйвера HD Audio это обычно
//! 128 отсчётов (≈ 2,7 мс). Режим остаётся общим и обычным: Equalizer APO и другие обработчики применяются,
//! микрофон не захватывается монопольно. Если устройство или Windows этого не умеют, вызывающий код берёт cpal.

use windows::core::HRESULT;
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::{
    eCapture, eConsole, IAudioCaptureClient, IAudioClient3, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator,
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, DEVICE_STATE_ACTIVE, WAVEFORMATEX,
    WAVEFORMATEXTENSIBLE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

use crate::native_mic::{downmix, is_alias, match_device};

/// `AUDCLNT_E_ENGINE_PERIODICITY_LOCKED`: другой клиент уже закрепил период движка.
const PERIODICITY_LOCKED: HRESULT = HRESULT(0x8889_0028_u32 as i32);

#[derive(Clone, Copy)]
enum Kind {
    F32,
    I16,
    I32,
}

/// COM на время жизни захвата (освобождается последним — поле объявлено в конце структуры).
struct Com;

impl Drop for Com {
    fn drop(&mut self) {
        // SAFETY: парный вызов к успешному CoInitializeEx в этом же потоке.
        unsafe { CoUninitialize() }
    }
}

struct Event(HANDLE);

impl Drop for Event {
    fn drop(&mut self) {
        // SAFETY: дескриптор создан CreateEventW и закрывается один раз.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

pub struct Capture {
    reader: IAudioCaptureClient,
    client: IAudioClient3,
    event: Event,
    kind: Kind,
    channels: usize,
    pub device: String,
    pub sample_rate: u32,
    pub period_frames: u32,
    _com: Com,
}


fn friendly_name(device: &IMMDevice) -> String {
    // SAFETY: чтение свойства устройства; PROPVARIANT освобождается своим Drop.
    unsafe {
        device
            .OpenPropertyStore(STGM_READ)
            .and_then(|store| store.GetValue(&PKEY_Device_FriendlyName))
            .map(|v| v.to_string())
            .unwrap_or_default()
    }
}

/// То же правило выбора, что и в запасном пути через cpal.
fn pick_device(enumerator: &IMMDeviceEnumerator, label: &str) -> Result<IMMDevice, String> {
    // SAFETY: перечисление конечных устройств записи через действующий перечислитель.
    unsafe {
        let default = || {
            enumerator
                .GetDefaultAudioEndpoint(eCapture, eConsole)
                .map_err(|e| format!("нет микрофона по умолчанию: {e}"))
        };
        if label.trim().is_empty() {
            return default();
        }
        let list = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE).map_err(|e| e.to_string())?;
        let mut devices = Vec::new();
        for i in 0..list.GetCount().map_err(|e| e.to_string())? {
            devices.push(list.Item(i).map_err(|e| e.to_string())?);
        }
        let names: Vec<String> = devices.iter().map(friendly_name).collect();
        match match_device(&names, label) {
            Some(i) => devices.into_iter().nth(i).ok_or_else(|| "микрофон пропал из списка".to_string()),
            None if is_alias(label) => default(),
            None => Err(format!("микрофон «{label}» не найден")),
        }
    }
}

/// Формат смешивания: поддерживаются float 32 и целые 16 / 32 бита.
///
/// # Safety
/// `format` указывает на структуру, полученную из `GetMixFormat`.
unsafe fn sample_kind(format: *const WAVEFORMATEX) -> Option<Kind> {
    let f = std::ptr::read_unaligned(format);
    let mut tag = u32::from(f.wFormatTag);
    if tag == 0xFFFE && f.cbSize >= 22 {
        let ext = std::ptr::read_unaligned(format as *const WAVEFORMATEXTENSIBLE);
        let sub = ext.SubFormat;
        tag = sub.data1;
    }
    match (tag, f.wBitsPerSample) {
        (3, 32) => Some(Kind::F32),
        (1, 16) => Some(Kind::I16),
        (1, 32) => Some(Kind::I32),
        _ => None,
    }
}

impl Capture {
    /// Открывает и запускает захват. Вызывать в отдельном потоке: в нём же должны идти `run` и освобождение.
    pub fn open(label: &str) -> Result<Self, String> {
        let err = |e: windows::core::Error| e.to_string();
        // SAFETY: последовательность WASAPI по документации Microsoft; все указатели действительны в пределах вызовов,
        // формат из GetMixFormat освобождается CoTaskMemFree после инициализации.
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(err)?;
            let com = Com;
            let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(err)?;
            let device = pick_device(&enumerator, label)?;
            let name = friendly_name(&device);
            let client: IAudioClient3 = device.Activate(CLSCTX_ALL, None).map_err(err)?;

            let format = client.GetMixFormat().map_err(err)?;
            let opened = (|| -> Result<(Kind, usize, u32, u32), String> {
                let kind = sample_kind(format).ok_or("формат микрофона не поддерживается")?;
                let f = std::ptr::read_unaligned(format);
                let (channels, rate) = (usize::from(f.nChannels), f.nSamplesPerSec);
                let (mut default, mut fundamental, mut min, mut max) = (0u32, 0u32, 0u32, 0u32);
                client
                    .GetSharedModeEnginePeriod(format, &mut default, &mut fundamental, &mut min, &mut max)
                    .map_err(err)?;
                let mut period = min;
                if let Err(e) = client.InitializeSharedAudioStream(AUDCLNT_STREAMFLAGS_EVENTCALLBACK, period, format, None) {
                    if e.code() != PERIODICITY_LOCKED {
                        return Err(e.to_string());
                    }
                    let mut current_format: *mut WAVEFORMATEX = std::ptr::null_mut();
                    client.GetCurrentSharedModeEnginePeriod(&mut current_format, &mut period).map_err(err)?;
                    CoTaskMemFree(Some(current_format as *const _));
                    client
                        .InitializeSharedAudioStream(AUDCLNT_STREAMFLAGS_EVENTCALLBACK, period, format, None)
                        .map_err(err)?;
                }
                Ok((kind, channels, rate, period))
            })();
            CoTaskMemFree(Some(format as *const _));
            let (kind, channels, sample_rate, period_frames) = opened?;

            let event = Event(CreateEventW(None, false, false, None).map_err(err)?);
            client.SetEventHandle(event.0).map_err(err)?;
            let reader: IAudioCaptureClient = client.GetService().map_err(err)?;
            client.Start().map_err(err)?;
            Ok(Self { reader, client, event, kind, channels, device: name, sample_rate, period_frames, _com: com })
        }
    }

    /// Читает пакеты, пока `keep_going` отвечает «да». `Err` — поток захвата умер (устройство отключено,
    /// сменился его формат, перезапустилась служба звука).
    pub fn run(self, mut keep_going: impl FnMut() -> bool, mut sink: impl FnMut(Vec<f32>)) -> Result<(), String> {
        let err = |e: windows::core::Error| e.to_string();
        while keep_going() {
            // SAFETY: буфер WASAPI читается только между GetBuffer и ReleaseBuffer, в пределах `frames` кадров.
            unsafe {
                let woke = WaitForSingleObject(self.event.0, 200) == WAIT_OBJECT_0;
                // и после тайм-аута спрашиваем размер пакета: так видно, что устройство пропало
                let mut pending = self.reader.GetNextPacketSize().map_err(err)?;
                if !woke && pending == 0 {
                    continue;
                }
                while pending > 0 {
                    let mut data: *mut u8 = std::ptr::null_mut();
                    let (mut frames, mut flags) = (0u32, 0u32);
                    self.reader.GetBuffer(&mut data, &mut frames, &mut flags, None, None).map_err(err)?;
                    let n = frames as usize * self.channels;
                    let block = if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                        vec![0.0; frames as usize]
                    } else {
                        match self.kind {
                            Kind::F32 => downmix(std::slice::from_raw_parts(data as *const f32, n), self.channels, |x| x),
                            Kind::I16 => downmix(std::slice::from_raw_parts(data as *const i16, n), self.channels, |x| {
                                x as f32 / 32768.0
                            }),
                            Kind::I32 => downmix(std::slice::from_raw_parts(data as *const i32, n), self.channels, |x| {
                                x as f32 / 2_147_483_648.0
                            }),
                        }
                    };
                    self.reader.ReleaseBuffer(frames).map_err(err)?;
                    sink(block);
                    pending = self.reader.GetNextPacketSize().map_err(err)?;
                }
            }
        }
        Ok(())
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        // SAFETY: останавливаем запущенный поток перед освобождением интерфейсов.
        unsafe {
            let _ = self.client.Stop();
        }
    }
}
