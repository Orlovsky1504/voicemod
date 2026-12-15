import { useEffect, useRef } from "react";
import { Band, hasGain, totalResponseDb, logSpace } from "@/audio/eq";

const F_MIN = 20, F_MAX = 20000, DB_RANGE = 18;
const COLORS = ["#a78bfa", "#f0abfc", "#67e8f9", "#86efac", "#fde68a", "#fca5a5", "#93c5fd", "#fdba74"];

interface Props {
  bands: Band[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onChange: (id: number, patch: Partial<Band>) => void;
  getSpectrum?: () => Uint8Array | null;
  sampleRate?: number;
  dimmed?: boolean;
}

export function EqGraph({ bands, selectedId, onSelect, onChange, getSpectrum, sampleRate = 48000, dimmed }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const st = useRef({ bands, selectedId, getSpectrum, sampleRate, dimmed });
  st.current = { bands, selectedId, getSpectrum, sampleRate, dimmed };
  const drag = useRef<number | null>(null);

  const xOf = (f: number, w: number) => ((Math.log(f) - Math.log(F_MIN)) / (Math.log(F_MAX) - Math.log(F_MIN))) * w;
  const fOf = (x: number, w: number) => Math.exp(Math.log(F_MIN) + (x / w) * (Math.log(F_MAX) - Math.log(F_MIN)));
  const yOf = (db: number, h: number) => h / 2 - (db / DB_RANGE) * (h / 2);
  const dbOf = (y: number, h: number) => ((h / 2 - y) / (h / 2)) * DB_RANGE;

  useEffect(() => {
    const cv = ref.current!;
    const g = cv.getContext("2d")!;
    let raf = 0;
    const draw = () => {
      const { bands, selectedId, getSpectrum, sampleRate, dimmed } = st.current;
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth, h = cv.clientHeight;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);

      // сетка
      g.lineWidth = 1;
      g.font = "10px ui-monospace, monospace";
      g.fillStyle = "rgba(255,255,255,0.35)";
      for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
        const x = Math.round(xOf(f, w)) + 0.5;
        g.strokeStyle = "rgba(255,255,255,0.07)";
        g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
        g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, Math.min(x + 3, w - 22), h - 4);
      }
      for (let db = -DB_RANGE + 6; db <= DB_RANGE - 6; db += 6) {
        const y = Math.round(yOf(db, h)) + 0.5;
        g.strokeStyle = db === 0 ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.07)";
        g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
        g.fillText(`${db > 0 ? "+" : ""}${db}`, 4, y - 3);
      }

      // спектр на заднем плане
      const sp = getSpectrum?.();
      if (sp) {
        g.beginPath();
        g.moveTo(0, h);
        const nyq = sampleRate / 2;
        for (let x = 0; x <= w; x += 2) {
          const f = fOf(x, w);
          const bin = Math.min(sp.length - 1, Math.round((f / nyq) * sp.length));
          g.lineTo(x, h - (sp[bin] / 255) * h * 0.8);
        }
        g.lineTo(w, h);
        g.closePath();
        g.fillStyle = "rgba(167,139,250,0.14)";
        g.fill();
      }

      // кривая
      const freqs = logSpace(F_MIN, F_MAX, Math.max(60, Math.floor(w / 3)));
      g.beginPath();
      freqs.forEach((f, i) => {
        const y = yOf(Math.max(-DB_RANGE, Math.min(DB_RANGE, totalResponseDb(bands, f, sampleRate))), h);
        i ? g.lineTo(xOf(f, w), y) : g.moveTo(xOf(f, w), y);
      });
      g.save();
      g.globalAlpha = dimmed ? 0.45 : 1;
      g.strokeStyle = "#e879f9";
      g.lineWidth = 2.5;
      g.shadowColor = "rgba(232,121,249,0.7)";
      g.shadowBlur = 10;
      g.stroke();
      g.shadowBlur = 0;
      g.lineTo(w, yOf(0, h)); g.lineTo(0, yOf(0, h)); g.closePath();
      g.fillStyle = "rgba(232,121,249,0.08)";
      g.fill();
      g.restore();

      // точки полос
      bands.forEach((b, i) => {
        const x = xOf(b.freq, w);
        const y = yOf(hasGain(b.type) ? b.gain : 0, h);
        const col = COLORS[i % COLORS.length];
        g.beginPath();
        g.arc(x, y, b.id === selectedId ? 8 : 6, 0, Math.PI * 2);
        g.fillStyle = b.enabled ? col : "rgba(120,120,130,0.6)";
        g.fill();
        g.lineWidth = 2;
        g.strokeStyle = b.id === selectedId ? "#fff" : "rgba(0,0,0,0.5)";
        g.stroke();
        g.fillStyle = "#0b0a14";
        g.font = "bold 8px ui-monospace, monospace";
        g.textAlign = "center";
        g.fillText(String(i + 1), x, y + 3);
        g.textAlign = "start";
        g.font = "10px ui-monospace, monospace";
      });
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  };

  const onDown = (e: React.PointerEvent) => {
    const { x, y, w, h } = pos(e);
    let best: Band | null = null, bd = 18;
    for (const b of st.current.bands) {
      const d = Math.hypot(xOf(b.freq, w) - x, yOf(hasGain(b.type) ? b.gain : 0, h) - y);
      if (d < bd) { bd = d; best = b; }
    }
    if (best) {
      drag.current = best.id;
      onSelect(best.id);
      ref.current!.setPointerCapture(e.pointerId);
    }
  };
  const onMove = (e: React.PointerEvent) => {
    if (drag.current === null) return;
    const { x, y, w, h } = pos(e);
    const b = st.current.bands.find((bb) => bb.id === drag.current);
    if (!b) return;
    const f = Math.round(Math.min(F_MAX, Math.max(F_MIN, fOf(Math.min(w, Math.max(0, x)), w))));
    const patch: Partial<Band> = { freq: f };
    if (hasGain(b.type)) patch.gain = Math.round(Math.max(-DB_RANGE, Math.min(DB_RANGE, dbOf(y, h))) * 10) / 10;
    onChange(b.id, patch);
  };
  const onUp = () => { drag.current = null; };

  return (
    <canvas
      ref={ref}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      className="h-64 w-full cursor-crosshair touch-none rounded-xl border border-white/10 bg-black/30"
    />
  );
}
