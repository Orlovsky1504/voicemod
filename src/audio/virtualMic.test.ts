import { describe, expect, it } from "vitest";
import {
  VirtualMicError,
  assertVirtualRoute,
  cleanLabel,
  findVirtualSink,
  findVirtualSource,
  planVirtualMicSetup,
  firstPhysicalInput,
  isSpeakerCaptureLabel,
  isUnsuitableMicLabel,
  isVirtualLabel,
  nativeDeviceName,
  monitorHitsVirtualMic,
  pairedMicName,
  physicalInputs,
} from "./virtualMic";
import { sanitizeSaved } from "./sanitize";

const d = (deviceId: string, label: string) => ({ deviceId, label });

const OUTPUTS = [
  d("default", "Default - Динамики (Realtek(R) Audio)"),
  d("communications", "Communications - Динамики (Realtek(R) Audio)"),
  d("spk", "Динамики (Realtek(R) Audio)"),
  d("cableA", "CABLE-A Input (VB-Audio Cable A)"),
  d("cable", "CABLE Input (VB-Audio Virtual Cable)"),
];

describe("виртуальный микрофон: распознавание устройств", () => {
  it("находит CABLE Input и предпочитает основной кабель", () => {
    expect(findVirtualSink(OUTPUTS)?.deviceId).toBe("cable");
  });

  it("не находит ничего, если кабеля нет", () => {
    expect(findVirtualSink(OUTPUTS.slice(0, 3))).toBeUndefined();
    expect(findVirtualSink([])).toBeUndefined();
  });

  it("предпочитает реальное устройство псевдо-записи «Default - …»", () => {
    const list = [d("default", "Default - CABLE Input (VB-Audio Virtual Cable)"), d("x", "CABLE Input (VB-Audio Virtual Cable)")];
    expect(findVirtualSink(list)?.deviceId).toBe("x");
  });

  it("isVirtualLabel: кабели и VoiceMeeter — да, обычный микрофон — нет", () => {
    expect(isVirtualLabel("CABLE Output (VB-Audio Virtual Cable)")).toBe(true);
    expect(isVirtualLabel("VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)")).toBe(true);
    expect(isVirtualLabel("Микрофон (USB Audio Device)")).toBe(false);
    expect(isVirtualLabel(undefined as unknown as string)).toBe(false);
  });

  it("физические микрофоны не включают кабель (защита от петли)", () => {
    const inputs = [d("default", "Default - CABLE Output (VB-Audio Virtual Cable)"), d("a", "Микрофон (Blue Yeti)"), d("b", "CABLE Output (VB-Audio Virtual Cable)")];
    expect(physicalInputs(inputs).map((x) => x.deviceId)).toEqual(["a"]);
    expect(firstPhysicalInput(inputs)?.deviceId).toBe("a");
    expect(firstPhysicalInput([inputs[0], inputs[2]])).toBeUndefined();
  });

  it("cleanLabel и название парного микрофона", () => {
    expect(cleanLabel("Default - CABLE Input (VB-Audio Virtual Cable)")).toBe("CABLE Input (VB-Audio Virtual Cable)");
    expect(cleanLabel("Микрофон (046d:0825)")).toBe("Микрофон");
    expect(pairedMicName("CABLE Input (VB-Audio Virtual Cable)")).toBe("CABLE Output (VB-Audio Virtual Cable)");
    expect(pairedMicName("")).toBe("");
  });
});

