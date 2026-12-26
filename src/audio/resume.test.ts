import { describe, expect, it } from "vitest";
import { resumeOrFail } from "./engine";

describe("запуск звукового движка не висит вечно", () => {
  it("браузер ответил — продолжаем", async () => {
    await expect(resumeOrFail({ state: "suspended", resume: async () => undefined }, 50)).resolves.toBeUndefined();
  });
  it("браузер молчит — понятная ошибка вместо вечного «Запуск…»", async () => {
    await expect(resumeOrFail({ state: "suspended", resume: () => new Promise<void>(() => {}) }, 20)).rejects.toThrow("устройство вывода");
  });
});
