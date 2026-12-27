// На какой системе открыта программа. Windows-приложение — всегда Windows, а HTML-версию открывают и в macOS, и в Linux:
// там не нужны VB-CABLE, VBCABLE_Setup_x64.exe и советы про Equalizer APO.

export type HostOs = "windows" | "mac" | "linux";

/** Неизвестная система считается Windows — это основная платформа программы. */
export function detectOs(userAgent: string): HostOs {
  const ua = String(userAgent ?? "");
  if (/Macintosh|Mac OS X/.test(ua)) return /iPhone|iPad|iPod/.test(ua) ? "windows" : "mac";
  if (/Linux|CrOS|X11/.test(ua) && !/Android/.test(ua)) return "linux";
  return "windows";
}

export function hostOs(): HostOs {
  return detectOs(typeof navigator === "undefined" ? "" : navigator.userAgent);
}

export interface CableGuide {
  /** Что установить. */
  name: string;
  /** Страница загрузки (пусто — готового установщика нет). */
  url: string;
  /** Что выбрать «виртуальным микрофоном» в программе (воспроизведение). */
  sink: string;
  /** Что выбрать микрофоном в Discord / OBS (запись). */
  mic: string;
}

const GUIDES: Record<HostOs, CableGuide> = {
  windows: { name: "VB-CABLE", url: "https://vb-audio.com/Cable/", sink: "CABLE Input", mic: "CABLE Output" },
  mac: { name: "BlackHole 2ch", url: "https://existential.audio/blackhole/", sink: "BlackHole 2ch", mic: "BlackHole 2ch" },
  linux: { name: "виртуальный кабель PipeWire / PulseAudio", url: "", sink: "Virtual Cable", mic: "Virtual Cable" },
};

export function cableGuide(os: HostOs = hostOs()): CableGuide {
  return GUIDES[os];
}

/** Как назвать систему в тексте («настройки звука Windows»): в macOS и Linux слово «Windows» было бы неправдой. */
export function osName(os: HostOs = hostOs()): string {
  return os === "windows" ? "Windows" : os === "mac" ? "macOS" : "Linux";
}
