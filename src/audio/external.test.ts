import { describe, expect, it } from "vitest";
import {
  decideNoiseSuppression,
  detectProcessor,
  externalCaps,
  findPostCapture,
  mergeExternal,
  processingVerdict,
  processingWarnings,
  sanitizeExternal,
} from "./external";
import { isUnsuitableMicLabel, physicalInputs, wouldLoop } from "./virtualMic";
import { sanitizeSaved } from "./sanitize";

const d = (deviceId: string, label: string) => ({ deviceId, label });

describe("обработанные микрофоны сторонних программ", () => {
  it("находит NVIDIA Broadcast, Krisp, Wave Link, VoiceMeeter Output", () => {
    expect(detectProcessor("Microphone (NVIDIA Broadcast)")?.id).toBe("nvidia");
    expect(detectProcessor("Default - Krisp Microphone (Krisp Audio)")?.id).toBe("krisp");
    expect(detectProcessor("Elgato Wave Link Stream")?.id).toBe("mixer");
    expect(detectProcessor("SteelSeries Sonar - Microphone (SteelSeries Sonar Virtual Audio Device)")?.id).toBe("mixer");
    expect(detectProcessor("VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)")?.id).toBe("voicemeeter");
    expect(detectProcessor("Микрофон (Realtek(R) Audio)")).toBeUndefined();
    expect(detectProcessor("")).toBeUndefined();
  });

  it("обычные микрофоны и гарнитуры Elgato / SteelSeries не принимает за «обработку»", () => {
    expect(detectProcessor("Microphone (Elgato Wave:3)")).toBeUndefined();
    expect(detectProcessor("Микрофон (Elgato Wave XLR)")).toBeUndefined();
    expect(detectProcessor("Headset Microphone (SteelSeries Arctis 7)")).toBeUndefined();
    expect(detectProcessor("Microphone (Elgato Virtual Audio)")?.id).toBe("mixer");
    expect(detectProcessor("Elgato Wave Link MicrophoneFX")?.id).toBe("mixer");
  });

  it("обработанный микрофон разрешён, а кабель и «Стерео микшер» — нет", () => {
    expect(isUnsuitableMicLabel("SteelSeries Sonar - Microphone (SteelSeries Sonar Virtual Audio Device)")).toBe(false);
    expect(isUnsuitableMicLabel("VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)")).toBe(false);
    expect(isUnsuitableMicLabel("CABLE Output (VB-Audio Virtual Cable)")).toBe(true);
    expect(isUnsuitableMicLabel("Стерео микшер (Realtek(R) Audio)")).toBe(true);
    const inputs = [d("a", "Микрофон (Blue Yeti)"), d("b", "Microphone (NVIDIA Broadcast)"), d("c", "CABLE Output (VB-Audio Virtual Cable)")];
    expect(physicalInputs(inputs).map((x) => x.deviceId)).toEqual(["a", "b"]);
  });

  it("петля: выход VoiceMeeter в тот же VoiceMeeter", () => {
    expect(wouldLoop("VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)", "VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)")).toBe(true);
    expect(wouldLoop("VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)", "CABLE Input (VB-Audio Virtual Cable)")).toBe(false);
    expect(wouldLoop("Microphone (NVIDIA Broadcast)", "CABLE Input (VB-Audio Virtual Cable)")).toBe(false);
  });
});

