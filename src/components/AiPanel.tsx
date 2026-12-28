// Раздел «AI-голоса»: нейросетевые голоса RVC через сервер MMVCServerSIO. Только Windows-приложение.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge, Btn, Card, Field, Meter, Notice, Select, Slider, Toggle } from "@/components/ui";
import { detectProcessor } from "@/audio/external";
import { errorText } from "@/utils/desktop";
import { readJson, writeJson } from "@/utils/safe";
import { cn } from "@/utils/cn";
import {
  APPLY_ORDER, CHUNKS, EXTRAS, F0_DETECTORS, RvcDevice, RvcInfo, RvcSettings, RvcStatus, bestGpu, browserDeviceId,
  chunkMs, createBusyStore, deviceKey, pickInput, pickOutput, readSocketFrame, rvcExportOnnx, rvcImportModel, rvcInfo, rvcPickServer,
  rvcSet, rvcStart, rvcStatus, rvcStop, sanitizeRvcSaved, serverGpus, slotSwitchValue, socketUrl,
} from "@/utils/rvc";

const STORE_KEY = "voicemod-studio-rvc-v1";
// вне компонента: долгая операция не должна «забываться», если уйти на другую вкладку и вернуться
const jobs = createBusyStore();

export function AiPanel({ builtinRunning, onStopBuiltin }: { builtinRunning: boolean; onStopBuiltin: () => Promise<void> }) {
  const [saved, setSaved] = useState(() => sanitizeRvcSaved(readJson(STORE_KEY)));
  const savedRef = useRef(saved);
  const update = useCallback((patch: Partial<typeof saved>) => {
    savedRef.current = { ...savedRef.current, ...patch };
    setSaved(savedRef.current);
    writeJson(STORE_KEY, savedRef.current);
  }, []);

  const [status, setStatus] = useState<RvcStatus | null>(null);
  const [info, setInfo] = useState<RvcInfo | null>(null);
  const busy = useSyncExternalStore(jobs.subscribe, jobs.get);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [presetName, setPresetName] = useState("");

  const run = useCallback(async (label: string, job: () => Promise<void>) => {
    jobs.set(label);
    setError("");
    setNote("");
    try {
      await job();
    } catch (e) {
      setError(errorText(e));
    } finally {
      jobs.set("");
    }
  }, []);

  // состояние сервера опрашивается: он грузится десятки секунд и может упасть сам
  const refresh = useCallback(async () => {
    try {
      setStatus(await rvcStatus());
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 2000);
    return () => clearInterval(t);
  }, [refresh]);

  const reachable = !!status?.reachable;
  const loaded = !!info;
  useEffect(() => {
    if (!reachable) {
      setInfo(null);
      return;
    }
    if (loaded) return;
    let alive = true;
    const load = () => void rvcInfo().then((i) => alive && setInfo(i), () => {});
    load();
    const t = setInterval(load, 3000);
    return () => { alive = false; clearInterval(t); };
  }, [reachable, loaded]);

  const wasBusy = useRef(!!busy);
  useEffect(() => {
    if (wasBusy.current && !busy && reachable) void rvcInfo().then(setInfo, () => {});
    wasBusy.current = !!busy;
  }, [busy, reachable]);

  const directml = !!status?.directml;

  // пока пользователь не выбрал сам, берётся лучшая видеокарта из тех, что видит сервер
  useEffect(() => {
    if (!info || savedRef.current.gpuChosen) return;
    const gpu = bestGpu(serverGpus(info.gpus, directml));
    if (gpu !== savedRef.current.settings.gpu) update({ settings: { ...savedRef.current.settings, gpu } });
  }, [info, directml, update]);

  const builtinRef = useRef(builtinRunning);
  builtinRef.current = builtinRunning;

  // встроенный голос запустили (кнопкой в шапке): поток сервера выключает App, здесь меняются только кнопки
  useEffect(() => {
    if (builtinRunning) setInfo((i) => i && { ...i, streaming: false });
  }, [builtinRunning]);

  // ползунки шлют значения чаще, чем сервер успевает их принять: по каждой настройке уходит только последнее
  const pending = useRef(new Map<keyof RvcSettings, string | number | boolean>());
  const flushing = useRef<Promise<void> | null>(null);
  const flush = useCallback(() => {
    flushing.current ??= (async () => {
      try {
        while (pending.current.size) {
          const [key, value] = pending.current.entries().next().value!;
          pending.current.delete(key);
          setInfo(await rvcSet(key, value));
        }
      } catch (e) {
        pending.current.clear();
        setError(errorText(e));
      } finally {
        flushing.current = null;
      }
    })();
    return flushing.current;
  }, []);

  // значение читается перед каждой отправкой: ползунок, сдвинутый во время загрузки, не откатывается назад
  const applyAll = async () => {
    await flushing.current;
    pending.current.clear();
    let last: RvcInfo | null = null;
    for (const key of APPLY_ORDER) last = await rvcSet(key, savedRef.current.settings[key]);
    setInfo(last);
  };

  const s = saved.settings;
  const active = info?.activeSlot ?? null;
  const change = <K extends keyof RvcSettings>(key: K, value: RvcSettings[K]) => {
    update({ settings: { ...savedRef.current.settings, [key]: value } });
    if (!info || active === null) return; // применится при выборе модели
    if (key === "gpu") {
      void run("Переключаю устройство вычислений…", () => applyAll());
      return;
    }
    pending.current.set(key, value);
    void flush();
  };

  const selectModel = (slot: number) =>
    run("Загружаю модель…", async () => {
      await rvcSet("modelSlotIndex", slotSwitchValue(slot));
      await applyAll();
    });

  const input = info ? pickInput(info.inputs, saved.input) : undefined;
  const output = info ? pickOutput(info.outputs, saved.output) : undefined;
  const monitor = info?.outputs.find((d) => deviceKey(d) === saved.monitor);
  const streaming = !!info?.streaming;

  const startStream = () =>
    run("Запускаю поток…", async () => {
      if (!input || !output || active === null) return;
      await onStopBuiltin();
      await applyAll();
      await rvcSet("enableServerAudio", 1);
      await rvcSet("serverAudioSampleRate", 48000);
      await rvcSet("serverInputDeviceId", input.index);
      await rvcSet("serverOutputDeviceId", output.index);
      await rvcSet("serverMonitorDeviceId", monitor?.index ?? -1);
      // пока грузилась модель, могли запустить встроенный голос — тогда AI-поток не включаем
      if (builtinRef.current) return;
      setInfo(await rvcSet("serverAudioStated", 1));
      if (builtinRef.current) setInfo(await rvcSet("serverAudioStated", 0));
    });
  const stopStream = () => run("Останавливаю поток…", async () => setInfo(await rvcSet("serverAudioStated", 0)));

  const changeDevice = (field: "input" | "output" | "monitor", key: string) => {
    update({ [field]: key });
    if (!streaming || !info) return;
    const index = field === "input" ? pickInput(info.inputs, key)?.index
      : field === "output" ? pickOutput(info.outputs, key)?.index
      : info.outputs.find((d) => deviceKey(d) === key)?.index ?? -1;
    if (index === undefined) return void stopStream();
    const setting = { input: "serverInputDeviceId", output: "serverOutputDeviceId", monitor: "serverMonitorDeviceId" }[field];
    void run("Меняю устройство…", async () => setInfo(await rvcSet(setting, index)));
  };

  // время обработки приходит по WebSocket, пока идёт поток
  const [inferenceMs, setInferenceMs] = useState<number | null>(null);
  const port = status?.port;
  useEffect(() => {
    setInferenceMs(null);
    if (!streaming || !port) return;
    const ws = new WebSocket(socketUrl(port));
    let shownAt = 0;
    ws.onmessage = (e) => {
      const step = readSocketFrame(e.data);
      if (step.reply) ws.send(step.reply);
      if (step.inferenceMs !== undefined && performance.now() - shownAt > 300) {
        shownAt = performance.now();
        setInferenceMs(step.inferenceMs);
      }
    };
    return () => ws.close();
  }, [streaming, port]);

  const meters = useLevels(streaming, input?.name ?? "", output?.name ?? "");

  const savePreset = () => {
    const name = presetName.trim().slice(0, 40);
    if (!name) return;
    const model = info?.models.find((m) => m.slot === active)?.name ?? "";
    update({ presets: [...savedRef.current.presets.filter((p) => p.name !== name), { name, model, settings: savedRef.current.settings }] });
    setPresetName("");
  };
  const loadPreset = (name: string) => {
    const preset = savedRef.current.presets.find((p) => p.name === name);
    if (!preset) return;
    // видеокарта — свойство компьютера, а не голоса
    const settings = { ...preset.settings, gpu: savedRef.current.settings.gpu };
    update({ settings });
    const model = info?.models.find((m) => m.name === preset.model);
    if (model) void selectModel(model.slot);
    else if (info && active !== null) void run("Применяю пресет…", applyAll);
    if (preset.model && info && !model) setError(`Модель «${preset.model}» не найдена на сервере — применены только параметры.`);
  };

  const exportOnnx = () =>
    run("Экспортирую в ONNX…", async () => {
      let path: string | null;
      try {
        path = await rvcExportOnnx();
      } finally {
        // при экспорте сервер пересоздаёт модель и сбрасывает TUNE, INDEX и Protect — возвращаем свои
        await applyAll();
      }
      if (path) setNote(`ONNX-модель сохранена: ${path}. Чтобы использовать её, добавьте этот файл кнопкой «➕ Добавить».`);
    });

  const processed = info?.inputs.filter((d) => detectProcessor(d.name)) ?? [];
  const gpus = serverGpus(info?.gpus ?? [], directml);
  const gpu = gpus.find((g) => g.id === s.gpu);
  const activeIsPth = info?.models.find((m) => m.slot === active)?.isOnnx === false;
  const overload = inferenceMs !== null && inferenceMs > chunkMs(s.serverReadChunkSize);
  const locked = !!busy;

  return (
    <div className="space-y-4">
      <Card
        title="Сервер AI-голосов (RVC)"
        subtitle="MMVCServerSIO из проекта w-okada/voice-changer: подходит официальная сборка или облегчённая (lite, DirectML)"
        right={<Badge tone={reachable ? "ok" : status?.owned ? "warn" : "neutral"}>{reachable ? "работает" : status?.owned ? "загружается…" : "остановлен"}</Badge>}
      >
        <div className="flex flex-wrap gap-2">
          <Btn onClick={() => void run("Открываю диалог…", async () => { await rvcPickServer(); await refresh(); })} disabled={locked}>
            Указать папку сервера
          </Btn>
          {reachable || status?.owned ? (
            <Btn variant="danger" disabled={locked} onClick={() => void run("Останавливаю сервер…", async () => {
              try { await rvcStop(); } finally { await refresh(); }
            })}>
              Остановить сервер
            </Btn>
          ) : (
            <Btn variant="primary" disabled={locked || !status?.exePath} onClick={() => void run("Запускаю сервер…", async () => { await rvcStart(); await refresh(); })}>
              Запустить сервер
            </Btn>
          )}
        </div>
        <p className="mt-3 break-all text-xs text-zinc-500">
          {status?.exePath ?? "Распакуйте облегчённую сборку MMVCServerSIO_lite_directml.7z (как получить — в docs/AI-ГОЛОСА.md) и укажите эту папку."}
        </p>
        {status?.owned && !reachable && (
          <Notice className="mt-3">Первый запуск может идти несколько минут: сервер скачивает базовые модели. У официальной сборки есть своё окно: его можно свернуть, но не закрывать — вместе с ним выключится сервер.</Notice>
        )}
        {reachable && (
          <Notice tone="warn" className="mt-3">MMVCServerSIO принимает подключения со всей локальной сети. Если Windows спросит про брандмауэр, не разрешайте доступ в общественных сетях.</Notice>
        )}
        {!!status?.logTail && (
          <details className="mt-3">
            <summary className="cursor-pointer text-xs text-zinc-400">Лог сервера</summary>
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-xl bg-black/50 p-3 text-[10px] text-zinc-400">{status.logTail}</pre>
          </details>
        )}
      </Card>

      {busy && <Notice>{busy}</Notice>}
      {error && <Notice tone="bad">{error}</Notice>}
      {note && <Notice tone="ok">{note}</Notice>}

      {info && (
        <>
          <Card
            title="Голосовые модели"
            subtitle="Модель .pth (или .onnx) и, по желанию, файл .index"
            right={<Btn disabled={locked} onClick={() => void run("Копирую модель на сервер…", async () => { const i = await rvcImportModel(); if (i) setInfo(i); })}>➕ Добавить</Btn>}
          >
            {info.models.length === 0 && <p className="text-xs text-zinc-500">Моделей пока нет.</p>}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {info.models.map((m) => (
                <button
                  key={m.slot}
                  type="button"
                  disabled={locked}
                  aria-pressed={m.slot === active}
                  onClick={() => void selectModel(m.slot)}
                  className={cn(
                    "flex flex-col items-center gap-2 rounded-xl border p-3 text-center transition disabled:opacity-40",
                    m.slot === active ? "border-accent bg-accent/15" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.08]",
                  )}
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-accent to-accent-2 text-lg font-bold text-ink-950">
                    {m.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="w-full truncate text-xs text-zinc-200" title={m.name}>{m.name}</span>
                  <span className="text-[10px] text-zinc-500">{m.isOnnx ? "ONNX" : "PyTorch"}{m.hasIndex ? " · index" : ""}</span>
                </button>
              ))}
            </div>
            <div className="mt-3">
              <Btn disabled={locked || active === null || !!info.models.find((m) => m.slot === active)?.isOnnx}
                onClick={() => void exportOnnx()}>
                Экспорт в ONNX
              </Btn>
            </div>
            {directml && activeIsPth && (
              <Notice tone="warn" className="mt-2">Эта сборка считает модели .pth на процессоре. Нажмите «Экспорт в ONNX» и добавьте полученный файл — он пойдёт на видеокарту.</Notice>
            )}
          </Card>

          <Card title="Звук" subtitle="Микрофон и вывод открывает сам сервер. В Discord / игре выберите микрофоном CABLE Output">
            <div className="grid gap-3 sm:grid-cols-3">
              <DeviceField label="Микрофон" list={info.inputs} value={input} onChange={(k) => changeDevice("input", k)} disabled={locked} empty="— выберите —" />
              <DeviceField label="Вывод (CABLE Input)" list={info.outputs} value={output} onChange={(k) => changeDevice("output", k)} disabled={locked} empty="— выберите —" />
              <DeviceField label="Слушать себя" list={info.outputs} value={monitor} onChange={(k) => changeDevice("monitor", k)} disabled={locked} empty="выключено" />
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {streaming ? (
                <Btn variant="danger" disabled={locked} onClick={() => void stopStream()}>■ Стоп</Btn>
              ) : (
                <Btn variant="primary" disabled={locked || active === null || !input || !output} onClick={() => void startStream()}>▶ Старт</Btn>
              )}
              {active === null && <span className="text-xs text-zinc-500">сначала выберите модель</span>}
              {!output && <span className="text-xs text-amber-300">кабель не найден — установите VB-CABLE (раздел «Маршрут») или выберите выход сами</span>}
            </div>
          </Card>

          {streaming && (
            <Card title="Мониторинг">
              <div className="space-y-2">
                <Meter label="Микрофон" getValue={meters.input} active />
                {meters.hasOutput && <Meter label="Из кабеля" getValue={meters.output} active />}
              </div>
              <p className="mt-3 font-mono text-xs text-cyan-300">
                блок {Math.round(chunkMs(s.serverReadChunkSize))} мс · обработка {inferenceMs === null ? "—" : `${Math.round(inferenceMs)} мс`} · задержка от{" "}
                {Math.round(chunkMs(s.serverReadChunkSize) + (inferenceMs ?? 0))} мс (без буферов Windows)
              </p>
              {overload && <Notice tone="warn" className="mt-2">Обработка дольше блока — звук будет рваться. Увеличьте CHUNK или выберите GPU.</Notice>}
              {inferenceMs === null && <p className="mt-1 text-[11px] text-zinc-500">Если время не появляется — сервер не смог открыть устройства: посмотрите лог и выберите устройства с пометкой MME.</p>}
            </Card>
          )}
        </>
      )}

      <Card title="Параметры" subtitle={gpu ? (gpu.memory ? `${gpu.name} (${(gpu.memory / 1073741824).toFixed(0)} ГБ)` : gpu.name) : info && !gpus.length ? "CUDA-видеокарта не найдена — расчёт на процессоре" : undefined}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Slider label="GAIN in" value={s.serverInputAudioGain} min={0} max={4} step={0.1} digits={1} defaultValue={1} unit="×" onChange={(v) => change("serverInputAudioGain", v)} />
          <Slider label="GAIN out" value={s.serverOutputAudioGain} min={0} max={4} step={0.1} digits={1} defaultValue={1} unit="×" onChange={(v) => change("serverOutputAudioGain", v)} />
          <Slider label="TUNE (тон)" value={s.tran} min={-24} max={24} step={1} digits={0} hint="Мужской → женский обычно +12, женский → мужской −12" onChange={(v) => change("tran", v)} />
          <Slider label="INDEX" value={s.indexRatio} min={0} max={1} step={0.05} hint="Насколько тембр подтягивается к файлу .index" onChange={(v) => change("indexRatio", v)} />
          <Slider label="Protect (согласные)" value={s.protect} min={0} max={0.5} step={0.01} defaultValue={0.5} onChange={(v) => change("protect", v)} />
          <Slider label="S.Thresh (порог тишины)" value={s.silentThreshold} min={0} max={0.01} step={0.00001} digits={5} defaultValue={0.00001} hint="Тише порога — тишина на выходе: простое шумоподавление в паузах" onChange={(v) => change("silentThreshold", v)} />
          <Field label="Определение высоты голоса (F0)">
            <Select value={s.f0Detector} onChange={(v) => change("f0Detector", v)}>
              {F0_DETECTORS.filter((f) => !directml || f.id !== "crepe").map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </Select>
          </Field>
          <Field label="Вычисления">
            <Select value={String(s.gpu)} onChange={(v) => { update({ gpuChosen: true }); change("gpu", Number(v)); }}>
              <option value="-1">Процессор (медленно)</option>
              {gpus.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </Select>
          </Field>
          <Field label="CHUNK (блок)" hint="Меньше — меньше задержка, но выше нагрузка">
            <Select value={String(s.serverReadChunkSize)} onChange={(v) => change("serverReadChunkSize", Number(v))}>
              {CHUNKS.map((c) => <option key={c} value={c}>{c} — {Math.round(chunkMs(c))} мс</option>)}
            </Select>
          </Field>
          <Field label="EXTRA (контекст)" hint="Больше — чище, но тяжелее">
            <Select value={String(s.extraConvertSize)} onChange={(v) => change("extraConvertSize", Number(v))}>
              {EXTRAS.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
        </div>
        <div className="mt-4">
          <Toggle label="Пропускать голос без изменения" checked={s.passThrough} onChange={(v) => change("passThrough", v)} />
        </div>
        <p className="mt-3 text-[11px] leading-relaxed text-zinc-500">
          Отдельного шумодава в этом режиме у сервера нет. Помогают порог тишины и обработанный микрофон (NVIDIA Broadcast, Krisp) на входе.
          {processed.length > 0 && ` Найден: ${processed[0].name}.`}
        </p>
      </Card>

      <Card title="Пресеты AI-голоса" subtitle="Модель и параметры одним нажатием">
        <div className="flex gap-2">
          <input
            value={presetName}
            maxLength={40}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder="Название"
            aria-label="Название пресета"
            className="min-w-0 flex-1 rounded-xl border border-white/10 bg-ink-900 px-3 py-2 text-sm outline-none focus:border-accent"
          />
          <Btn onClick={savePreset} disabled={!presetName.trim()}>Сохранить</Btn>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {saved.presets.map((p) => (
            <span key={p.name} className="flex gap-1">
              <Btn disabled={locked} onClick={() => loadPreset(p.name)} title={p.model}>{p.name}</Btn>
              <Btn variant="danger" title={`Удалить пресет «${p.name}»`} onClick={() => update({ presets: savedRef.current.presets.filter((x) => x.name !== p.name) })}>×</Btn>
            </span>
          ))}
        </div>
      </Card>
    </div>
  );
}

function DeviceField({ label, list, value, onChange, disabled, empty }: {
  label: string; list: RvcDevice[]; value: RvcDevice | undefined; onChange: (key: string) => void; disabled: boolean; empty: string;
}) {
  return (
    <Field label={label}>
      <Select value={value ? deviceKey(value) : ""} onChange={(v) => !disabled && onChange(v)}>
        <option value="">{empty}</option>
        {list.map((d) => <option key={d.index} value={deviceKey(d)}>{d.name} · {d.hostAPI.replace("Windows ", "")}</option>)}
      </Select>
    </Field>
  );
}

/** Уровни для индикаторов: сервер их не сообщает, поэтому приложение само слушает микрофон и выход кабеля. */
function useLevels(active: boolean, inputName: string, outputName: string) {
  const levels = useRef({ input: 0, output: 0 });
  const [hasOutput, setHasOutput] = useState(false);
  useEffect(() => {
    setHasOutput(false);
    if (!active || !navigator.mediaDevices?.getUserMedia) return;
    let dead = false;
    const ctx = new AudioContext();
    const streams: MediaStream[] = [];
    const timers: ReturnType<typeof setInterval>[] = [];
    const listen = async (deviceId: string, key: "input" | "output") => {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (dead) return stream.getTracks().forEach((t) => t.stop());
      streams.push(stream);
      const analyser = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      timers.push(setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        levels.current[key] = Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length);
      }, 50));
      if (key === "output") setHasOutput(true);
    };
    void (async () => {
      const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
      const mic = browserDeviceId(all, inputName);
      // «CABLE Input» (куда пишет сервер) слышен на парном устройстве записи «CABLE Output»
      const cable = /cable.*input/i.test(outputName)
        ? all.find((d) => /cable.*output/i.test(d.label) && d.deviceId !== "default" && d.deviceId !== "communications")?.deviceId
        : undefined;
      if (mic) await listen(mic, "input").catch(() => {});
      if (cable) await listen(cable, "output");
    })().catch(() => {}); // индикаторы необязательны: без них поток идёт как обычно
    return () => {
      dead = true;
      timers.forEach(clearInterval);
      streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
      void ctx.close();
    };
  }, [active, inputName, outputName]);
  const input = useCallback(() => levels.current.input, []);
  const output = useCallback(() => levels.current.output, []);
  return { input, output, hasOutput };
}