describe("микрофон, а не динамики: «Стерео микшер» и loopback", () => {
  it("распознаёт входы, записывающие звук динамиков", () => {
    for (const l of ["Стерео микшер (Realtek(R) Audio)", "Stereo Mix (Realtek High Definition Audio)", "What U Hear (Sound Blaster)", "Динамики (Realtek) [Loopback]", "Wave Out Mix", "Speakers (Realtek) (loopback)"]) {
      expect(isSpeakerCaptureLabel(l)).toBe(true);
      expect(isUnsuitableMicLabel(l)).toBe(true);
    }
  });

  it("настоящие микрофоны не затрагиваются", () => {
    for (const l of ["Микрофон (Realtek(R) Audio)", "Microphone Array (Intel Smart Sound)", "Headset Microphone (Jabra Speak 410)", "Speakerphone (Jabra)", "Гарнитура (Bluetooth)", "Микрофон (USB Audio Device)", "Conference Speaker Mic (Anker)", "Микрофон (Динамик + микрофон Jabra)"]) {
      expect(isUnsuitableMicLabel(l)).toBe(false);
    }
  });

  it("«Стерео микшер» скрыт из списка микрофонов и не выбирается автоматически", () => {
    const inputs = [
      d("default", "Default - CABLE Output (VB-Audio Virtual Cable)"),
      d("mix", "Стерео микшер (Realtek(R) Audio)"),
      d("cable", "CABLE Output (VB-Audio Virtual Cable)"),
      d("mic", "Микрофон (Realtek(R) Audio)"),
    ];
    expect(physicalInputs(inputs).map((x) => x.deviceId)).toEqual(["mic"]);
    expect(firstPhysicalInput(inputs)?.deviceId).toBe("mic");
    expect(firstPhysicalInput([inputs[1], inputs[2]])).toBeUndefined();
  });

  it("при выборе автоматически предпочитается устройство с «Микрофон» в названии", () => {
    const inputs = [d("line", "Линейный вход (Realtek)"), d("hs", "Гарнитура (Bluetooth)"), d("mic", "Микрофон (Realtek)")];
    expect(firstPhysicalInput(inputs)?.deviceId).not.toBe("line");
    expect(firstPhysicalInput([d("x", "Что-то (Device)"), d("m", "Microphone (USB)")])?.deviceId).toBe("m");
  });

  it("ошибка «speaker» имеет понятный текст", () => {
    expect(new VirtualMicError("speaker").message).toMatch(/динамик/i);
  });
});

describe("виртуальный микрофон: проверка маршрута", () => {
  it("строгий режим без устройства — ошибка (голос не уйдёт в динамики)", () => {
    expect(() => assertVirtualRoute({ virtualOnly: true, virtualMicId: "" }, OUTPUTS)).toThrow(VirtualMicError);
    expect(() => assertVirtualRoute({ virtualOnly: true, virtualMicId: "default" }, OUTPUTS)).toThrow(VirtualMicError);
    expect(() => assertVirtualRoute({ virtualOnly: true, virtualMicId: "communications" }, OUTPUTS)).toThrow(/не выбрано|не найден/i);
  });

  it("различает «кабеля нет» и «кабель не выбран»", () => {
    try {
      assertVirtualRoute({ virtualOnly: true, virtualMicId: "" }, OUTPUTS.slice(0, 3));
    } catch (e) {
      expect((e as VirtualMicError).problem).toBe("no-virtual");
    }
    try {
      assertVirtualRoute({ virtualOnly: true, virtualMicId: "" }, OUTPUTS);
    } catch (e) {
      expect((e as VirtualMicError).problem).toBe("not-selected");
    }
  });

  it("устройство из старого списка (удалено) — ошибка", () => {
    expect(() => assertVirtualRoute({ virtualOnly: true, virtualMicId: "gone" }, OUTPUTS)).toThrow(VirtualMicError);
  });

  it("корректный выбор проходит; нестрогий режим ничего не проверяет", () => {
    expect(() => assertVirtualRoute({ virtualOnly: true, virtualMicId: "cable" }, OUTPUTS)).not.toThrow();
    expect(() => assertVirtualRoute({ virtualOnly: false, virtualMicId: "" }, OUTPUTS)).not.toThrow();
  });

  it("ошибка имеет понятное имя для интерфейса", () => {
    const e = new VirtualMicError("loop");
    expect(e.name).toBe("VirtualMicError");
    expect(e.message).toMatch(/петля/);
  });
});

describe("виртуальный микрофон: сохранённые настройки", () => {
  it("строгий режим включён по умолчанию и валидируется", () => {
    expect(sanitizeSaved({}).virtualOnly).toBe(true);
    expect(sanitizeSaved(null).virtualOnly).toBe(true);
    expect(sanitizeSaved({ virtualOnly: false }).virtualOnly).toBe(false);
    expect(sanitizeSaved({ virtualOnly: "no" }).virtualOnly).toBe(true);
  });
});

