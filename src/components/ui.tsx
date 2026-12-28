import { ReactNode, useEffect, useRef } from "react";
import { cn } from "@/utils/cn";
import { ruNumber } from "@/utils/format";

/** Индикаторам хватает 30 кадров/с; цикл не работает, пока окно скрыто (трей / свёрнуто). */
const FRAME_MS = 1000 / 30;
function startFrameLoop(tick: () => void): () => void {
  let raf = 0;
  let last = 0;
  let stopped = false;
  const loop = (t: number) => {
    if (stopped) return;
    raf = requestAnimationFrame(loop);
    if (document.hidden || t - last < FRAME_MS - 2) return;
    last = t;
    tick();
  };
  raf = requestAnimationFrame(loop);
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };
}

export function Card({
  title,
  subtitle,
  right,
  children,
  className,
}: {
  title?: string;
  subtitle?: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-2xl border border-white/[0.08] bg-ink-800/70 p-5 shadow-lg shadow-black/20", className)}>
      {(title || right) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1 basis-40">
            <h3 className="text-sm font-semibold text-zinc-100">{title}</h3>
            {subtitle && <p className="mt-0.5 text-xs leading-relaxed text-zinc-500">{subtitle}</p>}
          </div>
          {right && <div className="shrink-0 whitespace-nowrap">{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-xs font-medium text-zinc-400">{label}</div>
      {children}
      {hint && <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500">{hint}</p>}
    </div>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 0.01,
  unit = "",
  digits = 2,
  onChange,
  hint,
  defaultValue,
  inactive = false,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  digits?: number;
  hint?: string;
  /** Значение, к которому слайдер возвращается по двойному клику (иначе 0, а если 0 вне диапазона — минимум). */
  defaultValue?: number;
  /** Сейчас ползунок ни на что не влияет (эффект на нуле): приглушается, но остаётся доступным для настройки заранее. */
  inactive?: boolean;
  onChange: (v: number) => void;
}) {
  const toPct = (v: number) => ((v - min) / (max - min)) * 100;
  const pct = toPct(value);
  // ползунок с нулём посередине (тон, громкость) закрашивается от нуля: раньше «0,0 дБ» выглядел как две трети громкости
  const zero = min < 0 && max > 0 ? toPct(0) : 0;
  const shownText = ruNumber(value, digits);
  // «+» только если после округления значение действительно положительное (иначе «+0.0»)
  const plus = min < 0 && Number(value.toFixed(digits)) > 0;
  return (
    <label className={cn("block transition-opacity", inactive && "opacity-45")} title={hint}>
      <div className="mb-1.5 flex items-baseline justify-between text-sm">
        <span className="text-zinc-300">{label}</span>
        <span className="font-mono text-xs tabular-nums text-cyan-300">
          {plus ? "+" : ""}
          {shownText}
          {unit}
        </span>
      </div>
      <input
        type="range"
        className="vm-range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={`${plus ? "+" : ""}${shownText}${unit}`}
        style={{ ["--from" as string]: `${Math.min(zero, pct)}%`, ["--to" as string]: `${Math.max(zero, pct)}%` }}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        onDoubleClick={() => onChange(defaultValue ?? (min < 0 && max > 0 ? 0 : min))}
      />
    </label>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-4 rounded-xl py-1.5 text-left disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span>
        <span className="block text-sm text-zinc-200">{label}</span>
        {hint && <span className="mt-0.5 block text-xs leading-relaxed text-zinc-500">{hint}</span>}
      </span>
      <span className={cn("relative h-6 w-11 shrink-0 rounded-full transition", checked ? "bg-gradient-to-r from-accent to-accent-2" : "bg-zinc-700")}>
        <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all", checked ? "left-[22px]" : "left-0.5")} />
      </span>
    </button>
  );
}

export function Select({ value, onChange, children, className }: { value: string; onChange: (v: string) => void; children: ReactNode; className?: string }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn("w-full rounded-xl border border-white/10 bg-ink-900 px-3 py-2.5 text-sm text-zinc-100 outline-none transition hover:border-white/20 focus:border-accent", className)}
    >
      {children}
    </select>
  );
}

export function Btn({
  children,
  onClick,
  variant = "ghost",
  className,
  disabled,
  title,
  pressed,
}: {
  children: ReactNode;
  /** Кнопка-переключатель: нажата ли она (для программ чтения с экрана). */
  pressed?: boolean;
  onClick?: () => void;
  variant?: "primary" | "ghost" | "danger";
  className?: string;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40",
        variant === "primary" && "bg-gradient-to-r from-accent to-accent-2 text-ink-950 shadow-lg shadow-accent/20 hover:brightness-110",
        variant === "ghost" && "border border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09]",
        variant === "danger" && "border border-red-400/30 bg-red-500/10 text-red-200 hover:bg-red-500/20",
        className
      )}
    >
      {children}
    </button>
  );
}

