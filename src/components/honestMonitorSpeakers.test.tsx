import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SignalChain } from "./SignalChain";

const chain = (previewSpeakers: boolean) =>
  renderToStaticMarkup(
    createElement(SignalChain, {
      running: true, preview: true, previewSpeakers, bypass: false, micLabel: "Микрофон", appMicLabel: "",
      pre: [], post: [], onOpenExternal: () => {},
    })
  );

describe("тест с прослушиванием в динамики", () => {
  it("схема не называет динамики наушниками", () => {
    expect(chain(true)).not.toContain("Наушники");
    expect(chain(true)).toContain("Прослушивание");
    expect(chain(false)).toContain("Наушники");
  });
});
