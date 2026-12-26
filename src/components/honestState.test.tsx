import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SignalChain } from "./SignalChain";
import { AppPanel } from "./AppPanel";

const noop = () => {};
const chain = { running: true, bypass: false, micLabel: "Mic", appMicLabel: "CABLE Output", pre: [], post: [], onOpenExternal: noop };

describe("схема тракта не выдаёт желаемое за действительное", () => {
  it("тест без прослушивания: наушники не упоминаются как работающие", () => {
    const html = renderToStaticMarkup(<SignalChain {...chain} preview previewSilent />);
    expect(html).toContain("голос не слышен");
    expect(html).not.toContain("только прослушивание");
  });

  it("Equalizer APO при raw-захвате помечен как обходимый, отдельная программа — нет", () => {
    const pre = [{ id: "apo" as const, stage: "pre" as const, auto: false }, { id: "nvidia" as const, stage: "pre" as const, auto: true }];
    const html = renderToStaticMarkup(<SignalChain {...chain} pre={pre} rawCapture />);
    expect(html.match(/>может обходиться \(raw\)</g)).toHaveLength(1);
    expect(html).toContain("найдено автоматически");
    expect(renderToStaticMarkup(<SignalChain {...chain} pre={pre} />)).not.toContain("может обходиться");
  });
});

describe("раздел «Программа»", () => {
  const app = {
    info: null, autostart: false, onAutostart: noop, autostartBusy: false, error: "", autoStartVoice: false,
    setAutoStartVoice: noop, closeToTray: true, setCloseToTray: noop, running: true, portable: false, onHide: noop, onQuit: noop,
  };
  it("вывод в динамики и выключенные эффекты — не «голос работает»", () => {
    expect(renderToStaticMarkup(<AppPanel {...app} speakers />)).toContain("в динамики, не в кабель");
    expect(renderToStaticMarkup(<AppPanel {...app} bypass />)).toContain("эффекты выключены");
    expect(renderToStaticMarkup(<AppPanel {...app} />)).toContain("голос работает");
  });
});

describe("раздел «Программа»: автозапуск", () => {
  const app = {
    autostart: true, onAutostart: noop, autostartBusy: false, error: "", autoStartVoice: true,
    setAutoStartVoice: noop, closeToTray: true, setCloseToTray: noop, running: false, portable: true, onHide: noop, onQuit: noop,
  };
  const info = { autostart: true, autostartSupported: true, closeToTray: true, trayAvailable: true, minimizedLaunch: false };

  it("в автозагрузке другая копия — об этом сказано", () => {
    const html = renderToStaticMarkup(<AppPanel {...app} info={{ ...info, autostartOther: "C:/Apps/voicemod-studio.exe" }} />);
    expect(html).toContain("другая копия");
    expect(html).toContain("C:/Apps/voicemod-studio.exe");
    expect(renderToStaticMarkup(<AppPanel {...app} info={info} />)).not.toContain("другая копия");
  });

  it("без строгого режима кабель не обещается", () => {
    const html = renderToStaticMarkup(<AppPanel {...app} info={info} virtualOnly={false} />);
    expect(html).toContain("в выбранное устройство вывода");
  });
});
