import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LivePanel } from "./LivePanel";

const base = {
  running: false, bypass: false, muted: false, getSpectrum: () => null, getIn: () => 0, getOut: () => 0,
  sampleRateKHz: 48, getLatency: () => null, externalCount: 0, noiseOn: false,
};

describe("панель «Студия»: состояние соответствует происходящему", () => {
  it("во время запуска — не «остановлено» и не «готово к запуску»", () => {
    const html = renderToStaticMarkup(<LivePanel {...base} busy />);
    expect(html).toContain("Запуск…");
    expect(html).not.toContain("Остановлено");
    expect(html).not.toContain("готово к запуску");
    expect(renderToStaticMarkup(<LivePanel {...base} />)).toContain("готово к запуску");
  });

  it("голос с запасного микрофона не выдаётся за обычный эфир", () => {
    expect(renderToStaticMarkup(<LivePanel {...base} running backupMic />)).toContain("Эфир с запасного микрофона");
    expect(renderToStaticMarkup(<LivePanel {...base} running />)).not.toContain("запасного");
  });
});
