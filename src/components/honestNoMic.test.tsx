import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { micNotFoundMessage, newMicAppeared } from "@/audio/startErrors";
import { physicalInputs, planVirtualMicSetup } from "@/audio/virtualMic";
import { LivePanel } from "./LivePanel";
import { VirtualMicWizard } from "./VirtualMicWizard";

const d = (deviceId: string, label: string) => ({ deviceId, label });
const cableOut = d("cabo", "CABLE Output (VB-Audio Virtual Cable)");
const zero = () => 0;

describe("без микрофона приложение не говорит, что всё в порядке", () => {
  it("один CABLE Output — это не микрофон, и «выбранный» не упоминается", () => {
    expect(micNotFoundMessage(physicalInputs([cableOut]).length)).not.toContain("Выбранный");
  });

  it("новым считается только микрофон, которого при ошибке не было", () => {
    expect(newMicAppeared([], [])).toBe(false);
    expect(newMicAppeared(["a"], [{ deviceId: "a" }])).toBe(false);
    expect(newMicAppeared([], [{ deviceId: "a" }])).toBe(true);
  });

  it("«Студия» не пишет «готово к запуску»", () => {
    const html = renderToStaticMarkup(
      <LivePanel running={false} noMicrophone bypass={false} muted={false} getSpectrum={() => null} getIn={zero} getOut={zero}
        sampleRateKHz={48} getLatency={() => null} externalCount={0} noiseOn={false} />,
    );
    expect(html).not.toContain("готово к запуску");
    expect(html).toContain("микрофон не найден");
  });

  it("мастер после неудачной проверки не предлагает «Запустить»", () => {
    const plan = planVirtualMicSetup([d("cab", "CABLE Input (VB-Audio Virtual Cable)")], [cableOut]);
    const noop = () => {};
    const html = renderToStaticMarkup(
      <VirtualMicWizard scanning={false} scanError="Микрофон не найден" plan={plan} running={false} busy={false} startError=""
        onRescan={noop} onStart={noop} onStop={noop} onClose={noop} />,
    );
    expect(html).not.toContain("Виртуальный кабель найден");
    expect(html).not.toContain(">Запустить<");
    expect(html).toContain("Проверить ещё раз");
  });
});
