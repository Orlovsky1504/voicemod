import { describe, expect, it } from "vitest";
import { ruNumber } from "./format";

describe("числа на экране", () => {
  it("запятая, минус и ноль без знака", () => {
    expect(ruNumber(0.8, 2)).toBe("0,80");
    expect(ruNumber(-4, 1)).toBe("−4,0");
    expect(ruNumber(-0.01, 1)).toBe("0,0");
    expect(ruNumber(60, 0)).toBe("60");
  });
});