describe("учёт внешней обработки", () => {
  it("шумоподавление браузера отключается, если шумы убирает внешняя программа", () => {
    const nv = [{ id: "nvidia" as const, stage: "pre" as const }];
    expect(decideNoiseSuppression(true, nv)).toMatchObject({ effective: false, suppressedByExternal: true });
    expect(decideNoiseSuppression(false, nv)).toMatchObject({ effective: false, suppressedByExternal: false });
    expect(decideNoiseSuppression(true, [])).toMatchObject({ effective: true, suppressedByExternal: false });
    // эквалайзер шумы не подавляет
    expect(decideNoiseSuppression(true, [{ id: "apo", stage: "post" }]).effective).toBe(true);
    // шумодав «после» приложения сырой микрофон не обрабатывает — фильтр браузера остаётся
    expect(decideNoiseSuppression(true, [{ id: "voicemeeter", stage: "post" }])).toMatchObject({ effective: true, suppressedByExternal: false });
    expect(decideNoiseSuppression(true, [{ id: "voicemeeter", stage: "pre" }])).toMatchObject({ effective: false, suppressedByExternal: true });
  });

  it("автоопределённая программа добавляется «до» и заменяет ручную запись", () => {
    const det = detectProcessor("Microphone (NVIDIA Broadcast)");
    const m = mergeExternal([{ id: "nvidia", stage: "pre" }, { id: "apo", stage: "post" }], det);
    expect(m).toHaveLength(2);
    expect(m.find((e) => e.id === "nvidia")?.auto).toBe(true);
    expect(mergeExternal([], det)).toEqual([{ id: "nvidia", stage: "pre", auto: true }]);
    expect(mergeExternal([], undefined)).toEqual([]);
  });

  it("возможности считаются по положению", () => {
    const e = [{ id: "nvidia" as const, stage: "pre" as const }, { id: "apo" as const, stage: "post" as const }];
    expect([...externalCaps(e, "pre")].sort()).toEqual(["echo", "noise"]);
    expect([...externalCaps(e, "post")]).toEqual(["eq"]);
  });

  it("предупреждения о двойной обработке", () => {
    expect(processingWarnings([{ id: "nvidia", stage: "pre" }, { id: "krisp", stage: "pre" }], { micGainDb: 0 }).length).toBe(1);
    expect(processingWarnings([{ id: "driver", stage: "pre" }], { micGainDb: 12 }).join()).toMatch(/Автоусиление/);
    // подавитель щелчков + шумодав до приложения / АРУ драйвера — предупреждения; Equalizer APO и «после» — нет
    const gate = (e: Parameters<typeof processingWarnings>[0]) => processingWarnings(e, { micGainDb: 0, clickGate: true }).join(" ");
    expect(gate([{ id: "nvidia", stage: "pre" }])).toMatch(/NVIDIA.*подавитель щелчков/);
    expect(gate([{ id: "driver", stage: "pre" }])).toMatch(/АРУ/);
    expect(gate([{ id: "apo", stage: "pre" }])).toBe("");
    expect(gate([{ id: "apo", stage: "post" }])).toBe("");
    expect(gate([{ id: "voicemeeter", stage: "post" }])).toBe("");
    expect(processingWarnings([{ id: "nvidia", stage: "pre" }], { micGainDb: 0 })).toEqual([]);
    expect(processingWarnings([{ id: "driver", stage: "pre" }], { micGainDb: 0 })).toEqual([]);
    expect(processingWarnings([], { micGainDb: 24 })).toEqual([]);
  });

  it("sanitizeExternal: мусор, дубли, недопустимое положение", () => {
    expect(sanitizeExternal("x")).toEqual([]);
    expect(sanitizeExternal([null, 1, { id: "evil" }, { id: "apo", stage: "zzz" }, { id: "apo", stage: "pre" }, { id: "nvidia", stage: "post" }])).toEqual([
      { id: "apo", stage: "post" },
      { id: "nvidia", stage: "pre" },
    ]);
  });

  it("миграция: захват результата APO из старых настроек → внешняя обработка", () => {
    expect(sanitizeSaved({ apoReturnOn: true, apoMode: "before", apoReturnId: "x" })).toMatchObject({
      external: [{ id: "apo", stage: "pre" }],
      postCaptureOn: true,
      postCaptureId: "x",
    });
    expect(sanitizeSaved({ apoMode: "after" }).external).toEqual([]);
  });

  it("verdict: уровень отличается / не меняет / нет сигнала / тишина", () => {
    expect(processingVerdict(-30, -50).state).toBe("level");
    expect(processingVerdict(-30, -30.2).state).toBe("unchanged");
    expect(processingVerdict(-30, -Infinity).state).toBe("nosignal");
    expect(processingVerdict(-Infinity, -Infinity).state).toBe("silent");
  });

  it("findPostCapture находит CABLE Output", () => {
    expect(findPostCapture([{ label: "Микрофон (USB)" }, { label: "CABLE Output (VB-Audio Virtual Cable)" }])?.label).toMatch(/CABLE Output/);
    expect(findPostCapture([{ label: "Mic" }])).toBeUndefined();
  });

  it("findPostCapture не выбирает алиас «Default - …» вместо настоящего CABLE Output", () => {
    const list = [
      { deviceId: "default", label: "Default - CABLE Output (VB-Audio Virtual Cable)" },
      { deviceId: "mic", label: "Микрофон (USB)" },
      { deviceId: "cable", label: "CABLE Output (VB-Audio Virtual Cable)" },
    ];
    expect(findPostCapture(list)?.deviceId).toBe("cable");
    // только алиас — не берём: он может указывать на сам микрофон
    expect(findPostCapture([list[0], list[1]])).toBeUndefined();
    // основной кабель предпочитается дополнительным
    expect(findPostCapture([{ deviceId: "a", label: "CABLE-A Output (VB-Audio Cable A)" }, list[2]])?.deviceId).toBe("cable");
  });
});

describe("шумоподавляющее «железо» — не программа", () => {
  it("«Noise Cancelling Microphone» не считается сторонней обработкой, виртуальный источник шумодава — считается", () => {
    expect(detectProcessor("Microphone (Noise Cancelling Headset)")).toBeUndefined();
    expect(detectProcessor("Headset (Jabra Noise-Cancelling Microphone)")).toBeUndefined();
    expect(detectProcessor("Noise Canceling source")?.id).toBe("denoise");
    expect(detectProcessor("NoiseTorch Microphone")?.id).toBe("denoise");
  });
});
