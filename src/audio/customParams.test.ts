import { describe, expect, it } from "vitest";
import { sanitizeSaved } from "./sanitize";

describe("свои настройки голоса", () => {
  it("переживают перезапуск и проходят проверку диапазонов", () => {
    expect(sanitizeSaved({ customParams: { pitch: 99, echoMix: 0.4 } }).customParams).toMatchObject({ pitch: 12, echoMix: 0.4 });
  });
  it("без сохранённых — возвращать нечего", () => {
    expect(sanitizeSaved({}).customParams).toBeNull();
    expect(sanitizeSaved({ customParams: "x" }).customParams).toBeNull();
  });
});
