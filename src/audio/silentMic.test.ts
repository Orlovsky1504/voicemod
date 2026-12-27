import { describe, expect, it } from "vitest";
import { SILENCE_MS, createSilenceWatch } from "./silentMic";

describe("тишина с микрофона", () => {
  it("сообщает только после долгой непрерывной тишины", () => {
    const w = createSilenceWatch();
    expect(w.push(0, 0)).toBe(false);
    expect(w.push(0, SILENCE_MS - 1)).toBe(false);
    expect(w.push(0, SILENCE_MS)).toBe(true);
  });

  it("любой звук (даже шум тихой комнаты) и сброс начинают отсчёт заново", () => {
    const w = createSilenceWatch();
    w.push(0, 0);
    expect(w.push(0.0001, SILENCE_MS)).toBe(false);
    expect(w.push(0, SILENCE_MS + 1)).toBe(false);
    w.reset();
    expect(w.push(0, SILENCE_MS * 3)).toBe(false);
  });
});
