import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_PARAMS, PRESETS, airNoiseOn } from "./presets";
import { SignalChain } from "@/components/SignalChain";
import { LivePanel } from "@/components/LivePanel";

const noop = () => undefined;
const of = (id: string) => ({ ...DEFAULT_PARAMS, ...PRESETS.find((p) => p.id === id)!.params });

describe("шум эфира не выдаётся за тишину", () => {
  it("идёт у «Рации» и «415 база», но не при выключенных эффектах и не у «Оригинала»", () => {
    expect(airNoiseOn(of("radio"), false)).toBe(true);
    expect(airNoiseOn(of("meme415"), false)).toBe(true);
    expect(airNoiseOn(of("meme415"), true)).toBe(false);
    expect(airNoiseOn(of("original"), false)).toBe(false);
  });

  const chain = (airNoise: boolean, muted = false) =>
    renderToStaticMarkup(
      <SignalChain running bypass={false} muted={muted} silent airNoise={airNoise} micLabel="Микрофон" appMicLabel="CABLE Output" routeKind="virtual" pre={[]} post={[]} onOpenExternal={noop} />,
    );

  it("схема тракта: при молчащем микрофоне слышен шум, при выключенном — действительно тишина", () => {
    expect(chain(true)).toContain("слышат только шум эфира");
    expect(chain(true)).not.toContain("получают тишину");
    expect(chain(false)).toContain("получают тишину");
    expect(chain(true, true)).toContain("получают тишину");
  });

  it("панель «Студия» объясняет, почему шкала выхода не на нуле", () => {
    const html = renderToStaticMarkup(
      <LivePanel running silent airNoise bypass={false} muted={false} getSpectrum={() => null} getIn={() => 0} getOut={() => 0} sampleRateKHz={48} getLatency={() => null} externalCount={0} noiseOn={false} />,
    );
    expect(html).toContain("«Шум эфира»");
  });
});
