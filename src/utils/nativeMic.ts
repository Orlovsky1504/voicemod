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
  const channel = new Channel<unknown>();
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
    throw new Error(errorText(e));
  }
}

export async function stopNativeMic(): Promise<void> {
  if (!isDesktop()) return;
  try {
    await invoke("native_mic_stop");
  } catch {
    /* уже остановлено */
  }
}
