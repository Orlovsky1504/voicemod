// Загрузка кода AudioWorklet из строки (сборка — один HTML-файл, отдельных .js рядом нет).
//
// Обычно модуль отдаётся через Blob URL. Но у страницы, открытой файлом (`Voicemod-Studio.html` из релиза), источник
// «пустой»: Chrome / Edge отказываются загружать `blob:null/…` — и голос не запускался вовсе. `data:` URL грузится и там.
// Политика CSP из tauri.conf.json `data:` не разрешает: в Windows-приложении остаётся только Blob URL.

/** Добавить модуль в `ctx.audioWorklet`. Ошибка — та, что дал основной способ. */
export async function addWorkletModule(ctx: BaseAudioContext, ...sources: string[]): Promise<void> {
  const code = sources.join("\n");
  const viaBlob = async () => {
    const url = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  const viaData = () => ctx.audioWorklet.addModule(`data:application/javascript;charset=utf-8,${encodeURIComponent(code)}`);
  const fromFile = typeof location !== "undefined" && location.protocol === "file:";
  const [first, second] = fromFile ? [viaData, viaBlob] : [viaBlob, viaData];
  try {
    await first();
  } catch (e) {
    await second().catch(() => {
      throw e;
    });
  }
}
