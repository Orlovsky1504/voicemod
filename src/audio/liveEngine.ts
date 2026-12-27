// Мост к «прямому» звуковому тракту Windows-приложения (src-tauri/src/live.rs): микрофон → обработка → кабель
// целиком в Rust, без Web Audio. Страница только управляет им и показывает уровни.
import { Channel, invoke } from "@tauri-apps/api/core";
import { errorText, isDesktop } from "@/utils/desktop";
import { toSamples } from "@/utils/nativeMic";
import type { VoiceParams } from "./presets";
import type { ClickGateSettings } from "./clickProfile";

export interface LiveConfig {
  input: string;
  output: string;
  post: string;
  strict: boolean;
  preview: boolean;
  /** Голос идёт в обычное устройство вывода, а не в кабель (подсказка значка в трее). */
  speakers: boolean;
  /** JSON с тем, что странице нужно восстановить после перезагрузки интерфейса. */
  meta: string;
}

export interface LiveControls {
  params: VoiceParams;
  inputGainDb: number;
  bypass: boolean;
  muted: boolean;
  monitor: boolean;
  monitorDevice: string;
  monitorPost: boolean;
  gate: ClickGateSettings;
}

export interface LiveStats {
  running: boolean;
  recovering: boolean;
  error: string;
  sampleRate: number;
  inputDevice: string;
  outputDevice: string;
  /** Пока окно было выгружено, оболочка перешла на новое устройство «по умолчанию». */
  inputFollowed?: boolean;
  outputFollowed?: boolean;
  lowLatency: boolean;
  captureMs: number;
  renderMs: number;
  pitchMs: number;
  gateMs: number;
  underruns: number;
  gateClicks: number;
  monitorError: string;
  postActive: boolean;
  postError: string;
}

export interface LiveState extends LiveStats {
  input: number;
  output: number;
  post: number;
  spectrum: number[] | null;
  config: LiveConfig;
}

export const liveStart = async (config: LiveConfig, controls: LiveControls): Promise<LiveStats> => {
  try {
    return await invoke<LiveStats>("engine_start", { config, controls });
  } catch (e) {
    throw new Error(errorText(e));
  }
};
export const liveStop = () => invoke<void>("engine_stop").catch(() => undefined);
/** Настройки изменились при остановленном прямом тракте: запуск из трея должна выполнить страница с актуальными. */
export const liveForget = async () => {
  if (isDesktop()) await invoke<void>("engine_forget").catch(() => undefined);
};
export const liveUpdate = (controls: LiveControls) => invoke<void>("engine_update", { controls }).catch(() => undefined);
export const liveSetMeta = (meta: string) => invoke<void>("engine_set_meta", { meta }).catch(() => undefined);

export async function liveState(spectrum = false): Promise<LiveState | null> {
  if (!isDesktop()) return null;
  try {
    const r = await invoke<LiveState | null>("engine_state", { spectrum });
    return r && typeof r === "object" ? r : null;
  } catch {
    return null;
  }
}

/** Блоки микрофона из работающего тракта (запись образцов щелчков). */
export async function liveTap(onChunk: (c: Float32Array) => void): Promise<{ sampleRate: number; close: () => void }> {
  const channel = new Channel<unknown>();
  channel.onmessage = (data) => {
    const s = toSamples(data);
    if (s) onChunk(s);
  };
  const sampleRate = await invoke<number>("engine_tap_start", { onData: channel });
  return {
    sampleRate,
    close: () => {
      channel.onmessage = () => undefined;
      void invoke("engine_tap_stop").catch(() => undefined);
    },
  };
}
