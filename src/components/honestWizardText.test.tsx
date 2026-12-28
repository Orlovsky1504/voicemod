import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppPanel } from "./AppPanel";
import { VirtualMicWizard } from "./VirtualMicWizard";
import { VoicePanel } from "./VoicePanel";
import { DEFAULT_PARAMS } from "@/audio/presets";

const noop = () => {};
const plan = {
  state: "ready" as const,
  sink: { deviceId: "cin", label: "CABLE Input" } as MediaDeviceInfo,
  source: { deviceId: "cout", label: "CABLE Output" } as MediaDeviceInfo,
  micForApps: "CABLE Output",
};
const wizard = (over: Partial<Parameters<typeof VirtualMicWizard>[0]>) =>
  renderToStaticMarkup(
    <VirtualMicWizard scanning={false} scanError="" plan={plan} running muted={false} bypass={false} busy={false} startError=""
      onRescan={noop} onStart={noop} onStop={noop} onClose={noop} {...over} />
  );

describe("мастер не противоречит сам себе", () => {
  const promise = "получают вас с выбранным голосом";
  it("в эфире обещает выбранный голос", () => expect(wizard({})).toContain(promise));
  it.each([{ muted: true }, { bypass: true }, { silent: true }, { recovering: true }])("не обещает его при %o", (over) =>
    expect(wizard(over)).not.toContain(promise));
  it("с «Оригиналом» говорит, что голос идёт без эффектов", () => {
    const html = wizard({ noEffects: true });
    expect(html).toContain("без эффектов");
    expect(html).not.toContain(promise);
  });
  it("после остановки не пишет, что голос уже идёт в кабель", () => {
    expect(wizard({ running: false, strict: false })).not.toContain("Голос уже идёт");
  });
});

describe("раздел «Голос» и «Программа»", () => {
  it("при выключенном микрофоне не говорит, что обычный голос слышен", () => {
    const html = renderToStaticMarkup(
      <VoicePanel params={DEFAULT_PARAMS} setParams={noop} presetId="original" onPreset={noop} onReset={noop} bypass muted running />
    );
    expect(html).toContain("сейчас идёт тишина");
    expect(html).not.toContain("сейчас идёт ваш обычный голос");
  });
  it("не обещает трей, когда крестик закрывает программу", () => {
    const html = renderToStaticMarkup(
      <AppPanel info={null} autostart={false} onAutostart={noop} autostartBusy={false} error="" autoStartVoice={false} setAutoStartVoice={noop}
        closeToTray={false} hidesToTray={false} setCloseToTray={noop} running portable={false} onHide={noop} onQuit={noop} />
    );
    expect(html).toContain("крестик закрывает программу");
    expect(html).not.toContain("крестик сворачивает программу в трей");
  });
});
