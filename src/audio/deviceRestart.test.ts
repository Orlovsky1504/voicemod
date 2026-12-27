import { describe, expect, it, vi } from "vitest";
import { restartForDevice } from "./deviceRestart";

const make = (over: Partial<Parameters<typeof restartForDevice>[0]> = {}) => ({
  stop: vi.fn(async () => {}),
  start: vi.fn(async () => true),
  isCurrent: () => true,
  preview: () => false,
  onFailed: vi.fn(),
  ...over,
});

describe("перезапуск из-за смены устройства", () => {
  it("удачный запуск — повторы не взводятся", async () => {
    const r = make();
    await restartForDevice(r);
    expect(r.start).toHaveBeenCalledOnce();
    expect(r.onFailed).not.toHaveBeenCalled();
  });

  it("неудачный запуск — это обрыв, о нём узнаёт автозапуск", async () => {
    const r = make({ start: vi.fn(async () => false) });
    await restartForDevice(r);
    expect(r.onFailed).toHaveBeenCalledOnce();
  });

  it("пока останавливались, нажали «Остановить» — не запускаем и не повторяем", async () => {
    const r = make({ isCurrent: () => false });
    await restartForDevice(r);
    expect(r.start).not.toHaveBeenCalled();
    expect(r.onFailed).not.toHaveBeenCalled();
  });

  it("тестовый режим сам в кабель не переходит", async () => {
    const r = make({ start: vi.fn(async () => false), preview: () => true });
    await restartForDevice(r);
    expect(r.onFailed).not.toHaveBeenCalled();
  });
});
