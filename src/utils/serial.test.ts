import { describe, expect, it } from "vitest";
import { createSerialQueue } from "./serial";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("createSerialQueue", () => {
  it("выполняет задачи строго по очереди, не перекрывая друг друга", async () => {
    const enqueue = createSerialQueue();
    const log: string[] = [];
    const task = (name: string, ms: number) => async () => {
      log.push(`${name}:start`);
      await sleep(ms);
      log.push(`${name}:end`);
      return name;
    };
    const res = await Promise.all([enqueue(task("a", 30)), enqueue(task("b", 5)), enqueue(task("c", 1))]);
    expect(res).toEqual(["a", "b", "c"]);
    expect(log).toEqual(["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
  });

  it("ошибка одной задачи не блокирует следующие и пробрасывается вызывающему", async () => {
    const enqueue = createSerialQueue();
    const failing = enqueue(async () => {
      await sleep(5);
      throw new Error("boom");
    });
    const next = enqueue(async () => "ok");
    await expect(failing).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });

  it("после завершения очереди новые задачи запускаются сразу", async () => {
    const enqueue = createSerialQueue();
    await enqueue(async () => 1);
    await expect(enqueue(async () => 2)).resolves.toBe(2);
  });
});
