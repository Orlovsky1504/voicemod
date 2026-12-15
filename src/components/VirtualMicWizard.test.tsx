import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { VirtualMicWizard } from "./VirtualMicWizard";
import { planVirtualMicSetup } from "@/audio/virtualMic";

const d = (deviceId: string, label: string) => ({ deviceId, label });
const noop = () => {};
const base = { scanning: false, scanError: "", running: false, busy: false, startError: "", onRescan: noop, onStart: noop, onStop: noop, onClose: noop };

describe("мастер «Создать виртуальный микрофон»: интерфейс", () => {
  it("кабель не найден — инструкция по установке VB-CABLE и повторная проверка", () => {
    const html = renderToStaticMarkup(<VirtualMicWizard {...base} plan={planVirtualMicSetup([d("spk", "Динамики")], [d("mic", "Микрофон")])} />);
    expect(html).toContain("Виртуальный кабель не найден");
    expect(html).toContain("vb-audio.com/Cable");
    expect(html).toContain("Проверить ещё раз");
  });

  it("кабель найден — показывает, какой микрофон выбрать в Discord, и кнопку «Запустить»", () => {
    const plan = planVirtualMicSetup([d("c", "CABLE Input (VB-Audio Virtual Cable)")], [d("co", "CABLE Output (VB-Audio Virtual Cable)")]);
    const html = renderToStaticMarkup(<VirtualMicWizard {...base} plan={plan} />);
    expect(html).toContain("Виртуальный кабель найден");
    expect(html).toContain("CABLE Output (VB-Audio Virtual Cable)");
    expect(html).toContain("Запустить");
  });

  it("голос идёт — «Готово» и «Остановить»", () => {
    const plan = planVirtualMicSetup([d("c", "CABLE Input")], []);
    const html = renderToStaticMarkup(<VirtualMicWizard {...base} plan={plan} running />);
    expect(html).toContain("Голос обрабатывается и идёт в виртуальный микрофон");
    expect(html).toContain("Остановить");
    expect(html).toContain("Готово");
  });

  it("запрет доступа к микрофону — понятная ошибка", () => {
    const html = renderToStaticMarkup(<VirtualMicWizard {...base} plan={{ state: "no-labels" }} scanError="Доступ к микрофону запрещён." />);
    expect(html).toContain("Доступ к микрофону запрещён.");
    expect(html).toContain("Проверить ещё раз");
  });
});
