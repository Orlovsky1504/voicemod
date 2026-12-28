import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RoutePanel } from "./RoutePanel";
import { decideNoiseSuppression } from "@/audio/external";
import type { RouteKind } from "@/audio/routeKind";

const noop = () => {};
const base = {
  running: false,
  mics: [] as MediaDeviceInfo[],
  outputs: [] as MediaDeviceInfo[],
  inputId: "",
  setInputId: noop,
  outputId: "",
  setOutputId: noop,
  virtualOnly: true,
  setVirtualOnly: noop,
  monitor: false,
  setMonitor: noop,
  monitorId: "",
  setMonitorId: noop,
  monitorWarn: "",
  inputGain: 0,
  setInputGain: noop,
  setNoiseSuppression: noop,
  micProcessing: {},
  nativeAvail: true,
  nativeCapture: true,
  setNativeCapture: noop,
  captureMode: null as "native" | "browser" | null,
  captureNote: "",
  nativeDevice: "",
  sinkLabel: "",
  routeKind: null as RouteKind,
  onOpenExternal: noop,
  onCreateVirtualMic: noop,
};

const WARN = "при нём микрофон читается напрямую";

describe("вкладка «Маршрут»: предупреждение о шумоподавлении браузера", () => {
  it("шумодав включён и реально применяется — предупреждаем: Equalizer APO будет обойдён", () => {
    const noise = decideNoiseSuppression(true, []);
    expect(noise.effective).toBe(true);
    const html = renderToStaticMarkup(<RoutePanel {...base} noiseSuppression noise={noise} />);
    expect(html).toContain(WARN);
  });

  it("шумодав включён, но его гасит NVIDIA Broadcast — захват идёт через Windows, предупреждать нельзя", () => {
    const noise = decideNoiseSuppression(true, [{ id: "nvidia", stage: "pre" }]);
    expect(noise.effective).toBe(false);
    expect(noise.suppressedByExternal).toBe(true);
    const html = renderToStaticMarkup(<RoutePanel {...base} noiseSuppression noise={noise} />);
    expect(html).not.toContain(WARN);
  });

  it("шумодав выключен — предупреждения нет", () => {
    const noise = decideNoiseSuppression(false, []);
    const html = renderToStaticMarkup(<RoutePanel {...base} noiseSuppression={false} noise={noise} />);
    expect(html).not.toContain(WARN);
  });
});

describe("вкладка «Маршрут»: подсказка про микрофон для Discord", () => {
  const noise = decideNoiseSuppression(false, []);
  it("голос идёт в динамики, а не в кабель — не советуем выбирать «CABLE Output», а честно предупреждаем", () => {
    const html = renderToStaticMarkup(<RoutePanel {...base} running virtualOnly={false} routeKind="speakers" noiseSuppression={false} noise={noise} />);
    expect(html).toContain("а не в виртуальный кабель");
    expect(html).not.toContain("выберите микрофон");
  });

  it("голос идёт в кабель — подсказка «в Discord выберите микрофон CABLE Output» показывается", () => {
    const html = renderToStaticMarkup(<RoutePanel {...base} running routeKind="virtual" sinkLabel="CABLE Input (VB-Audio Virtual Cable)" noiseSuppression={false} noise={noise} />);
    expect(html).toContain("CABLE Output (VB-Audio Virtual Cable)");
    expect(html).not.toContain("а не в виртуальный кабель");
  });
});

describe("вкладка «Маршрут»: замечания проверки 1.16.2", () => {
  const off = decideNoiseSuppression(false, []);

  it("шумодав при остановленном голосе — одно предупреждение, а не два", () => {
    const html = renderToStaticMarkup(<RoutePanel {...base} directEngine setDirectEngine={noop} noiseSuppression noise={decideNoiseSuppression(true, [])} />);
    expect(html.split("Шумоподавление браузера включено").length - 1).toBe(1);
    expect(html).toContain("прямой тракт не используется");
  });

  it("значок захвата не утверждает, что Equalizer APO работает", () => {
    const html = renderToStaticMarkup(<RoutePanel {...base} running captureMode="native" noiseSuppression={false} noise={off} />);
    expect(html).toContain("APO не обходится");
    expect(html).not.toContain("APO работает");
  });

  it("при остановленном голосе нет предупреждения о лишней обработке браузера", () => {
    const html = renderToStaticMarkup(<RoutePanel {...base} micProcessing={{ autoGainControl: true }} noiseSuppression={false} noise={off} />);
    expect(html).not.toContain("Браузер применил обработку");
  });
});

describe("вкладка «Маршрут»: отключённые устройства и имя микрофона (1.16.5)", () => {
  const noise = decideNoiseSuppression(false, []);
  const out = (deviceId: string, label: string) => ({ deviceId, label, kind: "audiooutput", groupId: deviceId }) as MediaDeviceInfo;

  it("при выводе в колонки их название не выдаётся за микрофон для других программ", () => {
    const html = renderToStaticMarkup(
      <RoutePanel {...base} running virtualOnly={false} routeKind="speakers" sinkLabel="Колонки (Realtek)" outputs={[out("s", "Колонки (Realtek)")]} noiseSuppression={false} noise={noise} />,
    );
    expect(html).toContain("будет «CABLE Output»");
    expect(html).not.toContain("будет «Колонки");
  });

  it("отключённое устройство прослушивания не выглядит как «по умолчанию»", () => {
    const html = renderToStaticMarkup(<RoutePanel {...base} monitor monitorId="gone" outputs={[out("s", "Наушники")]} noiseSuppression={false} noise={noise} />);
    expect(html).toContain("Выбранное устройство не подключено");
  });

  it("об отключённых микрофоне и выходе сказано прямо", () => {
    const html = renderToStaticMarkup(<RoutePanel {...base} running virtualOnly={false} outputId="gone" inputMissing outputMissing noiseSuppression={false} noise={noise} />);
    expect(html).toContain("микрофон сейчас не подключён");
    expect(html).toContain("голос идёт в системный выход по умолчанию");
  });
});

