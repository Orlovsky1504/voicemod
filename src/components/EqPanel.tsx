import { useMemo, useRef, useState } from "react";
import {
  Band,
  EQ_PROFILES,
  EqState,
  FILTER_LABELS,
  FilterType,
  SHELF_Q,
  effectivePreamp,
  exportApoGraphic,
  exportApoParametric,
  hasGain,
  hasQ,
  importApo,
  includeSnippet,
  makeBand,
  MAX_BANDS,
  MAX_IMPORT_CHARS,
  peakGainDb,
  profileToState,
} from "@/audio/eq";
import { ApoMode } from "@/audio/apo";
import { EqGraph } from "./EqGraph";
import { Btn, Card, Select, Slider, Toggle } from "./ui";
import { cn } from "@/utils/cn";

interface Props {
  eq: EqState;
  setEq: (e: EqState) => void;
  apoMode: ApoMode;
  apoDevice: string;
  setApoDevice: (v: string) => void;
  getSpectrum: () => Uint8Array | null;
  sampleRate: number;
}

function download(name: string, text: string) {
  const blob = new Blob([text.replace(/\n/g, "\r\n")], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.style.display = "none";
  document.body.appendChild(a); // Firefox требует, чтобы ссылка была в DOM
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** navigator.clipboard недоступен вне безопасного контекста — не должно быть исключения. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const numCls = "w-full rounded-md border border-white/10 bg-zinc-900/80 px-2 py-1 text-right font-mono text-xs text-zinc-100 outline-none focus:border-violet-400 disabled:opacity-30";

/**
 * Числовое поле с черновиком: пока оно в фокусе, показывается то, что набирает пользователь
 * (можно стереть всё и ввести заново), а в профиль уходит значение, ограниченное диапазоном.
 */
function NumField({ value, min, max, step, disabled, onCommit }: { value: number; min: number; max: number; step: number; disabled?: boolean; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      className={numCls}
      value={draft ?? value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onChange={(e) => {
        const t = e.target.value;
        setDraft(t);
        const n = parseFloat(t);
        if (Number.isFinite(n)) onCommit(Math.min(max, Math.max(min, n)));
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

export function EqPanel({ eq, setEq, apoMode, apoDevice, setApoDevice, getSpectrum, sampleRate }: Props) {
  const [selected, setSelected] = useState<number | null>(eq.bands[0]?.id ?? null);
  const [format, setFormat] = useState<"param" | "graphic">("param");
  const [importText, setImportText] = useState("");
  const [msgs, setMsgs] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const update = (id: number, patch: Partial<Band>) =>
    setEq({ ...eq, bands: eq.bands.map((b) => (b.id === id ? { ...b, ...patch } : b)) });

  const addBand = () => {
    const b = makeBand({ freq: 1000, gain: 0, q: 1 });
    setEq({ ...eq, bands: [...eq.bands, b].slice(0, MAX_BANDS) });
    setSelected(b.id);
  };

  const apoText = useMemo(
    () => (format === "param" ? exportApoParametric(eq, { deviceName: apoDevice }) : exportApoGraphic(eq, { deviceName: apoDevice })),
    [eq, format, apoDevice]
  );

  const peak = peakGainDb(eq.bands);
  const pre = effectivePreamp(eq);

  const doImport = (text: string) => {
    const res = importApo(text);
    setMsgs(res.warnings);
    if (res.eq.bands.length) {
      setEq(res.eq);
      setSelected(res.eq.bands[0].id);
      setImportText("");
    }
  };

  return (
    <div className="space-y-4">
      <Card
        title="Профиль Equalizer APO"
        right={
          <div className="flex flex-wrap gap-1.5">
            {EQ_PROFILES.map((p) => (
              <button
                key={p.name}
                onClick={() => {
                  const s = profileToState(p);
                  setEq(s);
                  setSelected(s.bands[0]?.id ?? null);
                }}
                className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-zinc-300 transition hover:border-violet-400/60 hover:text-white"
              >
                {p.name}
              </button>
            ))}
          </div>
        }
      >
        <div className="mb-3 rounded-xl border border-emerald-400/20 bg-emerald-500/5 p-3 text-sm">
          <div className="text-emerald-200">Это профиль для Equalizer APO — звук в приложении им не обрабатывается</div>
          <div className="text-xs text-zinc-500">
            {apoMode === "after"
              ? "APO стоит на CABLE Output: кривая применяется к итоговому голосу после эффектов."
              : "APO стоит на микрофоне: кривая применяется к исходному сигналу до эффектов."}{" "}
            Настройте кривую, скачайте voicemod.txt и подключите его в APO. Серый спектр на графике — сигнал приложения (до APO); при включённом «Захвате результата APO» — реальный сигнал после APO.
          </div>
        </div>

        <EqGraph
          bands={eq.bands}
          selectedId={selected}
          onSelect={setSelected}
          onChange={update}
          getSpectrum={getSpectrum}
          sampleRate={sampleRate}
        />
        <p className="mt-1.5 text-xs text-zinc-500">Перетаскивайте точки: влево-вправо — частота, вверх-вниз — усиление.</p>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[560px] border-separate border-spacing-y-1 text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="w-8">№</th>
                <th className="w-10">Вкл</th>
                <th>Тип</th>
                <th className="w-24 text-right">Fc, Гц</th>
                <th className="w-20 text-right">Gain, дБ</th>
                <th className="w-20 text-right">Q</th>
                <th className="w-8"></th>
              </tr>
            </thead>
            <tbody>
              {eq.bands.map((b, i) => (
                <tr
                  key={b.id}
                  onClick={() => setSelected(b.id)}
                  className={cn("cursor-pointer rounded-lg", selected === b.id ? "bg-violet-500/15" : "hover:bg-white/5")}
                >
                  <td className="rounded-l-lg pl-2 font-mono text-xs text-zinc-400">{i + 1}</td>
                  <td>
                    <input type="checkbox" checked={b.enabled} onChange={(e) => update(b.id, { enabled: e.target.checked })} className="h-4 w-4 accent-fuchsia-500" />
                  </td>
                  <td className="pr-2">
                    <Select
                      value={b.type}
                      onChange={(v) => {
                        const t = v as FilterType;
                        update(b.id, { type: t, q: t === "LSC" || t === "HSC" ? SHELF_Q : b.q, gain: hasGain(t) ? b.gain : 0 });
                      }}
                      className="py-1 text-xs"
                    >
                      {(Object.keys(FILTER_LABELS) as FilterType[]).map((t) => (
                        <option key={t} value={t}>
                          {FILTER_LABELS[t]}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="pr-1">
                    <NumField value={b.freq} min={20} max={20000} step={1} onCommit={(v) => update(b.id, { freq: v })} />
                  </td>
                  <td className="pr-1">
                    <NumField value={b.gain} min={-24} max={24} step={0.5} disabled={!hasGain(b.type)} onCommit={(v) => update(b.id, { gain: v })} />
                  </td>
                  <td className="pr-1">
                    <NumField value={Math.round(b.q * 100) / 100} min={0.1} max={20} step={0.1} disabled={!hasQ(b.type)} onCommit={(v) => update(b.id, { q: v })} />
                  </td>
                  <td className="rounded-r-lg">
                    <button
                      title="Удалить полосу"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEq({ ...eq, bands: eq.bands.filter((x) => x.id !== b.id) });
                      }}
                      className="px-1 text-zinc-500 hover:text-red-400"
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Btn onClick={addBand} disabled={eq.bands.length >= MAX_BANDS}>+ Добавить полосу</Btn>
          <Btn variant="danger" onClick={() => setEq(profileToState(EQ_PROFILES[0]))}>Сбросить</Btn>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <Slider label="Preamp" value={eq.preamp} min={-24} max={12} step={0.5} unit=" дБ" digits={1} onChange={(v) => setEq({ ...eq, preamp: v })} />
            <div className="mt-2">
              <Toggle
                checked={eq.autoPreamp}
                onChange={(v) => setEq({ ...eq, autoPreamp: v })}
                label="Авто-преамп"
                hint="Вычитать пик АЧХ, чтобы не было клиппинга (как в AutoEQ/Peace)"
              />
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/20 p-3 text-sm text-zinc-300">
            <div className="flex justify-between"><span className="text-zinc-500">Пик АЧХ</span><span className="font-mono">{peak.toFixed(1)} дБ</span></div>
            <div className="flex justify-between"><span className="text-zinc-500">Итоговый Preamp</span><span className="font-mono text-fuchsia-300">{pre.toFixed(1)} дБ</span></div>
            <div className="flex justify-between"><span className="text-zinc-500">Полос активно</span><span className="font-mono">{eq.bands.filter((b) => b.enabled).length} / {eq.bands.length}</span></div>
          </div>
        </div>
      </Card>

      <Card title="Экспорт в Equalizer APO">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Устройство (необязательно, строка Device:)</label>
            <input
              value={apoDevice}
              onChange={(e) => setApoDevice(e.target.value)}
              maxLength={128}
              placeholder="например: CABLE Output  или  Микрофон (Realtek)"
              className="w-full rounded-lg border border-white/10 bg-zinc-900/80 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-400"
            />
          </div>
          <div className="flex items-end gap-1 rounded-lg border border-white/10 bg-black/20 p-1">
            {(["param", "graphic"] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFormat(f)}
                className={cn("rounded-md px-3 py-1.5 text-xs transition", format === f ? "bg-violet-500 text-white" : "text-zinc-400 hover:text-white")}
              >
                {f === "param" ? "Parametric" : "GraphicEQ"}
              </button>
            ))}
          </div>
        </div>

        <pre className="mt-3 max-h-56 overflow-auto rounded-xl border border-white/10 bg-black/40 p-3 font-mono text-xs leading-relaxed text-emerald-200/90">{apoText}</pre>

        <div className="mt-3 flex flex-wrap gap-2">
          <Btn variant="primary" onClick={() => download("voicemod.txt", apoText)}>⬇ Скачать voicemod.txt</Btn>
          <Btn
            onClick={async () => {
              if (!(await copyText(apoText))) {
                setMsgs(["Не удалось скопировать в буфер обмена — выделите текст вручную или скачайте файл."]);
                return;
              }
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? "✓ Скопировано" : "Копировать"}
          </Btn>
          <Btn onClick={() => void copyText(includeSnippet())} title="Строку нужно добавить в config.txt">
            Копировать «{includeSnippet()}»
          </Btn>
        </div>

        <ol className="mt-4 list-decimal space-y-1 pl-5 text-xs text-zinc-400">
          <li>Установите Equalizer APO и в Configurator отметьте нужное устройство (для микрофона — вкладка <b>Capture devices</b>).</li>
          <li>Скопируйте <code className="text-zinc-200">voicemod.txt</code> в <code className="text-zinc-200">C:\Program Files\EqualizerAPO\config\</code>.</li>
          <li>Добавьте строку <code className="text-zinc-200">Include: voicemod.txt</code> в конец <code className="text-zinc-200">config.txt</code> — изменения применяются на лету.</li>
        </ol>
      </Card>

      <Card title="Импорт конфига Equalizer APO">
        <p className="mb-2 text-xs text-zinc-400">Поддерживаются строки <code>Preamp:</code>, <code>Filter n: ON PK/LSC/HSC/LP/HP/NO …</code> и <code>GraphicEQ:</code>. Остальные директивы игнорируются.</p>
        <textarea
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          maxLength={MAX_IMPORT_CHARS}
          rows={4}
          placeholder={"Preamp: -4.0 dB\nFilter 1: ON PK Fc 120 Hz Gain 3.5 dB Q 1.0"}
          className="w-full rounded-xl border border-white/10 bg-black/30 p-3 font-mono text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-400"
        />
        <div className="mt-2 flex flex-wrap gap-2">
          <Btn variant="primary" disabled={!importText.trim()} onClick={() => doImport(importText)}>Применить текст</Btn>
          <Btn onClick={() => fileRef.current?.click()}>📂 Открыть .txt файл</Btn>
          <input
            ref={fileRef}
            type="file"
            accept=".txt,text/plain"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              if (f.size > MAX_IMPORT_CHARS) {
                setMsgs([`Файл слишком большой (${Math.round(f.size / 1024)} КБ). Максимум — ${Math.round(MAX_IMPORT_CHARS / 1000)} КБ.`]);
                return;
              }
              try {
                doImport(await f.text());
              } catch {
                setMsgs(["Не удалось прочитать файл."]);
              }
            }}
          />
        </div>
        {msgs.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-xs text-amber-300/90">
            {msgs.map((m, i) => <li key={i}>• {m}</li>)}
          </ul>
        )}
      </Card>
    </div>
  );
}
