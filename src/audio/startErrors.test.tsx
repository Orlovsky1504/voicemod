import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { devicesUnchecked, micNotFoundMessage, unsupportedReason } from "./startErrors";
import { LivePanel } from "@/components/LivePanel";

describe("ошибки запуска говорят только то, что известно", () => {
  it("без единого микрофона не упоминается «выбранный»", () => {
    expect(micNotFoundMessage(0)).not.toContain("Выбранный");
    expect(micNotFoundMessage(2)).toContain("Выбранный");
  });
  it("по http:// виноват адрес, а не браузер", () => {
    const env = { hasMedia: false, hasWorklet: false };
    expect(unsupportedReason({ ...env, secure: false })).toContain("http://");
    expect(unsupportedReason({ ...env, secure: true })).toContain("Chrome");
    expect(unsupportedReason({ secure: false, hasMedia: true, hasWorklet: true })).toBe("");
  });
  it("без названий устройства не проверены", () => {
    expect(devicesUnchecked([{ label: "" }])).toBe(true);
    expect(devicesUnchecked([{ label: "Mic" }])).toBe(false);
  });
  it("панель «Студия» не пишет «готово к запуску», когда запуск невозможен", () => {
    const zero = () => 0;
    const html = renderToStaticMarkup(
      <LivePanel running={false} unsupported bypass={false} muted={false} getSpectrum={() => null} getIn={zero} getOut={zero}
        sampleRateKHz={48} getLatency={() => null} externalCount={0} noiseOn={false} />,
    );
    expect(html).not.toContain("готово к запуску");
    expect(html).toContain("запуск недоступен");
  });
});
