import { describe, expect, it } from "vitest";
import type { ClickProfile } from "./clickProfile";
import { rememberReplaced } from "./replacedSample";

const sample = (count: number) => ({ count }) as ClickProfile;

describe("прежний образец щелчков", () => {
  it("запоминается отдельно для клавиатуры и мыши, не меняя исходный набор", () => {
    const first = rememberReplaced({}, "key", sample(1));
    const both = rememberReplaced(first, "mouse", sample(2));
    expect(both).toEqual({ key: sample(1), mouse: sample(2) });
    expect(first).toEqual({ key: sample(1) });
  });
  it("когда возвращать нечего, отметка снимается только у этого вида", () => {
    expect(rememberReplaced({ key: sample(1), mouse: sample(2) }, "key", null)).toEqual({ mouse: sample(2) });
  });
});