describe("вкладка «Маршрут»: пока голос не запущен, о нём не говорят как об идущем", () => {
  const noise = decideNoiseSuppression(false, []);
  const render = (running: boolean) =>
    renderToStaticMarkup(<RoutePanel {...base} running={running} virtualOnly={false} inputMissing outputMissing inputId="x" outputId="y" noiseSuppression={false} noise={noise} />);

  it("остановлено — «при запуске»", () => {
    const html = render(false);
    expect(html).toContain("при запуске голос возьмётся с другого");
    expect(html).toContain("при запуске голос пойдёт в системный выход");
  });

  it("запущено — настоящее время", () => {
    const html = render(true);
    expect(html).toContain("голос берётся с другого");
    expect(html).toContain("голос идёт в системный выход");
  });
});

describe("карточка маршрута не обещает кабель, когда голос идёт не в него", () => {
  const promise = "Весь голос уходит в виртуальный кабель";
  const html = (patch: Partial<Parameters<typeof RoutePanel>[0]>) =>
    renderToStaticMarkup(<RoutePanel {...base} noise={decideNoiseSuppression(false, [])} noiseSuppression={false} {...patch} />);

  it("кабель: обещание на месте", () => {
    // до запуска никуда ничего не «уходит» — обещание в будущем времени
    expect(html({})).toContain("После запуска весь голос пойдёт в виртуальный кабель");
    expect(html({})).not.toContain(promise);
    expect(html({ running: true, routeKind: "virtual" })).toContain(promise);
  });

  it.each([
    [{ running: true, routeKind: "speakers" as const, virtualOnly: false }, "Сейчас голос идёт не в кабель"],
    [{ virtualOnly: false }, "При запуске голос пойдёт в обычное устройство вывода"],
    [{ running: true, routeKind: "preview" as const }, "Сейчас тест"],
    [{ running: true, routeKind: "virtual" as const, muted: true }, "в кабель сейчас идёт тишина"],
    [{ running: true, routeKind: "virtual" as const, recovering: true }, "сейчас голос никуда не идёт"],
  ])("%o", (patch, text) => {
    const out = html(patch);
    expect(out).toContain(text);
    expect(out).not.toContain(promise);
  });
});

describe("«Маршрут» до доступа к микрофону не выдаёт неизвестное за отсутствие кабеля", () => {
  const html = (outputs: MediaDeviceInfo[]) =>
    renderToStaticMarkup(<RoutePanel {...base} outputs={outputs} noise={decideNoiseSuppression(false, [])} noiseSuppression={false} />);
  const dev = (label: string) => ({ deviceId: "a", label, groupId: "g", kind: "audiooutput" }) as MediaDeviceInfo;

  it.each([[[] as MediaDeviceInfo[]], [[dev("")]]])("устройства не названы — «ещё не проверен»", (outputs) => {
    expect(html(outputs)).toContain("кабель ещё не проверен");
    expect(html(outputs).toLowerCase()).not.toContain("кабель не найден");
  });

  it("названия видны, кабеля нет — тогда «не найден»", () => {
    expect(html([dev("Speakers")])).toContain("кабель не найден");
  });
});

describe("«Маршрут» называет тот кабель, который есть в системе (1.18.3)", () => {
  const dev = (deviceId: string, label: string, kind: MediaDeviceKind = "audiooutput") => ({ deviceId, label, kind, groupId: deviceId }) as MediaDeviceInfo;
  const speakers = dev("s", "Колонки (Realtek)");
  const vmIn = dev("vm", "VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)");
  const vmOut = dev("vmo", "VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)", "audioinput");
  const html = (patch: Partial<Parameters<typeof RoutePanel>[0]>) =>
    renderToStaticMarkup(<RoutePanel {...base} noise={decideNoiseSuppression(false, [])} noiseSuppression={false} {...patch} />);
  const onSpeakers = { running: true, virtualOnly: false, routeKind: "speakers" as const, sinkLabel: "Колонки (Realtek)" };

  it("с одним VoiceMeeter не советует выбрать несуществующий CABLE Input", () => {
    const out = html({ ...onSpeakers, outputs: [speakers, vmIn] });
    expect(out).toContain("выберите «VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)»");
    expect(out).not.toContain("CABLE Input»");
  });

  it("без кабеля сначала говорит его установить", () => {
    expect(html({ ...onSpeakers, outputs: [speakers] })).toContain("Сначала установите VB-CABLE");
    expect(html({ ...onSpeakers, outputs: [speakers, vmIn] })).not.toContain("Сначала установите");
  });

  it("в тесте не просит установить кабель, который уже есть", () => {
    const test = { running: true, routeKind: "preview" as const };
    expect(html({ ...test, outputs: [speakers, vmIn] })).toContain("Кабель уже есть");
    expect(html({ ...test, outputs: [speakers] })).toContain("установите кабель");
  });

  it("не предлагает микрофоном выход той же программы, в которую идёт голос", () => {
    const offer = "Найден обработанный микрофон";
    expect(html({ mics: [vmOut], outputs: [speakers, vmIn], outputId: "vm" })).not.toContain(offer);
    expect(html({ mics: [vmOut], outputs: [speakers], virtualOnly: false, outputId: "s" })).toContain(offer);
  });
});
