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
    eCapture, eConsole, eRender, EDataFlow, IAudioCaptureClient, IAudioClient3, IAudioRenderClient, IMMDevice,
    IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, DEVICE_STATE_ACTIVE, WAVEFORMATEX,
    WAVEFORMATEXTENSIBLE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

use crate::native_mic::{downmix, is_alias, match_device, split_nth};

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
    pub id: String,
    pub device: String,
    pub sample_rate: u32,
    pub period_frames: u32,
    pub low_latency: bool,
    /// Сколько раз Windows сообщила о пропуске в захвате.
    pub gaps: std::sync::Arc<std::sync::atomic::AtomicU32>,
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

/// Выбор устройства по названию из браузера. Пусто (или алиас «Default - …» без точного совпадения) — по умолчанию.
fn pick_device(enumerator: &IMMDeviceEnumerator, flow: EDataFlow, label: &str) -> Result<IMMDevice, String> {
    let what = if flow == eRender { "устройство вывода" } else { "микрофон" };
    // SAFETY: перечисление конечных устройств через действующий перечислитель.
    unsafe {
        let default = || {
            enumerator
                .GetDefaultAudioEndpoint(flow, eConsole)
                .map_err(|e| format!("нет устройства по умолчанию ({what}): {e}"))
        };
        if label.trim().is_empty() {
            return default();
        }
        let list = enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE).map_err(|e| e.to_string())?;
        let mut devices = Vec::new();
        for i in 0..list.GetCount().map_err(|e| e.to_string())? {
            devices.push(list.Item(i).map_err(|e| e.to_string())?);
        }
        let names: Vec<String> = devices.iter().map(friendly_name).collect();
        match match_device(&names, label) {
            Some(i) => devices.into_iter().nth(i).ok_or_else(|| format!("{what} пропал из списка")),
            None if is_alias(label) => default(),
            None => Err(format!("{what} «{}» не найден", split_nth(label).0)),
        }
    }
}

fn device_id(device: &IMMDevice) -> String {
    // SAFETY: строка выделена COM и освобождается CoTaskMemFree.
    unsafe {
        match device.GetId() {
            Ok(p) => {
                let s = p.to_string().unwrap_or_default();
                CoTaskMemFree(Some(p.0 as *const _));
                s
            }
            Err(_) => String::new(),
        }
    }
}

/// Что Windows сейчас считает устройством по умолчанию: (id, название). `capture` — микрофон, иначе вывод.
pub fn default_device(capture: bool) -> Option<(String, String)> {
    let (_com, enumerator) = com_enumerator().ok()?;
    let flow = if capture { eCapture } else { eRender };
    // SAFETY: запрос устройства по умолчанию у действующего перечислителя.
    let device = unsafe { enumerator.GetDefaultAudioEndpoint(flow, eConsole) }.ok()?;
    let found = (device_id(&device), friendly_name(&device));
    drop(device);
    drop(enumerator); // интерфейсы освобождаются раньше, чем сам COM (`_com`)
    Some(found)
}

struct Opened {
    client: IAudioClient3,
    kind: Kind,
    channels: usize,
    rate: u32,
    period: u32,
    low_latency: bool,
}

