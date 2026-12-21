// Захват микрофона средствами Windows-оболочки (WASAPI, обычный не-raw режим).
//
// Почему не getUserMedia. WebView2/Chromium открывает микрофон в «raw»-режиме Windows (AUDCLNT_STREAMOPTIONS_RAW),
// а он обходит все системные обработчики звука — в том числе Equalizer APO. Поэтому через getUserMedia голос приходит
// без эквалайзера и в VB-CABLE уходит «сырым». Оболочка читает микрофон сама, как обычная программа, — APO применяются.
// В браузере (не в Windows-приложении) эти функции недоступны и возвращают безопасные значения по умолчанию.

import { Channel, invoke } from "@tauri-apps/api/core";
import { errorText, isDesktop } from "./desktop";

export interface NativeMicInfo {
  /** Название устройства, которое открыла Windows. */
  device: string;
  sampleRate: number;
  channels: number;
}

/** Из того, что пришло по IPC-каналу, делает блок сэмплов (моно, f32). */
export function toSamples(data: unknown): Float32Array | null {
  let buf: ArrayBuffer | null = null;
  if (data instanceof ArrayBuffer) buf = data;
  else if (ArrayBuffer.isView(data)) buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  else if (Array.isArray(data)) buf = Uint8Array.from(data as number[]).buffer;
  if (!buf || buf.byteLength < 4) return null;
  return new Float32Array(buf, 0, Math.floor(buf.byteLength / 4));
}

/**
 * Канал текущего захвата. Tauri хранит колбэк канала в `window` до явной очистки, а колбэк тянет за собой замыкание
 * (узел AudioWorklet и весь граф старого AudioContext). Без очистки каждый перезапуск голоса оставлял бы граф в памяти.
 */
let activeChannel: Channel<unknown> | null = null;

/** Отключает канал: больше никаких сообщений, колбэк снят с `window`, замыкание отпущено. */
function releaseChannel(ch: Channel<unknown> | null) {
  if (!ch) return;
  try {
    ch.onmessage = () => undefined;
  } catch {
    /* ignore */
  }
  try {
    (ch as unknown as { cleanupCallback?: () => void }).cleanupCallback?.();
  } catch {
    /* уже снят (Rust закрыл канал сам) */
  }
  if (activeChannel === ch) activeChannel = null;
}

/** Есть ли в этой сборке захват через Windows (только Windows-приложение). */
export async function nativeMicAvailable(): Promise<boolean> {
  if (!isDesktop()) return false;
  try {
    return (await invoke<boolean>("native_mic_available")) === true;
  } catch {
    return false;
  }
}

/**
 * Запускает захват. `label` — название микрофона из браузера (пусто — микрофон по умолчанию).
 * Блоки сэмплов приходят в `onChunk` примерно каждые 10 мс.
 */
export async function startNativeMic(label: string, onChunk: (samples: Float32Array) => void): Promise<NativeMicInfo> {
  if (!isDesktop()) throw new Error("Захват через Windows доступен только в Windows-приложении.");
  releaseChannel(activeChannel); // прежний захват (если остался) больше не нужен
  const channel = new Channel<unknown>();
  activeChannel = channel;
  channel.onmessage = (data) => {
    const s = toSamples(data);
    if (s) onChunk(s);
  };
  try {
    const r = await invoke<Partial<NativeMicInfo>>("native_mic_start", { label, onData: channel });
    const sampleRate = Number(r?.sampleRate);
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 384000) throw new Error("Windows вернула неверную частоту дискретизации.");
    return { device: String(r?.device ?? ""), sampleRate, channels: Number(r?.channels) || 1 };
  } catch (e) {
    releaseChannel(channel);
    throw new Error(errorText(e));
  }
}

export async function stopNativeMic(): Promise<void> {
  if (!isDesktop()) return;
  try {
    await invoke("native_mic_stop");
  } catch {
    /* уже остановлено */
  } finally {
    releaseChannel(activeChannel);
  }
}
