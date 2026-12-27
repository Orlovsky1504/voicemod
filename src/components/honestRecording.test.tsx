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