/// Открывает общий поток: минимальный период драйвера (IAudioClient3), а если так нельзя — период Windows по умолчанию.
///
/// # Safety
/// Вызывается в потоке с инициализированным COM.
unsafe fn open_stream(device: &IMMDevice, low_latency: bool, want: Option<(f64, f64)>) -> Result<Opened, String> {
    // `want` — для вывода: (длина блока микрофона, запас) в секундах; буфер устройства обязан их вмещать
    let err = |e: windows::core::Error| e.to_string();
    let mut low = low_latency;
    loop {
        let client: IAudioClient3 = device.Activate(CLSCTX_ALL, None).map_err(err)?;
        let format = client.GetMixFormat().map_err(err)?;
        let result = (|| -> Result<(Kind, usize, u32, u32), String> {
            let kind = sample_kind(format).ok_or("формат устройства не поддерживается")?;
            let f = std::ptr::read_unaligned(format);
            let (channels, rate) = (usize::from(f.nChannels), f.nSamplesPerSec);
            if !low {
                // для вывода буфер берётся с большим запасом (100 мс): задержку задаёт то, сколько в нём лежит, а не размер
                let duration = if want.is_some() { 1_000_000 } else { 0 };
                client
                    .Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, duration, 0, format, None)
                    .map_err(err)?;
                let mut default = 0i64;
                client.GetDevicePeriod(Some(&mut default), None).map_err(err)?;
                let period = (default as u64 * u64::from(rate) / 10_000_000) as u32;
                return Ok((kind, channels, rate, period));
            }
            let (mut default, mut fundamental, mut min, mut max) = (0u32, 0u32, 0u32, 0u32);
            client.GetSharedModeEnginePeriod(format, &mut default, &mut fundamental, &mut min, &mut max).map_err(err)?;
            // период вывода — не короче блока микрофона (насколько позволяет драйвер): иначе блоку некуда поместиться
            let mut period = min;
            if let Some((block, _)) = want {
                let frames = (block * f64::from(rate)).ceil() as u32;
                let step = fundamental.max(1);
                period = (frames.div_ceil(step) * step).clamp(min, max.max(min));
            }
            if let Err(e) = client.InitializeSharedAudioStream(AUDCLNT_STREAMFLAGS_EVENTCALLBACK, period, format, None) {
                if e.code() != PERIODICITY_LOCKED {
                    return Err(e.to_string());
                }
                let mut current_format: *mut WAVEFORMATEX = std::ptr::null_mut();
                client.GetCurrentSharedModeEnginePeriod(&mut current_format, &mut period).map_err(err)?;
                CoTaskMemFree(Some(current_format as *const _));
                client.InitializeSharedAudioStream(AUDCLNT_STREAMFLAGS_EVENTCALLBACK, period, format, None).map_err(err)?;
            }
            Ok((kind, channels, rate, period))
        })();
        let result = result.and_then(|(kind, channels, rate, period)| {
            if let Some((block, margin)) = want {
                // два блока: микрофон и вывод тикают не одновременно, блоки иногда приходят парой
                let need = ((2.0 * block + margin) * f64::from(rate)).ceil() as u32;
                if low && client.GetBufferSize().map_err(err)? < need {
                    return Err("буфер устройства меньше блока микрофона".into());
                }
            }
            Ok((kind, channels, rate, period))
        });
        CoTaskMemFree(Some(format as *const _));
        match result {
            Ok((kind, channels, rate, period)) => return Ok(Opened { client, kind, channels, rate, period, low_latency: low }),
            Err(_) if low => low = false,
            Err(e) => return Err(e),
        }
    }
}

