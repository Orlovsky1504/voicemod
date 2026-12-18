import { Badge, Card, Meter, Spectrum, StatusDot } from "./ui";

interface Props {
  running: boolean;
  preview?: boolean;
  bypass: boolean;
  muted: boolean;
  getSpectrum: () => Uint8Array | null;
  getIn: () => number;
  getOut: () => number;
  sampleRateKHz: number;
  latencyMs: number;
  externalCount: number;
  noiseOn: boolean;
}

/** Постоянная боковая панель: что происходит со звуком прямо сейчас. */
export function LivePanel(p: Props) {
  const state = !p.running ? "Остановлено" : p.muted ? "Микрофон выключен" : p.bypass ? "Оригинал (без эффектов)" : p.preview ? "Тест (наушники)" : "В эфире";
  return (
    <Card
      title="Студия"
      right={
        <span className="flex items-center gap-2 whitespace-nowrap text-xs text-zinc-300">
          <StatusDot on={p.running && !p.muted} pulse />
          {state}
        </span>
      }
    >
      <div className="rounded-xl border border-white/[0.06] bg-black/30 p-3">
        <Spectrum getData={p.getSpectrum} active={p.running} className="h-28" />
      </div>
      <div className="mt-4 space-y-2.5">
        <Meter label="Микрофон" getValue={p.getIn} active={p.running} />
        <Meter label={p.preview ? "Результат" : "В кабель"} getValue={p.getOut} active={p.running} />
      </div>
      <div className="mt-4 flex flex-wrap gap-1.5">
        {p.running ? (
          <>
            <Badge>{p.sampleRateKHz} кГц</Badge>
            <Badge>задержка ≈ {p.latencyMs} мс</Badge>
          </>
        ) : (
          <Badge>готово к запуску</Badge>
        )}
        <Badge tone={p.externalCount ? "info" : "neutral"}>внешняя обработка: {p.externalCount || "нет"}</Badge>
        <Badge tone={p.noiseOn ? "warn" : "neutral"}>шумодав браузера: {p.noiseOn ? "вкл" : "выкл"}</Badge>
      </div>
    </Card>
  );
}
