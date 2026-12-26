import { describe, expect, it } from "vitest";
import { sanitizeSaved } from "./sanitize";

describe("отметка пресета в настройках без presetId", () => {
  it("свои значения не подписываются «Оригиналом»", () => {
    expect(sanitizeSaved({ params: { pitch: 5.5 } }).presetId).toBeNull();
  });
  it("значения пресета получают его отметку", () => {
    expect(sanitizeSaved({ params: { pitch: -4 } }).presetId).toBe("deep");
    expect(sanitizeSaved({}).presetId).toBe("original");
  });
});
