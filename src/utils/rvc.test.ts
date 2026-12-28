import { describe, expect, it } from "vitest";
import {
  APPLY_ORDER, DEFAULT_RVC, bestGpu, browserDeviceId, serverGpus, createBusyStore, parseInfo, pickInput, pickOutput, readSocketFrame,
  sanitizeRvcSaved, slotSwitchValue,
} from "@/utils/rvc";

const dev = (index: number, name: string, hostAPI = "MME") => ({ index, name, hostAPI });

describe("AI-голоса: разбор ответов сервера", () => {
  it("в галерею попадают только загруженные RVC-модели", () => {
    const info = parseInfo({
      modelSlots: [
        { slotIndex: 0, voiceChangerType: "RVC", name: "ivan", indexFile: "a.index", samplingRate: 40000 },
        { slotIndex: 1, voiceChangerType: null },
        { slotIndex: "Beatrice-JVS", voiceChangerType: "Beatrice" },
      ],
      modelSlotIndex: 0,
      serverAudioStated: 1,
    });
    expect(info.models).toEqual([{ slot: 0, name: "ivan", hasIndex: true, isOnnx: false, samplingRate: 40000 }]);
    expect(info.activeSlot).toBe(0);
    expect(info.streaming).toBe(true);
  });

  it("берётся самая большая видеокарта, без неё — процессор", () => {
    expect(bestGpu([{ id: 0, name: "a", memory: 4 }, { id: 1, name: "b", memory: 12 }])).toBe(1);
    expect(bestGpu([])).toBe(-1);
  });

  it("вход — настоящий микрофон, выход по умолчанию — только кабель", () => {
    const inputs = [dev(0, "Microsoft Sound Mapper - Input"), dev(1, "CABLE Output (VB-Audio Virtual "), dev(2, "Микрофон (Scarlett Solo USB)")];
    expect(pickInput(inputs, "")?.index).toBe(2);
    expect(pickOutput([dev(3, "Динамики"), dev(9, "CABLE Input", "Windows WASAPI"), dev(4, "CABLE Input (VB-Audio Virtual C")], "")?.index).toBe(4);
    expect(pickOutput([dev(3, "Динамики")], "")).toBeUndefined();
    expect(pickOutput([dev(3, "Динамики")], "[MME] Динамики")?.index).toBe(3);
  });

  it("обрезанное имя MME находит устройство браузера", () => {
    const list = [{ deviceId: "default", label: "По умолчанию" }, { deviceId: "x", label: "CABLE Output (VB-Audio Virtual Cable)" }];
    expect(browserDeviceId(list, "CABLE Output (VB-Audio Virtual ")).toBe("x");
    expect(browserDeviceId(list, "")).toBeUndefined();
  });

  it("Socket.IO: вход в пространство имён, pong и время обработки из секунд в мс", () => {
    expect(readSocketFrame('0{"sid":"a"}')).toEqual({ reply: "40/test," });
    expect(readSocketFrame("2")).toEqual({ reply: "3" });
    expect(readSocketFrame('451-/test,["response",[0,{"_placeholder":true,"num":0},[0.042,0,0]]]').inferenceMs).toBeCloseTo(42);
    expect(readSocketFrame("451-/test,[oops")).toEqual({});
    expect(readSocketFrame(new ArrayBuffer(2))).toEqual({});
  });

  it("испорченные настройки и пресеты не проходят", () => {
    const s = sanitizeRvcSaved({ settings: { tran: 999, f0Detector: "nope" }, presets: [{ name: "" }, { name: "ok" }, 5] });
    expect(s.settings.tran).toBe(24);
    expect(s.settings.f0Detector).toBe(DEFAULT_RVC.f0Detector);
    expect(s.presets.map((p) => p.name)).toEqual(["ok"]);
  });

  it("тон и индекс отправляются после смены GPU, а номер слота восстанавливается сервером", () => {
    expect(APPLY_ORDER.indexOf("gpu")).toBeLessThan(APPLY_ORDER.indexOf("tran"));
    expect(new Set(APPLY_ORDER).size).toBe(Object.keys(DEFAULT_RVC).length);
    expect(slotSwitchValue(7) % 1000).toBe(7);
  });
});

describe("занятость панели AI-голосов", () => {
  it("видна новому подписчику и сообщает об окончании", () => {
    const store = createBusyStore();
    store.set("Загружаю модель…");
    const seen: string[] = [];
    const off = store.subscribe(() => seen.push(store.get()));
    expect(store.get()).toBe("Загружаю модель…");
    store.set("");
    off();
    store.set("x");
    expect(seen).toEqual([""]);
  });
});

describe("serverGpus", () => {
  it("в сборке DirectML предлагает адаптеры вместо пустого списка CUDA", () => {
    expect(serverGpus([], true).map((g) => g.id)).toEqual([0, 1]);
    expect(bestGpu(serverGpus([], true))).toBe(0);
  });
  it("не трогает список CUDA и обычную сборку без видеокарты", () => {
    const cuda = [{ id: 0, name: "a", memory: 4 }];
    expect(serverGpus(cuda, true)).toBe(cuda);
    expect(serverGpus([], false)).toEqual([]);
  });
});
