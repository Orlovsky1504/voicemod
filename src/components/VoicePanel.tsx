import { useState } from "react";
import { DEFAULT_PARAMS, PRESETS, PRESET_CATEGORIES, PresetCategory, VoiceParams, airNoiseOn } from "@/audio/presets";
import { Btn, Card, Notice, Segmented, Slider } from "./ui";
import { cn } from "@/utils/cn";

interface Props {
  params: VoiceParams;
  setParams: (p: VoiceParams) => void;
  presetId: string | null;
  onPreset: (id: string) => void;
  /** Сброс всех параметров (выбирается пресет «Оригинал»). */
  onReset: () => void;
  /** Вернуть настройки, подобранные вручную, которые заменил пресет или сброс (нет — возвращать нечего). */
  onRestore?: () => void;
  /** Включена кнопка «Эффекты выкл.» — выбранный голос не слышен. */
  bypass?: boolean;
  onEnableEffects?: () => void;
  /** Голос запущен: иначе сейчас не слышно ничего. */
  running?: boolean;
  /** Микрофон выключен кнопкой: сейчас не слышно ничего, даже обычного голоса. */
  muted?: boolean;
  /** Устройство звука пропало, идёт восстановление: сейчас никуда ничего не идёт. */
  recovering?: boolean;
}

/** Выбранная категория переживает уход в другой раздел: раньше список каждый раз возвращался на «Все». */
let lastCategory: PresetCategory | "all" = "all";

