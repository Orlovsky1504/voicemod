import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SignalChain } from "./SignalChain";
import { AppPanel } from "./AppPanel";

const noop = () => {};

describe("запасной микрофон не выдаётся за выбранный", () => {
  it("схема тракта подписывает источник", () => {
    const html = renderToStaticMarkup(<SignalChain running bypass={false} micLabel="Микрофон" appMicLabel="CABLE Output" pre={[]} post={[]} onOpenExternal={noop} backupMic />);
    expect(html).toContain("запасной микрофон");
  });
  it("раздел «Программа» не пишет «голос работает»", () => {
    const html = renderToStaticMarkup(
      <AppPanel info={null} autostart={false} onAutostart={noop} autostartBusy={false} error="" autoStartVoice={false} setAutoStartVoice={noop}
        closeToTray setCloseToTray={noop} running portable={false} backupMic onHide={noop} onQuit={noop} />,
    );
    expect(html).toContain("запасной микрофон");
    expect(html).not.toContain("голос работает<");
  });
});
