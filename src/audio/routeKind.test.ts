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
  it("в строгом режиме выбраны динамики с «Cable» в названии — это не кабель", () => {
    expect(routeKindOf({ ...base, sinkLabel: "Колонки (Cable Matters USB Audio)" })).toBe("speakers");
  });
  it("в строгом режиме без названия устройства голос всё равно идёт в кабель", () => {
    expect(routeKindOf({ ...base, sinkLabel: "" })).toBe("virtual");
  });
});