/** Переключатель из нескольких вариантов («до» / «после» и т. п.). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = "md",
}: {
  value: T;
  options: { id: T; label: string; disabled?: boolean }[];
  onChange: (v: T) => void;
  size?: "sm" | "md";
}) {
  return (
    <div className="inline-flex max-w-full flex-wrap rounded-xl border border-white/10 bg-ink-900 p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          disabled={o.disabled}
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "whitespace-nowrap rounded-[10px] font-medium transition disabled:cursor-not-allowed disabled:opacity-30",
            size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-1.5 text-sm",
            value === o.id ? "bg-white/[0.12] text-white shadow" : "text-zinc-400 hover:text-zinc-200"
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

type Tone = "neutral" | "ok" | "warn" | "bad" | "info";

const TONES: Record<Tone, string> = {
  neutral: "border-white/10 bg-white/[0.04] text-zinc-300",
  ok: "border-emerald-400/25 bg-emerald-500/10 text-emerald-200",
  warn: "border-amber-400/30 bg-amber-500/10 text-amber-200",
  bad: "border-red-400/30 bg-red-500/10 text-red-200",
  info: "border-accent/30 bg-accent/10 text-indigo-200",
};

export function Badge({ tone = "neutral", children, className, title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }) {
  return <span title={title} className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", TONES[tone], className)}>{children}</span>;
}

export function Notice({ tone = "info", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <div className={cn("rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed", TONES[tone], className)}>{children}</div>;
}

export function StatusDot({ on, pulse }: { on: boolean; pulse?: boolean }) {
  return <span className={cn("inline-block h-2 w-2 rounded-full", on ? "bg-emerald-400" : "bg-zinc-600", on && pulse && "vm-live")} />;
}

/** Горизонтальный индикатор уровня */
export function Meter({ label, getValue, active = true }: { label: string; getValue: () => number; active?: boolean }) {
  const bar = useRef<HTMLDivElement>(null);
  const getRef = useRef(getValue);
  getRef.current = getValue;
  useEffect(() => {
    let stop: (() => void) | null = null;
    let last = -1;
    // Градиент лежит на полной ширине дорожки, а уровень лишь «открывает» её часть (clip-path).
    // Раньше менялась ширина самой полоски, и градиент сжимался: тихий сигнал сразу был красным.
    const paint = (v: number) => {
      if (Math.abs(v - last) < 0.002 && !(v === 0 && last !== 0)) return;
      last = v;
      if (bar.current) bar.current.style.clipPath = `inset(0 ${((1 - v) * 100).toFixed(2)}% 0 0)`;
    };
    const tick = () => {
      const rms = getRef.current();
      const db = 20 * Math.log10(Math.max(rms, 1e-5));
      paint(Math.min(1, Math.max(0, (db + 60) / 60)));
    };
    if (active) stop = startFrameLoop(tick);
    else paint(0); // остановлено — рисуем «тишину» один раз, без цикла
    return () => stop?.();
  }, [active]);
  return (
    <div className="flex items-center gap-3">
      <span className="w-20 shrink-0 whitespace-nowrap text-xs text-zinc-400">{label}</span>
      <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-black/50">
        <div
          ref={bar}
          className="h-full w-full bg-gradient-to-r from-emerald-400 via-yellow-300 to-rose-500"
          style={{ clipPath: "inset(0 100% 0 0)" }}
        />
        <div className="absolute inset-0 bg-[repeating-linear-gradient(90deg,transparent_0_calc(10%-1px),rgba(0,0,0,.5)_calc(10%-1px)_10%)]" />
      </div>
    </div>
  );
}

/** Спектр выходного сигнала. Пока приложение остановлено, рисуется один раз (без цикла анимации). */
export function Spectrum({ getData, active, className }: { getData: () => Uint8Array | null; active: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const getRef = useRef(getData);
  getRef.current = getData;
  useEffect(() => {
    const cv = ref.current!;
    const g = cv.getContext("2d");
    if (!g) return;
    // Градиент не пересоздаётся на каждом кадре: раньше на каждую из 48 полос создавался свой градиент
    // и путь (≈ 1500 объектов в секунду → пилообразный рост памяти до сборки мусора). Теперь один градиент на высоту
    // холста (цвет зависит от высоты, как на индикаторе уровня) и один путь на все полосы.
    let gradH = -1;
    let grad: CanvasGradient | null = null;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth, h = cv.clientHeight;
      const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
      if (cv.width !== pw || cv.height !== ph) {
        cv.width = pw;
        cv.height = ph;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const data = active ? getRef.current() : null;
      if (data && (!grad || gradH !== h)) {
        gradH = h;
        grad = g.createLinearGradient(0, h, 0, 0);
        grad.addColorStop(0, "rgba(109,124,255,0.9)");
        grad.addColorStop(1, "rgba(34,211,238,0.95)");
      }
      const bars = 48;
      const bw = w / bars;
      g.beginPath();
      for (let i = 0; i < bars; i++) {
        // логарифмическое распределение полос
        const a = Math.floor(Math.pow(i / bars, 2.2) * (data ? data.length * 0.75 : 1));
        const b = Math.max(a + 1, Math.floor(Math.pow((i + 1) / bars, 2.2) * (data ? data.length * 0.75 : 1)));
        let m = 0;
        if (data) for (let k = a; k < b; k++) m = Math.max(m, data[k]);
        // остановлено — ровная линия: раньше здесь рисовалась «волна», похожая на сигнал, хотя микрофон закрыт
        const v = data ? m / 255 : 0;
        const bh = Math.max(2, v * h);
        g.roundRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh, 2);
      }
      g.fillStyle = data && grad ? grad : "rgba(255,255,255,0.07)";
      g.fill();
    };
    if (active) return startFrameLoop(draw);
    // остановлено: один кадр + перерисовка только при изменении размера
    draw();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(draw);
    ro.observe(cv);
    return () => ro.disconnect();
  }, [active]);
  return <canvas ref={ref} className={cn("h-24 w-full", className)} />;
}
