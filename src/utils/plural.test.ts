import { expect, it } from "vitest";
import { plural } from "./plural";

it("склоняет слово по числу", () => {
  const f = (n: number) => plural(n, "звук", "звука", "звуков");
  expect([1, 21, 101].map(f)).toEqual(["звук", "звук", "звук"]);
  expect([2, 3, 4, 22].map(f)).toEqual(["звука", "звука", "звука", "звука"]);
  expect([0, 5, 11, 12, 14, 25, 111].map(f)).toEqual(Array(7).fill("звуков"));
});