describe("мастер «Создать виртуальный микрофон»", () => {
  const INPUTS = [
    d("default", "Default - Микрофон (USB Audio)"),
    d("mic", "Микрофон (USB Audio)"),
    d("stereo", "Стерео микшер (Realtek(R) Audio)"),
    d("cableOutA", "CABLE-A Output (VB-Audio Cable A)"),
    d("cableOut", "CABLE Output (VB-Audio Virtual Cable)"),
  ];

  it("находит парный CABLE Output для выбранного CABLE Input", () => {
    expect(findVirtualSource(INPUTS, "CABLE Input (VB-Audio Virtual Cable)")?.deviceId).toBe("cableOut");
    expect(findVirtualSource(INPUTS, "CABLE-A Input (VB-Audio Cable A)")?.deviceId).toBe("cableOutA");
  });

  it("без кабеля — missing, без меток — no-labels", () => {
    expect(planVirtualMicSetup([d("spk", "Динамики")], INPUTS).state).toBe("missing");
    expect(planVirtualMicSetup([d("", ""), d("", "")], [d("", "")]).state).toBe("no-labels");
    expect(planVirtualMicSetup([], []).state).toBe("no-labels");
  });

  it("с кабелем — ready, имя микрофона для приложений", () => {
    const plan = planVirtualMicSetup(OUTPUTS, INPUTS);
    expect(plan.state).toBe("ready");
    if (plan.state === "ready") {
      expect(plan.sink.deviceId).toBe("cable");
      expect(plan.micForApps).toBe("CABLE Output (VB-Audio Virtual Cable)");
    }
  });

  it("ready без записи кабеля — имя выводится из названия CABLE Input", () => {
    const plan = planVirtualMicSetup(OUTPUTS, [d("mic", "Микрофон")]);
    expect(plan.state === "ready" && plan.micForApps).toBe("CABLE Output (VB-Audio Virtual Cable)");
  });
});

describe("распознавание кабеля: ложные срабатывания", () => {
  it("«vac» срабатывает только как отдельное слово", () => {
    expect(isVirtualLabel("Line 1 (Virtual Audio Cable)")).toBe(true);
    expect(isVirtualLabel("Speakers (VAC)")).toBe(true);
    expect(isVirtualLabel("Vivac Pro Headset")).toBe(false);
    expect(isVirtualLabel("Microphone (Evac Studio)")).toBe(false);
    expect(isVirtualLabel("Vacuum Gaming Mic")).toBe(false);
  });
});

describe("прослушивание не должно попадать в виртуальный кабель", () => {
  const outs = [
    { deviceId: "default", label: "Default - CABLE Input (VB-Audio Virtual Cable)", groupId: "g-cable" },
    { deviceId: "cable", label: "CABLE Input (VB-Audio Virtual Cable)", groupId: "g-cable" },
    { deviceId: "hp", label: "Наушники (Realtek)", groupId: "g-hp" },
  ];
  it("тот же id — петля", () => {
    expect(monitorHitsVirtualMic("cable", "cable", outs)).toBe(true);
  });
  it("наушники — нормально", () => {
    expect(monitorHitsVirtualMic("hp", "cable", outs)).toBe(false);
  });
  it("«по умолчанию» указывает на кабель — петля", () => {
    expect(monitorHitsVirtualMic("", "cable", outs)).toBe(true);
    expect(monitorHitsVirtualMic("default", "cable", outs)).toBe(true);
  });
  it("«по умолчанию» указывает на наушники — нормально", () => {
    const o = [
      { deviceId: "default", label: "Default - Наушники (Realtek)", groupId: "g-hp" },
      { deviceId: "cable", label: "CABLE Input (VB-Audio Virtual Cable)", groupId: "g-cable" },
      { deviceId: "hp", label: "Наушники (Realtek)", groupId: "g-hp" },
    ];
    expect(monitorHitsVirtualMic("", "cable", o)).toBe(false);
  });
  it("без выбранного кабеля или без меток — не блокирует", () => {
    expect(monitorHitsVirtualMic("hp", "", outs)).toBe(false);
    expect(monitorHitsVirtualMic("", "cable", [])).toBe(false);
  });
});