fn com_enumerator() -> Result<(Com, IMMDeviceEnumerator), String> {
    // SAFETY: инициализация COM в текущем потоке, парный CoUninitialize — в Drop у `Com`.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(|e| e.to_string())?;
        let com = Com;
        let enumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        Ok((com, enumerator))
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
        Self::open_with(label, true)
    }

    pub fn open_with(label: &str, low_latency: bool) -> Result<Self, String> {
        let err = |e: windows::core::Error| e.to_string();
        let (com, enumerator) = com_enumerator()?;
        let device = pick_device(&enumerator, eCapture, label)?;
        let id = device_id(&device);
        let name = friendly_name(&device);
        // SAFETY: последовательность WASAPI по документации Microsoft.
        unsafe {
            let o = open_stream(&device, low_latency, None)?;
            let event = Event(CreateEventW(None, false, false, None).map_err(err)?);
            o.client.SetEventHandle(event.0).map_err(err)?;
            let reader: IAudioCaptureClient = o.client.GetService().map_err(err)?;
            o.client.Start().map_err(err)?;
            Ok(Self {
                reader,
                client: o.client,
                event,
                kind: o.kind,
                channels: o.channels,
                id,
                device: name,
                sample_rate: o.rate,
                period_frames: o.period,
                low_latency: o.low_latency,
                gaps: Default::default(),
                _com: com,
            })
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
                    // AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY
                    if flags & 1 != 0 {
                        self.gaps.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    }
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

/// Вывод звука в устройство (общий режим, по событию).
pub struct Render {
    writer: IAudioRenderClient,
    client: IAudioClient3,
    _event: Event,
    kind: Kind,
    channels: usize,
    pub id: String,
    pub device: String,
    pub sample_rate: u32,
    pub period_frames: u32,
    pub buffer_frames: u32,
    /// Объявлен до `_com`: интерфейс COM освобождается раньше, чем сам COM.
    enumerator: IMMDeviceEnumerator,
    _com: Com,
}

impl Render {
    /// `forbidden_id` — устройство, в которое выводить нельзя (прослушивание не должно попасть в виртуальный кабель).
    pub fn open(label: &str, forbidden_id: &str, block_sec: f64) -> Result<Self, String> {
        let err = |e: windows::core::Error| e.to_string();
        let (com, enumerator) = com_enumerator()?;
        let device = pick_device(&enumerator, eRender, label)?;
        let id = device_id(&device);
        let name = friendly_name(&device);
        if !forbidden_id.is_empty() && id == forbidden_id {
            return Err("это то же устройство, куда уже идёт голос".into());
        }
        // SAFETY: последовательность WASAPI по документации Microsoft; буфер перед стартом заполняется тишиной.
        unsafe {
            let o = open_stream(&device, true, Some((block_sec, 0.012)))?;
            let event = Event(CreateEventW(None, false, false, None).map_err(err)?);
            o.client.SetEventHandle(event.0).map_err(err)?;
            let writer: IAudioRenderClient = o.client.GetService().map_err(err)?;
            let buffer_frames = o.client.GetBufferSize().map_err(err)?;
            let prefill = (o.rate / 250).min(buffer_frames); // 4 мс тишины
            writer.GetBuffer(prefill).map_err(err)?;
            writer.ReleaseBuffer(prefill, AUDCLNT_BUFFERFLAGS_SILENT.0 as u32).map_err(err)?;
            o.client.Start().map_err(err)?;
            Ok(Self {
                writer,
                client: o.client,
                _event: event,
                kind: o.kind,
                channels: o.channels,
                id,
                device: name,
                sample_rate: o.rate,
                period_frames: o.period,
                buffer_frames,
                enumerator,
                _com: com,
            })
        }
    }

    /// Устройство вывода по умолчанию в Windows теперь другое (не то, что открыто здесь). Нет ни одного — `false`:
    /// пропажу открытого устройства видно по ошибке `padding`.
    pub fn default_moved(&self) -> bool {
        // SAFETY: запрос устройства по умолчанию у действующего перечислителя.
        unsafe { self.enumerator.GetDefaultAudioEndpoint(eRender, eConsole) }.is_ok_and(|d| device_id(&d) != self.id)
    }

    /// Сколько кадров ещё не сыграно. Ошибка — устройство пропало.
    pub fn padding(&self) -> Result<u32, String> {
        // SAFETY: чтение заполненности своего потока.
        unsafe { self.client.GetCurrentPadding().map_err(|e| e.to_string()) }
    }

    /// Пишет моно-блок во все каналы (не больше свободного места).
    pub fn write(&self, mono: &[f32]) -> Result<(), String> {
        let frames = mono.len() as u32;
        if frames == 0 {
            return Ok(());
        }
        let n = mono.len() * self.channels;
        // SAFETY: буфер WASAPI размером `frames` кадров пишется только между GetBuffer и ReleaseBuffer.
        unsafe {
            let data = self.writer.GetBuffer(frames).map_err(|e| e.to_string())?;
            // многоканальный выход: голос только в передние левый и правый, остальные каналы — тишина
            let at = |i: usize| if i % self.channels < 2 { mono[i / self.channels].clamp(-1.0, 1.0) } else { 0.0 };
            match self.kind {
                Kind::F32 => {
                    let out = std::slice::from_raw_parts_mut(data as *mut f32, n);
                    out.iter_mut().enumerate().for_each(|(i, o)| *o = at(i));
                }
                Kind::I16 => {
                    let out = std::slice::from_raw_parts_mut(data as *mut i16, n);
                    out.iter_mut().enumerate().for_each(|(i, o)| *o = (at(i) * 32767.0) as i16);
                }
                Kind::I32 => {
                    let out = std::slice::from_raw_parts_mut(data as *mut i32, n);
                    out.iter_mut().enumerate().for_each(|(i, o)| *o = (f64::from(at(i)) * 2_147_483_647.0) as i32);
                }
            }
            self.writer.ReleaseBuffer(frames, 0).map_err(|e| e.to_string())
        }
    }
}

impl Drop for Render {
    fn drop(&mut self) {
        // SAFETY: останавливаем запущенный поток перед освобождением интерфейсов.
        unsafe {
            let _ = self.client.Stop();
        }
    }
}
