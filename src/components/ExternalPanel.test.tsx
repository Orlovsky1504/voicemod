import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ExternalPanel } from "./ExternalPanel";
import { RoutePanel } from "./RoutePanel";
import { decideNoiseSuppression } from "@/audio/external";

const noop = () => {};
const noise = decideNoiseSuppression(false, []);
const dev = (kind: MediaDeviceKind, deviceId: string, label: string) => ({ kind, deviceId, label, groupId: "g" }) as MediaDeviceInfo;

describe("«Проверка результата»: выбранное устройство отключено", () => {
  const panel = (inputs: MediaDeviceInfo[]) =>
    renderToStaticMarkup(
      <ExternalPanel
        manual={[]} setManual={noop} merged={[]} noise={noise} warnings={[]} running={false}
        inputs={inputs} postOn setPostOn={noop} postId="gone" setPostId={noop} monitorPost={false} setMonitorPost={noop}
        getLevels={() => ({ input: 0, output: 0, post: 0 })} isPostActive={() => false} getPostError={() => ""} openHelp={noop}
      />,
    );

  it("список говорит, что его нет, а не показывает пустой выбор", () => {
    expect(panel([dev("audioinput", "mic", "Микрофон")])).toContain("Выбранное устройство не подключено");
  });
  it("без названий устройств (нет разрешения) об отключении не судим", () => {
    expect(panel([dev("audioinput", "", "")])).not.toContain("Выбранное устройство не подключено");
  });
});

describe("«Прослушивание»: системные псевдонимы", () => {
  it("одни и те же наушники не перечислены трижды", () => {
    const outputs = [
      dev("audiooutput", "default", "Default - Наушники"),
      dev("audiooutput", "communications", "Communications - Наушники"),
      dev("audiooutput", "hp", "Наушники"),
    ];
    const html = renderToStaticMarkup(
      <RoutePanel
        running={false} mics={[]} outputs={outputs} inputId="" setInputId={noop} outputId="" setOutputId={noop}
        virtualOnly setVirtualOnly={noop} monitor setMonitor={noop} monitorId="" setMonitorId={noop} monitorWarn=""
        inputGain={0} setInputGain={noop} noiseSuppression={false} setNoiseSuppression={noop} noise={noise}
        micProcessing={{}} nativeAvail={false} nativeCapture setNativeCapture={noop} captureMode={null} captureNote=""
        nativeDevice="" sinkLabel="" routeKind={null} onOpenExternal={noop} onCreateVirtualMic={noop}
      />,
    );
    expect(html).toContain("Монитор: по умолчанию — Наушники");
    // по одному разу в списке вывода и в списке прослушивания
    expect(html.match(/>Наушники<\/option>/g)).toHaveLength(2);
  });
});
