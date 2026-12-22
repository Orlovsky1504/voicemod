import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RoutePanel } from "./RoutePanel";
import { decideNoiseSuppression } from "@/audio/external";
import type { RouteKind } from "@/audio/routeKind";

const noop = () => {};
const base = {
  running: false,
  mics: [] as MediaDeviceInfo[],
  outputs: [] as MediaDeviceInfo[],
  inputId: "",
  setInputId: noop,
  outputId: "",
  setOutputId: noop,
  virtualOnly: true,
  setVirtualOnly: noop,
  monitor: false,
  setMonitor: noop,
  monitorId: "",
  setMonitorId: noop,
  monitorWarn: "",
  inputGain: 0,
  setInputGain: noop,
  setNoiseSuppression: noop,
  micProcessing: {},
  nativeAvail: true,
  nativeCapture: true,
  setNativeCapture: noop,
  captureMode: null as "native" | "browser" | null,
  captureNote: "",
  nativeDevice: "",
  sinkLabel: "",
  routeKind: null as RouteKind,
  onOpenExternal: noop,
  onCreateVirtualMic: noop,
};

const WARN = "при нём микрофон читается напрямую";

describe("вкладка «Маршрут»: предупреждение о шумоподавлении браузера", () => {
  it("шумодав включён и реально применяется — предупреждаем: Equalizer APO будет обойдён", () => {
    const noise = decideNoiseSuppression(true, []);
    expect(noise.effective).toBe(true);
    const html = renderToStaticMarkup(<RoutePanel {...base} noiseSuppression noise={noise} />);
    expect(html).toContain(WARN);
  });

  it("шумодав включён, но его гасит NVIDIA Broadcast — захват идёт через Windows, предупреждать нельзя", () => {
    const noise = decideNoiseSuppression(true, [{ id: "nvidia", stage: "pre" }]);
    expect(noise.effective).toBe(false);
    expect(noise.suppressedByExternal).toBe(true);
    const html = renderToStaticMarkup(<RoutePanel {...base} noiseSuppression noise={noise} />);
    expect(html).not.toContain(WARN);
  });

  it("шумодав выключен — предупреждения нет", () => {
    const noise = decideNoiseSuppression(false, []);
    const html = renderToStaticMarkup(<RoutePanel {...base} noiseSuppression={false} noise={noise} />);
    expect(html).not.toContain(WARN);
  });
});
