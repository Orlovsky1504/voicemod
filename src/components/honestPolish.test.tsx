import { describe, expect, it } from "vitest";
import { findPostCapture } from "@/audio/external";
import { planVirtualMicSetup } from "@/audio/virtualMic";
import { keepRunningNote } from "./VirtualMicWizard";

const d = (deviceId: string, label: string) => ({ deviceId, label });
const outputs = [d("c", "CABLE Input (VB-Audio Virtual Cable)"), d("v", "VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)"), d("s", "Динамики")];
const inputs = [d("co", "CABLE Output (VB-Audio Virtual Cable)"), d("vo", "VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)")];

describe("выбранный кабель не подменяется", () => {
  it("мастер оставляет выбранный пользователем кабель и называет его микрофон", () => {
    const plan = planVirtualMicSetup(outputs, inputs, "v");
    expect(plan.state === "ready" && plan.sink.deviceId).toBe("v");
    expect(plan.state === "ready" && plan.micForApps).toContain("VoiceMeeter Output");
  });

  it("динамики или пропавшее устройство не считаются выбором кабеля", () => {
    for (const id of ["s", "gone", ""]) {
      const plan = planVirtualMicSetup(outputs, inputs, id);
      expect(plan.state === "ready" && plan.sink.deviceId).toBe("c");
    }
  });

  it("без пары в списке записи к VoiceMeeter не приписывается «CABLE Output»", () => {
    const plan = planVirtualMicSetup(outputs, [d("x", "VoiceMeeter Aux Output (VB-Audio)"), inputs[0]], "v");
    expect(plan.state === "ready" && plan.source?.deviceId).toBe("x");
  });

  it("«после кабеля» предлагается пара того кабеля, куда идёт голос", () => {
    expect(findPostCapture(inputs, outputs[1].label)?.deviceId).toBe("vo");
    expect(findPostCapture(inputs)?.deviceId).toBe("co");
  });
});

describe("что мастер обещает о закрытии окна", () => {
  it("трей выключен — не обещает, что голос продолжит идти", () => {
    expect(keepRunningNote(true, false, false)).not.toContain("голос не обрывает");
    expect(keepRunningNote(true, false, false)).toContain("голос остановится");
  });

  it("автозапуск уже включён — не просит включить его снова", () => {
    expect(keepRunningNote(true, true, true)).not.toContain("включите автозапуск");
  });
});
