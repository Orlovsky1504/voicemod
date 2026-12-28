import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_PARAMS } from "@/audio/presets";
import { postIdle } from "./ExternalPanel";
import { VoicePanel } from "./VoicePanel";

const panel = (p: { bypass?: boolean; muted?: boolean; radio?: boolean }) =>
  renderToStaticMarkup(
    <VoicePanel
      params={{ ...DEFAULT_PARAMS, radioNoise: p.radio ? 0.5 : 0 }}
      setParams={() => {}}
      presetId={null}
      onPreset={() => {}}
      onReset={() => {}}
      bypass={p.bypass}
      muted={p.muted}
      running
      recovering
    />,
  );

describe("пока устройство восстанавливается, «сейчас идёт» не пишется", () => {
  it("шум эфира и выключенные эффекты — в будущем времени", () => {
    expect(panel({ radio: true })).toContain("после восстановления устройства пойдёт постоянно");
    expect(panel({ radio: true, muted: true })).toContain("после восстановления устройства идёт постоянно");
    expect(panel({ bypass: true })).toContain("после восстановления устройства пойдёт ваш обычный голос");
    expect(panel({ bypass: true })).not.toContain("сейчас идёт");
  });
});

describe("чтение после кабеля", () => {
  it("пока устройство открывается — это не ошибка", () => {
    expect(postIdle({ postId: "out" }, "", true).tone).toBe("neutral");
    expect(postIdle({ postId: "out" }, "", false).tone).toBe("bad");
  });
  it("настоящая причина видна сразу", () => {
    expect(postIdle({ postId: "out" }, "Нет доступа", true)).toEqual({ tone: "bad", text: "Нет доступа" });
    expect(postIdle({ postId: "" }, "", true).text).toContain("Выберите");
    expect(postIdle({ postId: "out", recovering: true }, "", false).tone).toBe("warn");
  });
});
