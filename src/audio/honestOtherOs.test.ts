import { afterEach, describe, expect, it, vi } from "vitest";
import { describeChain } from "./clickProfile";
import { getProcessor, processingVerdict, processingWarnings } from "./external";
import { describeLatency } from "./latency";
import { virtualMicMessage } from "./virtualMic";

// HTML-версию открывают и в macOS, и в Linux: там нет ни VB-CABLE, ни «CABLE Output», ни настроек Windows

const UA = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140",
  linux: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140",
};
const WINDOWS_ONLY = /Windows|CABLE (Input|Output)|VB-CABLE|APO/;

const texts = () => [
  getProcessor("driver").name,
  getProcessor("driver").hint,
  processingVerdict(-20, -Infinity).text,
  processingVerdict(-20, -30).text,
  ...processingWarnings([{ id: "driver", stage: "pre" }], { micGainDb: 12, clickGate: true }),
  virtualMicMessage("loop"),
  virtualMicMessage("speaker"),
  describeChain("browser|"),
  describeLatency({ total: 10, parts: { capture: 10, queue: 0, pitch: 0, gate: 0, base: 0, output: 0 }, outputKnown: false, underruns: 0 }),
];

afterEach(() => vi.unstubAllGlobals());

describe("тексты вне Windows", () => {
  for (const [os, userAgent] of Object.entries(UA)) {
    it(`${os}: не упоминают Windows и CABLE`, () => {
      vi.stubGlobal("navigator", { userAgent });
      for (const t of texts()) expect(t).not.toMatch(WINDOWS_ONLY);
    });
  }

  it("в Windows всё по-прежнему называется своими именами", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140" });
    expect(getProcessor("driver").name).toBe("Эффекты драйвера / Windows");
    expect(processingVerdict(-20, -Infinity).text).toContain("CABLE Input ⇒ CABLE Output");
    expect(virtualMicMessage("loop")).toContain("CABLE Output");
  });
});
