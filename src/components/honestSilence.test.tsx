import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppPanel } from "./AppPanel";
import { VirtualMicWizard } from "./VirtualMicWizard";

const noop = () => undefined;

describe("тишина с микрофона не выдаётся за работающий голос", () => {
  it("раздел «Программа»", () => {
    const html = renderToStaticMarkup(
      <AppPanel info={null} autostart={false} onAutostart={noop} autostartBusy={false} error="" autoStartVoice={false}
        setAutoStartVoice={noop} closeToTray setCloseToTray={noop} running silent portable={false} onHide={noop} onQuit={noop} />,
    );
    expect(html).toContain("тишина с микрофона");
    expect(html).not.toContain("голос работает");
  });

  it("мастер виртуального микрофона", () => {
    const sink = { deviceId: "cin", label: "CABLE Input (VB-Audio Virtual Cable)" };
    const html = renderToStaticMarkup(
      <VirtualMicWizard scanning={false} scanError="" plan={{ state: "ready", sink, source: undefined, micForApps: "CABLE Output" }}
        running silent busy={false} startError="" onRescan={noop} onStart={noop} onStop={noop} onClose={noop} />,
    );
    expect(html).toContain("Голос запущен, но есть нюанс");
    expect(html).toContain("полная тишина");
  });
});
