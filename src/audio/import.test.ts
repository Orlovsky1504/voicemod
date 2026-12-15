import { describe, expect, it } from "vitest";
import { MAX_BANDS, PREAMP_MAX, PREAMP_MIN, importApo } from "./eq";
import { sanitizeEq } from "./sanitize";

const filters = (n: number) =>
  Array.from({ length: n }, (_, i) => `Filter ${i + 1}: ON PK Fc ${100 + i * 10} Hz Gain 1 dB Q 1`).join("\n");

describe("importApo: лимит полос и Preamp (v1.6.2)", () => {
  it("читает Preamp, расположенный после последней из 31 полос, и не ругается на лимит", () => {
    const r = importApo(`${filters(MAX_BANDS)}\nPreamp: -6 dB\n`);
    expect(r.eq.bands).toHaveLength(MAX_BANDS);
    expect(r.eq.preamp).toBe(-6);
    expect(r.eq.autoPreamp).toBe(false);
    expect(r.warnings.some((w) => w.includes("Лимит"))).toBe(false);
  });

  it("лишние фильтры пропускаются с одним предупреждением, а Preamp после них всё равно читается", () => {
    const r = importApo(`${filters(MAX_BANDS + 5)}\nPreamp: -3 dB\n`);
    expect(r.eq.bands).toHaveLength(MAX_BANDS);
    expect(r.eq.preamp).toBe(-3);
    expect(r.warnings.filter((w) => w.includes("Лимит"))).toHaveLength(1);
  });

  it("Preamp ограничивается диапазоном ползунка и сообщает об этом", () => {
    const low = importApo("Preamp: -40 dB\nFilter 1: ON PK Fc 100 Hz Gain 1 dB Q 1");
    expect(low.eq.preamp).toBe(PREAMP_MIN);
    expect(low.warnings.some((w) => w.includes("Preamp"))).toBe(true);
    const high = importApo("Preamp: 20 dB\nFilter 1: ON PK Fc 100 Hz Gain 1 dB Q 1");
    expect(high.eq.preamp).toBe(PREAMP_MAX);
  });

  it("значение после импорта не меняется при повторной проверке сохранённых настроек", () => {
    const r = importApo("Preamp: -40 dB\nFilter 1: ON PK Fc 100 Hz Gain 1 dB Q 1");
    expect(sanitizeEq(r.eq).preamp).toBe(r.eq.preamp);
  });
});
