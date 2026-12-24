import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coalesce } from "./coalesce";

describe("coalesce", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("первый вызов — сразу, всплеск — ещё один раз в конце", () => {
    const fn = vi.fn();
    const f = coalesce(fn, 250);
    f();
    expect(fn).toHaveBeenCalledTimes(1);
    f();
    f();
    f();
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(250);
    expect(fn).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("после cancel отложенный вызов не происходит", () => {
    const fn = vi.fn();
    const f = coalesce(fn, 250);
    f();
    f();
    f.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
