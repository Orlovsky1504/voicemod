import { assertVirtualRoute } from "./virtualMic";
import { describe, expect, it } from "vitest";
import { routeKindOf } from "./routeKind";

const base = { running: true, preview: false, virtualOnly: true, sinkId: "id1", sinkLabel: "CABLE Input (VB-Audio Virtual Cable)" };

describe("routeKindOf — куда реально идёт голос", () => {
  it("не запущено — null", () => {
    expect(routeKindOf({ ...base, running: false })).toBeNull();
  });
  it("кабель — virtual", () => {
    expect(routeKindOf(base)).toBe("virtual");
  });
  it("тестовый режим не считается кабелем, даже если кабель выбран", () => {
    expect(routeKindOf({ ...base, preview: true })).toBe("preview");
  });
  it("обычное устройство вывода (нестрогий режим) — speakers, а не «кабель»", () => {
    expect(routeKindOf({ ...base, virtualOnly: false, sinkLabel: "Динамики (Realtek Audio)" })).toBe("speakers");
    expect(routeKindOf({ ...base, virtualOnly: false, sinkId: "", sinkLabel: "" })).toBe("speakers");
  });
  it("в строгом режиме без названия устройства голос всё равно идёт в кабель", () => {
    expect(routeKindOf({ ...base, sinkLabel: "" })).toBe("virtual");
  });
});

describe("строгий режим не выдаёт динамики за кабель", () => {
  const outputs = [{ deviceId: "spk", label: "Динамики (Realtek)" }];
  const withCable = [...outputs, { deviceId: "cab", label: "CABLE Input (VB-Audio Virtual Cable)" }];

  it("известное название не кабеля — это динамики, даже при включённом строгом режиме", () => {
    expect(routeKindOf({ running: true, preview: false, virtualOnly: true, sinkId: "spk", sinkLabel: outputs[0].label })).toBe("speakers");
  });

  it("запуск в динамики в строгом режиме отклоняется", () => {
    expect(() => assertVirtualRoute({ virtualOnly: true, virtualMicId: "spk" }, outputs)).toThrow(/не найден/);
    expect(() => assertVirtualRoute({ virtualOnly: true, virtualMicId: "spk" }, withCable)).toThrow(/Не выбрано/);
    expect(() => assertVirtualRoute({ virtualOnly: true, virtualMicId: "cab" }, withCable)).not.toThrow();
    expect(() => assertVirtualRoute({ virtualOnly: false, virtualMicId: "spk" }, outputs)).not.toThrow();
  });
});