export function VoicePanel({ params, setParams, presetId, onPreset, onReset, onRestore, bypass = false, onEnableEffects, running = false, muted = false, recovering = false }: Props) {
  const [cat, setCatState] = useState(lastCategory);
  const setCat = (next: PresetCategory | "all") => {
    lastCategory = next;
    setCatState(next);
  };
  const set = (patch: Partial<VoiceParams>) => setParams({ ...params, ...patch });
  const list = PRESETS.filter((p) => cat === "all" || p.category === cat);
  const current = PRESETS.find((p) => p.id === presetId);
  // идёт ли звук прямо сейчас — только тогда можно писать «идёт»
  const sounding = running && !recovering;
  const later = recovering ? "после восстановления устройства" : "после запуска";
  // с «Оригиналом» эффекты нечего выключать: «ваш обычный голос, а не выбранный» противоречило само себе
  const notChosen = presetId === "original" ? "" : ", а не выбранный";

  return (
    <div className="space-y-5">
      {bypass && (
        <Notice tone="warn" className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {muted
              ? `Эффекты выключены, и микрофон тоже: сейчас идёт тишина. Когда включите микрофон, пойдёт ваш обычный голос${notChosen}.`
              : `Эффекты выключены: ${sounding ? "сейчас идёт" : `${later} пойдёт`} ваш обычный голос${notChosen}.`}
          </span>
          <Btn className="!px-2.5 !py-1 !text-xs" onClick={onEnableEffects}>Включить эффекты</Btn>
        </Notice>
      )}
      <Card
        title="Голос"
        subtitle={current ? `Выбрано: ${current.name} — ${current.hint}` : "Свои настройки — подберите ползунками ниже"}
        right={<Segmented value={cat} onChange={setCat} options={PRESET_CATEGORIES.map((c) => ({ id: c.id, label: c.name }))} size="sm" />}
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {list.map((p) => {
            const on = presetId === p.id;
            return (
              <button
                key={p.id}
                onClick={() => onPreset(p.id)}
                aria-pressed={on}
                className={cn(
                  "group relative flex flex-col items-start rounded-xl border p-3.5 text-left transition",
                  on ? "border-accent/70 bg-accent/[0.12] shadow-lg shadow-accent/10" : "border-white/[0.08] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.06]"
                )}
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/[0.06] text-2xl transition group-hover:scale-105">{p.emoji}</span>
                <span className="mt-2.5 block text-sm font-semibold text-zinc-100">{p.name}</span>
                <span className="block text-[11px] leading-tight text-zinc-500">{p.hint}</span>
                {on && <span className="absolute right-3 top-3 h-2 w-2 rounded-full bg-accent-2" />}
              </button>
            );
          })}
        </div>
        {onRestore && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-zinc-500">
            <Btn className="!px-2.5 !py-1 !text-xs" onClick={onRestore}>↩ Вернуть мои настройки</Btn>
            <span>то, что вы подбирали ползунками, сохранено</span>
          </div>
        )}
      </Card>

      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-5">
          <Card
            title="Тон"
            subtitle="Высота и характер голоса. Двойной клик по ползунку — сброс"
            right={<Btn className="!px-2.5 !py-1 text-xs" onClick={onReset} title="Высота, эффекты, рация, эхо, реверб и выходная громкость. Усиление микрофона и подавитель щелчков не меняются">Сбросить голос</Btn>}
          >
            <div className="space-y-5">
              <Slider label="Высота голоса" value={params.pitch} min={-12} max={12} step={0.1} digits={1} unit=" п/т" defaultValue={DEFAULT_PARAMS.pitch} onChange={(v) => set({ pitch: v })} hint="Полутоны" />
              <Slider label="Робот (кольцевая модуляция)" value={params.robot} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.robot} onChange={(v) => set({ robot: v })} />
              <Slider label="Частота модуляции" value={params.robotFreq} min={10} max={400} step={1} digits={0} unit=" Гц" defaultValue={DEFAULT_PARAMS.robotFreq} onChange={(v) => set({ robotFreq: v })} inactive={params.robot <= 0.001} hint={params.robot <= 0.001 ? "Не слышно, пока «Робот» на нуле" : undefined} />
              <Slider label="Искажение" value={params.distortion} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.distortion} onChange={(v) => set({ distortion: v })} />
            </div>
          </Card>

          <Card
            title="Рация"
            subtitle={
              airNoiseOn(params, bypass) && muted
                ? sounding
                  ? "«Микрофон выкл.» сейчас глушит и шум эфира. С включённым микрофоном он идёт постоянно, даже когда вы молчите"
                  : `«Микрофон выкл.» заглушит и шум эфира. С включённым микрофоном он ${later} идёт постоянно, даже когда вы молчите`
                : airNoiseOn(params, bypass)
                ? `Шум эфира ${sounding ? "идёт" : `${later} пойдёт`} постоянно — его слышно, даже когда вы молчите. Убрать: ползунок «Шум эфира» на ноль`
                : "Узкая полоса, сжатие и шум эфира — как «415 база, ответьте»"
            }
          >
            <div className="space-y-5">
              <Slider label="Фильтр рации" value={params.radioBand} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.radioBand} onChange={(v) => set({ radioBand: v })} hint="Полоса 400–2800 Гц" />
              <Slider label="Шум эфира" value={params.radioNoise} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.radioNoise} onChange={(v) => set({ radioNoise: v })} hint="Шипение и треск" />
            </div>
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="Эхо" subtitle={params.echoMix <= 0.001 ? "Выключено: поднимите «Микс», чтобы услышать задержку и повторы" : "Повторы голоса"}>
            <div className="space-y-5">
              <Slider label="Микс" value={params.echoMix} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.echoMix} onChange={(v) => set({ echoMix: v })} />
              <Slider label="Задержка" value={params.echoTime} min={0.05} max={1} step={0.01} unit=" с" defaultValue={DEFAULT_PARAMS.echoTime} onChange={(v) => set({ echoTime: v })} inactive={params.echoMix <= 0.001} />
              <Slider label="Повторы" value={params.echoFeedback} min={0} max={0.9} step={0.01} defaultValue={DEFAULT_PARAMS.echoFeedback} onChange={(v) => set({ echoFeedback: v })} inactive={params.echoMix <= 0.001} />
            </div>
          </Card>
          <Card title="Реверберация и выход" subtitle={params.reverbMix <= 0.001 ? "Реверберация выключена: «Размер» слышен только при «Миксе» выше нуля" : "Объём помещения и итоговая громкость"}>
            <div className="space-y-5">
              <Slider label="Микс" value={params.reverbMix} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.reverbMix} onChange={(v) => set({ reverbMix: v })} />
              <Slider label="Размер" value={params.reverbSize} min={0.3} max={4} step={0.1} digits={1} unit=" с" defaultValue={DEFAULT_PARAMS.reverbSize} onChange={(v) => set({ reverbSize: v })} inactive={params.reverbMix <= 0.001} />
              <Slider label="Выходная громкость" value={params.outGain} min={-24} max={12} step={0.5} digits={1} unit=" дБ" defaultValue={DEFAULT_PARAMS.outGain} onChange={(v) => set({ outGain: v })} />
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
