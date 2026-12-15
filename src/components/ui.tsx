import { ReactNode, useEffect, useRef } from "react";
import { cn } from "@/utils/cn";

export function Card({ title, right, children, className }: { title?: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-2xl border border-white/10 bg-white/[0.04] p-4 shadow-xl shadow-black/20 backdrop-blur", className)}>
      {(title || right) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-violet-200/80">{title}</h3>
          {right}
        </div>
      )}
      {children}
    </section>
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
  onChange: (v: number) => void;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label className="block" title={hint}>
      <div className="mb-1 flex items-baseline justify-between text-sm">
        <span className="text-zinc-300">{label}</span>
        <span className="font-mono text-xs text-fuchsia-300">
          {value > 0 && min < 0 ? "+" : ""}
          {value.toFixed(digits)}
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
        style={{ ["--pct" as string]: `${pct}%` }}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        onDoubleClick={() => onChange(defaultValue ?? (min < 0 && max > 0 ? 0 : min))}
      />
    </label>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="group flex w-full items-center justify-between gap-3 rounded-xl px-1 py-1.5 text-left"
    >
      <span>
        <span className="block text-sm text-zinc-200">{label}</span>
        {hint && <span className="block text-xs text-zinc-500">{hint}</span>}
      </span>
      <span className={cn("relative h-6 w-11 shrink-0 rounded-full transition", checked ? "bg-gradient-to-r from-violet-500 to-fuchsia-500" : "bg-zinc-700")}>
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
      className={cn("w-full rounded-lg border border-white/10 bg-zinc-900/80 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-violet-400", className)}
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
}: {
  children: ReactNode;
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
      onClick={onClick}
      className={cn(
        "rounded-lg px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40",
        variant === "primary" && "bg-gradient-to-r from-violet-500 to-fuchsia-500 text-white shadow-lg shadow-fuchsia-500/20 hover:brightness-110",
        variant === "ghost" && "border border-white/10 bg-white/5 text-zinc-200 hover:bg-white/10",
        variant === "danger" && "border border-red-400/30 bg-red-500/10 text-red-200 hover:bg-red-500/20",
        className
      )}
    >
      {children}
    </button>
  );
}

/** Горизонтальный индикатор уровня */
export function Meter({ label, getValue }: { label: string; getValue: () => number }) {
  const bar = useRef<HTMLDivElement>(null);
  const peak = useRef(0);
  const getRef = useRef(getValue);
  getRef.current = getValue;
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const rms = getRef.current();
      const db = 20 * Math.log10(Math.max(rms, 1e-5));
      const v = Math.min(1, Math.max(0, (db + 60) / 60));
      peak.current = Math.max(v, peak.current - 0.01);
      if (bar.current) {
        bar.current.style.width = `${v * 100}%`;
        bar.current.style.setProperty("--peak", `${peak.current * 100}%`);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="flex items-center gap-3">
      <span className="w-16 shrink-0 text-xs text-zinc-400">{label}</span>
      <div className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-black/40">
        <div ref={bar} className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-yellow-300 to-rose-500" style={{ width: 0 }} />
        <div className="absolute inset-0 bg-[repeating-linear-gradient(90deg,transparent_0_calc(10%-1px),rgba(0,0,0,.45)_calc(10%-1px)_10%)]" />
      </div>
    </div>
  );
}

/** Спектр выходного сигнала */
export function Spectrum({ getData, active }: { getData: () => Uint8Array | null; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const getRef = useRef(getData);
  getRef.current = getData;
  useEffect(() => {
    const cv = ref.current!;
    const g = cv.getContext("2d")!;
    let raf = 0;
    const loop = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth, h = cv.clientHeight;
      const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
      if (cv.width !== pw || cv.height !== ph) {
        cv.width = pw;
        cv.height = ph;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const data = getRef.current();
      const bars = 56;
      const bw = w / bars;
      for (let i = 0; i < bars; i++) {
        // логарифмическое распределение полос
        const a = Math.floor(Math.pow(i / bars, 2.2) * (data ? data.length * 0.75 : 1));
        const b = Math.max(a + 1, Math.floor(Math.pow((i + 1) / bars, 2.2) * (data ? data.length * 0.75 : 1)));
        let m = 0;
        if (data) for (let k = a; k < b; k++) m = Math.max(m, data[k]);
        const v = data ? m / 255 : 0.04 + 0.03 * Math.sin(Date.now() / 600 + i / 3);
        const bh = Math.max(2, v * h);
        const grad = g.createLinearGradient(0, h, 0, h - bh);
        grad.addColorStop(0, "rgba(139,92,246,0.9)");
        grad.addColorStop(1, "rgba(232,121,249,0.95)");
        g.fillStyle = data ? grad : "rgba(255,255,255,0.08)";
        g.beginPath();
        g.roundRect(i * bw + 1, h - bh, bw - 2, bh, 2);
        g.fill();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active]);
  return <canvas ref={ref} className="h-24 w-full" />;
}
