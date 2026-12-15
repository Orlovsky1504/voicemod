import { DEFAULT_PARAMS, PRESETS, VoiceParams } from "@/audio/presets";
import { Btn, Card, Slider } from "./ui";
import { cn } from "@/utils/cn";

interface Props {
  params: VoiceParams;
  setParams: (p: VoiceParams) => void;
  presetId: string | null;
  onPreset: (id: string) => void;
}

export function VoicePanel({ params, setParams, presetId, onPreset }: Props) {
  const set = (patch: Partial<VoiceParams>) => setParams({ ...params, ...patch });
  return (
    <div className="space-y-4">
      <Card title="Голоса">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => onPreset(p.id)}
              className={cn(
                "group relative overflow-hidden rounded-xl border p-3 text-left transition",
                presetId === p.id
                  ? "border-fuchsia-400/70 bg-gradient-to-br from-violet-600/30 to-fuchsia-600/30 shadow-lg shadow-fuchsia-500/10"
                  : "border-white/10 bg-white/[0.03] hover:border-violet-400/40 hover:bg-white/[0.07]"
              )}
            >
              <div className="text-2xl transition group-hover:scale-110">{p.emoji}</div>
              <div className="mt-1 text-sm font-semibold text-zinc-100">{p.name}</div>
              <div className="text-[11px] leading-tight text-zinc-400">{p.hint}</div>
            </button>
          ))}
        </div>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Тон" right={<Btn className="!py-1 text-xs" onClick={() => setParams({ ...DEFAULT_PARAMS })}>Сбросить всё</Btn>}>
          <div className="space-y-4">
            <Slider label="Высота голоса" value={params.pitch} min={-12} max={12} step={0.1} digits={1} unit=" пт" defaultValue={DEFAULT_PARAMS.pitch} onChange={(v) => set({ pitch: v })} hint="Полутоны. Двойной клик — сброс" />
            <Slider label="Робот (кольцевая модуляция)" value={params.robot} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.robot} onChange={(v) => set({ robot: v })} />
            <Slider label="Частота модуляции" value={params.robotFreq} min={10} max={400} step={1} digits={0} unit=" Гц" defaultValue={DEFAULT_PARAMS.robotFreq} onChange={(v) => set({ robotFreq: v })} />
            <Slider label="Искажение" value={params.distortion} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.distortion} onChange={(v) => set({ distortion: v })} />
          </div>
        </Card>

        <Card title="Пространство">
          <div className="space-y-4">
            <Slider label="Эхо — микс" value={params.echoMix} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.echoMix} onChange={(v) => set({ echoMix: v })} />
            <Slider label="Эхо — задержка" value={params.echoTime} min={0.05} max={1} step={0.01} unit=" с" defaultValue={DEFAULT_PARAMS.echoTime} onChange={(v) => set({ echoTime: v })} />
            <Slider label="Эхо — повторы" value={params.echoFeedback} min={0} max={0.9} step={0.01} defaultValue={DEFAULT_PARAMS.echoFeedback} onChange={(v) => set({ echoFeedback: v })} />
            <Slider label="Реверб — микс" value={params.reverbMix} min={0} max={1} step={0.01} defaultValue={DEFAULT_PARAMS.reverbMix} onChange={(v) => set({ reverbMix: v })} />
            <Slider label="Реверб — размер" value={params.reverbSize} min={0.3} max={4} step={0.1} digits={1} unit=" с" defaultValue={DEFAULT_PARAMS.reverbSize} onChange={(v) => set({ reverbSize: v })} />
            <Slider label="Выходная громкость" value={params.outGain} min={-24} max={12} step={0.5} digits={1} unit=" дБ" defaultValue={DEFAULT_PARAMS.outGain} onChange={(v) => set({ outGain: v })} />
          </div>
        </Card>
      </div>
    </div>
  );
}