describe("тексты ошибок маршрута не ссылаются на несуществующие элементы интерфейса", () => {
  it("«speaker» отсылает к разделу «Маршрут» → «Устройство записи», а не к «Основной микрофон»", () => {
    const msg = new VirtualMicError("speaker").message;
    expect(msg).not.toContain("Основной микрофон");
    expect(msg).toContain("Устройство записи");
  });
});

describe("замечания аудита v1.16.0", () => {
  it("колонки и карты со словом «Cable» в названии — не виртуальный кабель", () => {
    for (const l of ["Speakers (USB Audio Cable)", "Динамики (Cable Matters USB Audio)", "Cablebird Speakers"]) expect(isVirtualLabel(l)).toBe(false);
    for (const l of ["CABLE Input (VB-Audio Virtual Cable)", "CABLE Output", "CABLE-A Input", "CABLE In 16ch", "Hi-Fi Cable Input", "Line 1 (Virtual Audio Cable)", "VoiceMeeter Input"]) {
      expect(isVirtualLabel(l)).toBe(true);
    }
  });

  it("микрофон со словом «микшер» разрешён, «Стерео микшер» — нет", () => {
    for (const l of ["Микрофон (USB-микшер)", "Микшер Behringer (USB Audio CODEC)"]) expect(isSpeakerCaptureLabel(l)).toBe(false);
    for (const l of ["Стерео микшер (Realtek High Definition Audio)", "Стереомикшер", "Микшер (Realtek Audio)", "Микшер"]) expect(isSpeakerCaptureLabel(l)).toBe(true);
  });

  it("из двух одноимённых устройств Windows-части называется выбранное", () => {
    const list = [
      { deviceId: "default", groupId: "g2", label: "Default - USB Mic (046d:0825)" },
      { deviceId: "a", groupId: "g1", label: "USB Mic (046d:0825)" },
      { deviceId: "b", groupId: "g2", label: "USB Mic (046d:0825)" },
    ];
    expect(nativeDeviceName(list, "a")).toBe("USB Mic");
    expect(nativeDeviceName(list, "b")).toBe("USB Mic|vm-nth=1");
    expect(nativeDeviceName(list, "default")).toBe("USB Mic|vm-nth=1");
    expect(nativeDeviceName(list, "нет такого")).toBe("");
  });
});

describe("VB-CABLE: 16-канальный вход того же кабеля", () => {
  const outputs = [
    { deviceId: "in", label: "CABLE Input (VB-Audio Virtual Cable)" },
    { deviceId: "in16", label: "CABLE In 16 Ch (VB-Audio Virtual Cable)" },
    { deviceId: "a", label: "CABLE-A Input (VB-Audio Cable A)" },
    { deviceId: "hifi", label: "Hi-Fi Cable Input (VB-Audio Hi-Fi Cable)" },
  ];

  it("микрофоном для Discord называется CABLE Output, а не несуществующий «CABLE In»", () => {
    expect(pairedMicName(outputs[1].label)).toBe("CABLE Output (VB-Audio Virtual Cable)");
    expect(pairedMicName("CABLE In 16ch")).toBe("CABLE Output");
    expect(pairedMicName("CABLE-A In 16ch")).toBe("CABLE-A Output");
    expect(pairedMicName("Hi-Fi Cable Input")).toBe("Hi-Fi Cable Output");
  });

  it("прослушивание во второй вход того же кабеля — петля", () => {
    expect(monitorHitsVirtualMic("in16", "in", outputs)).toBe(true);
    expect(monitorHitsVirtualMic("in", "in16", outputs)).toBe(true);
  });

  it("другие кабели — не петля", () => {
    expect(monitorHitsVirtualMic("a", "in", outputs)).toBe(false);
    expect(monitorHitsVirtualMic("hifi", "in", outputs)).toBe(false);
  });
});
