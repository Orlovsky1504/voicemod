import { describe, expect, it } from "vitest";
import { deviceAppeared, deviceKeys } from "./deviceAppeared";

const d = (deviceId: string, kind = "audioinput") => ({ deviceId, kind });

describe("автозапуск голоса ждёт вернувшееся устройство", () => {
  const without = deviceKeys({ inputs: [d("mic")], outputs: [d("spk", "audiooutput")] });
  const withCable = deviceKeys({ inputs: [d("mic")], outputs: [d("spk", "audiooutput"), d("cable", "audiooutput")] });

  it("вернувшийся кабель — это новое устройство", () => {
    expect(deviceAppeared(without, withCable)).toBe(true);
  });

  it("пропажа и повторное событие с тем же списком повтора не вызывают", () => {
    expect(deviceAppeared(withCable, without)).toBe(false);
    expect(deviceAppeared(without, without)).toBe(false);
  });

  it("вход и выход с одним id различаются", () => {
    expect(deviceAppeared(deviceKeys({ inputs: [d("default")], outputs: [] }), deviceKeys({ inputs: [d("default")], outputs: [d("default", "audiooutput")] }))).toBe(true);
  });

  it("устройства без id (доступ к микрофону ещё не дан) не считаются", () => {
    expect(deviceKeys({ inputs: [d("")], outputs: [] }).size).toBe(0);
  });
});
