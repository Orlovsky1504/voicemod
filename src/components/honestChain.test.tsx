import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SignalChain } from "./SignalChain";

const chain = (cableMissing: boolean) =>
  renderToStaticMarkup(<SignalChain running={false} bypass={false} micLabel="Mic" appMicLabel="" pre={[]} post={[]} cableMissing={cableMissing} onOpenExternal={() => {}} />);

describe("схема тракта без кабеля", () => {
  it("не обещает, что Discord получит голос «после запуска»", () => {
    expect(chain(true)).toContain("когда появится кабель");
    expect(chain(true)).not.toContain("после запуска");
    expect(chain(false)).toContain("после запуска");
  });
});
