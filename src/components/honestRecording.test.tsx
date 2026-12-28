import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { describeChain } from "@/audio/clickProfile";
import { Btn, Slider } from "./ui";

describe("подпись тракта образца", () => {
  it("не утверждает, что Equalizer APO работает: приложение этого не проверяет", () => {
    const text = describeChain("native|apo");
    expect(text).toContain("APO не обходятся");
    expect(text).not.toContain("APO работают");
  });
});

describe("для программ чтения с экрана", () => {
  it("ползунок называет значение так же, как оно написано рядом", () => {
    const html = renderToStaticMarkup(<Slider label="Высота голоса" value={-4} min={-12} max={12} digits={1} unit=" п/т" onChange={() => {}} />);
    expect(html).toContain('aria-label="Высота голоса"');
    expect(html).toContain('aria-valuetext="−4,0 п/т"');
  });
  it("кнопка-переключатель сообщает, нажата ли она", () => {
    expect(renderToStaticMarkup(<Btn pressed>x</Btn>)).toContain('aria-pressed="true"');
    expect(renderToStaticMarkup(<Btn>x</Btn>)).not.toContain("aria-pressed");
  });
});

describe("ползунок с нулём посередине закрашивается от нуля", () => {
  const style = (value: number, min: number, max: number) =>
    renderToStaticMarkup(<Slider label="x" value={value} min={min} max={max} onChange={() => {}} />).match(/style="([^"]*)"/)![1];

  it("на нуле закраски нет, ниже нуля — слева от него", () => {
    expect(style(0, -12, 12)).toBe("--from:50%;--to:50%");
    expect(style(-6, -12, 12)).toBe("--from:25%;--to:50%");
    expect(style(6, -12, 12)).toBe("--from:50%;--to:75%");
  });

  it("обычный ползунок — от левого края", () => {
    expect(style(0.25, 0, 1)).toBe("--from:0%;--to:25%");
  });
});
