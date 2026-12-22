import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { voiceIsLive, wizardActionOnCableReady } from "./wizardFlow";
import { VirtualMicWizard } from "@/components/VirtualMicWizard";
import { planVirtualMicSetup } from "./virtualMic";

const idle = { running: false, preview: false, busy: false };

describe("мастер виртуального микрофона: что делать, когда кабель найден", () => {
  it("голос не запущен — запустить", () => {
    expect(wizardActionOnCableReady(idle)).toBe("start");
  });
  it("идёт тест без кабеля — перевести на кабель (раньше не делалось ничего)", () => {
    expect(wizardActionOnCableReady({ running: true, preview: true, busy: false })).toBe("leave-preview");
  });
  it("уже идёт через кабель — не трогать", () => {
    expect(wizardActionOnCableReady({ running: true, preview: false, busy: false })).toBe("none");
  });
  it("идёт запуск — не мешать", () => {
    expect(wizardActionOnCableReady({ running: false, preview: false, busy: true })).toBe("none");
    expect(wizardActionOnCableReady({ running: true, preview: true, busy: true })).toBe("none");
  });
});

describe("мастер не врёт про тестовый режим", () => {
  const plan = planVirtualMicSetup(
    [{ deviceId: "c", label: "CABLE Input (VB-Audio Virtual Cable)" }],
    [{ deviceId: "co", label: "CABLE Output (VB-Audio Virtual Cable)" }]
  );
  const noop = () => {};
  const render = (running: boolean) =>
    renderToStaticMarkup(
      createElement(VirtualMicWizard, { scanning: false, scanError: "", plan, running, busy: false, startError: "", onRescan: noop, onStart: noop, onStop: noop, onClose: noop })
    );

  it("тест без кабеля — не «голос идёт в виртуальный микрофон»", () => {
    const running = true;
    const preview = true;
    const html = render(voiceIsLive({ running, preview }));
    expect(html).not.toContain("Голос обрабатывается и идёт в виртуальный микрофон");
    expect(html).toContain("Запустить");
  });
  it("обычный запуск — «идёт в виртуальный микрофон»", () => {
    const html = render(voiceIsLive({ running: true, preview: false }));
    expect(html).toContain("Голос обрабатывается и идёт в виртуальный микрофон");
  });
});
