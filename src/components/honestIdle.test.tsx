import { describe, expect, it } from "vitest";
import { processingWarnings } from "@/audio/external";
import { outputMeterLabel } from "./LivePanel";

describe("шкала выхода называет настоящее направление", () => {
  it("до запуска без кабеля — просто «Выход»", () => {
    expect(outputMeterLabel({ running: false, routeKind: null, cableMissing: true })).toBe("Выход");
  });
  it("динамики, кабель и тест называются своими именами", () => {
    expect(outputMeterLabel({ running: false, routeKind: "speakers", cableMissing: true })).toBe("В динамики");
    expect(outputMeterLabel({ running: false, routeKind: null })).toBe("В кабель");
    expect(outputMeterLabel({ running: true, routeKind: "virtual" })).toBe("В кабель");
    expect(outputMeterLabel({ running: true, preview: true, routeKind: "preview" })).toBe("Результат");
  });
});

describe("усиление в предупреждении совпадает с ползунком", () => {
  it("6,5 дБ не превращается в «+7»", () => {
    const [warning] = processingWarnings([{ id: "driver", stage: "pre" }], { micGainDb: 6.5 });
    expect(warning).toContain("+6,5 дБ");
  });
});
