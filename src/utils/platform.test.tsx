import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { cableGuide, detectOs } from "./platform";
import { VirtualMicError } from "@/audio/virtualMic";
import { VirtualMicWizard } from "@/components/VirtualMicWizard";
import { SignalChain } from "@/components/SignalChain";
import { HelpPanel } from "@/components/HelpPanel";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0 Safari/537.36";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36";
const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36";

const wizard = () =>
  renderToStaticMarkup(
    <VirtualMicWizard scanning={false} scanError="" plan={{ state: "missing" }} running={false} busy={false} startError="" onRescan={() => {}} onStart={() => {}} onStop={() => {}} onClose={() => {}} />
  );
const chain = () => renderToStaticMarkup(<SignalChain running={false} bypass={false} micLabel="Mic" appMicLabel="" pre={[]} post={[]} cableMissing onOpenExternal={() => {}} />);

describe("система пользователя", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("определяется по user agent", () => {
    expect(detectOs(MAC)).toBe("mac");
    expect(detectOs(LINUX)).toBe("linux");
    expect(detectOs(WIN)).toBe("windows");
    expect(detectOs("")).toBe("windows");
    expect(cableGuide("mac").mic).toBe("BlackHole 2ch");
  });

  it("на macOS не просят запускать .exe и ставить VB-CABLE", () => {
    vi.stubGlobal("navigator", { userAgent: MAC });
    const text = wizard() + chain() + new VirtualMicError("no-virtual").message + new VirtualMicError("not-selected").message;
    expect(text).toContain("BlackHole");
    expect(text).not.toContain("VB-CABLE");
    expect(text).not.toContain(".exe");
    expect(text).not.toContain("CABLE Input");
    expect(renderToStaticMarkup(<HelpPanel />)).not.toContain("Equalizer APO на микрофоне");
  });

  it("на Linux не обещают готовый установщик", () => {
    vi.stubGlobal("navigator", { userAgent: LINUX });
    const text = wizard() + chain();
    expect(text).toContain("Virtual Cable");
    expect(text).toContain("не проверялась");
    expect(text).not.toContain(".exe");
  });

  it("на Windows всё по-прежнему", () => {
    vi.stubGlobal("navigator", { userAgent: WIN });
    expect(wizard()).toContain("VBCABLE_Setup_x64.exe");
    expect(chain()).toContain("установите VB-CABLE");
    expect(new VirtualMicError("not-selected").message).toContain("CABLE Input");
  });
});
