import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SignalChain } from "./SignalChain";
import { RoutePanel } from "./RoutePanel";
import { LivePanel } from "./LivePanel";

const noop = () => undefined;
const cable = { deviceId: "cin", kind: "audiooutput", label: "CABLE Input (VB-Audio Virtual Cable)", groupId: "g" } as MediaDeviceInfo;

const chain = (silent: boolean) =>
  renderToStaticMarkup(
    <SignalChain running bypass={false} micLabel="Микрофон" appMicLabel="CABLE Output" routeKind="virtual" pre={[]} post={[]} silent={silent} onOpenExternal={noop} />,
  );

const route = (silent: boolean) =>
  renderToStaticMarkup(
    <RoutePanel running mics={[]} outputs={[cable]} inputId="" setInputId={noop} outputId="cin" setOutputId={noop} virtualOnly setVirtualOnly={noop}
      monitor={false} setMonitor={noop} monitorId="" setMonitorId={noop} monitorWarn="" inputGain={0} setInputGain={noop} noiseSuppression={false}
      setNoiseSuppression={noop} noise={{ effective: false, suppressedByExternal: false, by: [] }} micProcessing={{}} nativeAvail={false}
      nativeCapture setNativeCapture={noop} captureMode="browser" captureNote="" nativeDevice="" sinkLabel={cable.label} routeKind="virtual"
      silent={silent} onOpenExternal={noop} onCreateVirtualMic={noop} />,
  );

describe("тишина с микрофона видна везде, где показан эфир", () => {
  it("схема тракта", () => {
    expect(chain(true)).toContain("тишина с микрофона");
    expect(chain(true)).toContain("получают тишину");
    expect(chain(true)).not.toContain("text-emerald-400");
    expect(chain(false)).not.toContain("тишина");
  });

  it("раздел «Маршрут»", () => {
    expect(route(true)).toContain("тишина с микрофона");
    expect(route(true)).not.toContain("голос идёт в кабель");
    expect(route(false)).toContain("голос идёт в кабель");
  });

  it("панель «Студия»", () => {
    const html = renderToStaticMarkup(
      <LivePanel running silent bypass={false} muted={false} getSpectrum={() => null} getIn={() => 0} getOut={() => 0} sampleRateKHz={48}
        getLatency={() => null} externalCount={0} noiseOn={false} />,
    );
    expect(html).toContain("Тишина с микрофона");
  });
});
