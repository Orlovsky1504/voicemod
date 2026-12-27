/**
 * Что написать в баннере тестового режима. `lead` — начало фразы, `strong` — выделенная часть, `tail` — остаток.
 * `silent` — голос сейчас не слышен нигде. Раньше при выключенном микрофоне, тишине с него или выключенных эффектах
 * баннер всё равно писал, что «голос обрабатывается и слышен в прослушивании».
 */
export interface PreviewNote {
  silent: boolean;
  lead: string;
  strong: string;
  tail: string;
}

export function previewNote(s: {
  monitor: boolean;
  monitorFailed: boolean;
  recovering: boolean;
  muted: boolean;
  silentMic: boolean;
  bypass: boolean;
}): PreviewNote {
  const nothing = (why: string): PreviewNote => ({ silent: true, lead: "", strong: "сейчас голос не слышен нигде", tail: ` — ${why}.` });
  if (!s.monitor) return nothing("прослушивание выключено");
  if (s.monitorFailed) return nothing("прослушивание не открылось (причина — в панели «Студия»)");
  if (s.recovering) return nothing("устройство звука пропало, идёт восстановление");
  if (s.muted) return nothing("микрофон выключен кнопкой");
  if (s.silentMic) return nothing("с микрофона приходит полная тишина");
  return {
    silent: false,
    lead: s.bypass ? "эффекты выключены, в прослушивании ваш обычный голос — " : "голос обрабатывается и слышен только в прослушивании — ",
    strong: "используйте наушники",
    tail: ".",
  };
}
