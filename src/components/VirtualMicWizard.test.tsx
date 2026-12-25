import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CableInstallStatus, VirtualMicWizard } from "./VirtualMicWizard";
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

  describe("встроенный VB-CABLE (Windows-приложение)", () => {
    const missing = planVirtualMicSetup([d("spk", "Динамики")], [d("mic", "Микрофон")]);
    const cable = (status: CableInstallStatus, error = "") => ({ available: true, version: "4.6", status, error, onInstall: noop });
    const render = (c?: ReturnType<typeof cable>) => renderToStaticMarkup(<VirtualMicWizard {...base} plan={missing} cable={c} />);

    it("кнопка «Установить VB-CABLE», версия и пометка donationware с источником", () => {
      const html = render(cable("idle"));
      expect(html).toContain("Установить VB-CABLE");
      expect(html).toContain("VB-CABLE 4.6 встроен в приложение");
      expect(html).toContain("donationware");
      expect(html).toContain("www.vb-cable.com");
      expect(html).toContain("Установить вручную"); // запасной путь остаётся
    });

    it("во время установки кнопка заблокирована и показаны подсказки", () => {
      const html = render(cable("installing"));
      expect(html).toContain("Идёт установка…");
      expect(html).toMatch(/<button[^>]*disabled[^>]*>Идёт установка…/);
      expect(html).toContain("Install Driver");
    });

    it("после установки без устройства — просит перезагрузку; ошибка показывается как есть", () => {
      expect(render(cable("done"))).toContain("перезагрузки компьютера");
      const html = render(cable("error", "Установка отменена: не получено разрешение администратора (окно UAC)."));
      expect(html).toContain("Установка отменена");
      expect(html).toContain("Установить ещё раз");
    });

    it("в браузере (без cable) — только ручная инструкция, без кнопки установки; пометка об авторе всё равно есть", () => {
      const html = render(undefined);
      expect(html).not.toContain("Установить VB-CABLE");
      expect(html).toContain("VBCABLE_Setup_x64.exe");
      expect(html).toContain("donationware");
    });
  });
});

describe("мастер не обещает эффект, которого нет", () => {
  const plan = planVirtualMicSetup([d("c", "CABLE Input")], []);
  it.each([
    [{ muted: true }, "получают тишину"],
    [{ bypass: true }, "обычный голос"],
    [{ recovering: true }, "идёт восстановление"],
  ])("%o", (flags, text) => {
    const html = renderToStaticMarkup(<VirtualMicWizard {...base} plan={plan} running {...flags} />);
    expect(html).toContain(text);
    expect(html).not.toContain("Голос обрабатывается и идёт в виртуальный микрофон");
  });
});
