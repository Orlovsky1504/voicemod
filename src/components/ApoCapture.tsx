import { useEffect, useRef, useState } from "react";
import { ApoMode, ApoVerdict, apoVerdict, buildApoTestProfile, findApoReturn } from "@/audio/apo";
import { Btn, Meter, Select, Toggle } from "./ui";
import { cn } from "@/utils/cn";

interface Props {
  running: boolean;
  apoMode: ApoMode;
  apoDevice: string;
  inputs: MediaDeviceInfo[];
  returnOn: boolean;
  setReturnOn: (v: boolean) => void;
  returnId: string;
  setReturnId: (v: string) => void;
  monitorPost: boolean;
  setMonitorPost: (v: boolean) => void;
  getLevels: () => { input: number; output: number; apo: number };
  isActive: () => boolean;
  getError: () => string;
}

const toDb = (e: number) => (e > 0 ? 10 * Math.log10(e) : -Infinity);

function download(name: string, text: string) {
  const blob = new Blob([text.replace(/\n/g, "\r\n")], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const tone: Record<ApoVerdict["state"], string> = {
  applied: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200",
  bypassed: "border-amber-400/40 bg-amber-500/10 text-amber-200",
  nosignal: "border-red-400/30 bg-red-500/10 text-red-200",
  silent: "border-white/10 bg-white/5 text-zinc-400",
  waiting: "border-white/10 bg-white/5 text-zinc-400",
};

/**
 * «Захват APO»: CABLE Output открывается вторым входом, поэтому приложение видит то, что реально
 * получают Discord/OBS после Equalizer APO. Сравнение долгосрочных уровней «выход приложения» и
 * «после APO» показывает, применяется ли APO (не зависит от задержки кабеля).
 */
export function ApoCapture(p: Props) {
  const [verdict, setVerdict] = useState<ApoVerdict>({ state: "waiting", text: "Запустите приложение" });
  const [active, setActive] = useState(false);
  const [err, setErr] = useState("");
  const getRef = useRef(p.getLevels);
  getRef.current = p.getLevels;
  const activeRef = useRef(p.isActive);
  activeRef.current = p.isActive;
  const errRef = useRef(p.getError);
  errRef.current = p.getError;

  const autoCable = findApoReturn(p.inputs);

  useEffect(() => {
    let eOut = 0;
    let eApo = 0;
    let tick = 0;
    const id = setInterval(() => {
      const act = activeRef.current();
      setActive((v) => (v === act ? v : act));
      if (!p.running || !act) {
        eOut = eApo = 0;
        return;
      }
      const l = getRef.current();
      // экспоненциальное усреднение энергии (~1.5 с): задержка кабеля не искажает сравнение
      eOut = eOut * 0.94 + l.output * l.output * 0.06;
      eApo = eApo * 0.94 + l.apo * l.apo * 0.06;
      if (++tick % 5 === 0) setVerdict(apoVerdict(toDb(eOut), toDb(eApo)));
    }, 100);
    return () => clearInterval(id);
  }, [p.running]);

  useEffect(() => {
    if (!p.running) { setErr(""); return; }
    const t = setTimeout(() => setErr(errRef.current()), 400);
    return () => clearTimeout(t);
  }, [p.running, p.returnOn, p.returnId]);

  const testDevice = p.apoDevice;

  return (
    <div className="mt-3 space-y-2 rounded-xl border border-white/10 bg-black/20 p-3">
      <Toggle
        checked={p.returnOn}
        onChange={p.setReturnOn}
        label="Захват результата APO"
        hint="Читает CABLE Output — приложение видит голос уже после Equalizer APO"
      />
      {p.returnOn && (
        <div className="space-y-2">
          <Select value={p.returnId} onChange={p.setReturnId}>
            <option value="">Устройство «после APO»…</option>
            {p.inputs.map((d, i) => (
              <option key={d.deviceId + i} value={d.deviceId}>{d.label || `Вход ${i + 1}`}</option>
            ))}
          </Select>
          {autoCable && p.returnId !== autoCable.deviceId && (
            <button onClick={() => p.setReturnId(autoCable.deviceId)} className="text-xs text-fuchsia-300 hover:underline">
              Найден «{autoCable.label}» — выбрать
            </button>
          )}
          <Toggle checked={p.monitorPost} onChange={p.setMonitorPost} label="Слушать после APO" hint="В мониторе — результат APO, а не выход приложения" />
          {p.running && active && (
            <>
              <Meter label="После APO" getValue={() => getRef.current().apo} />
              <div className={cn("rounded-lg border px-2.5 py-1.5 text-xs", tone[verdict.state])}>{verdict.text}</div>
            </>
          )}
          {p.running && !active && (
            <div className="rounded-lg border border-red-400/30 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-200">
              {err || (p.returnId ? "Захват после APO не активен." : "Выберите устройство «после APO».")}
            </div>
          )}
          {p.apoMode === "before" && (
            <p className="text-[11px] leading-relaxed text-zinc-500">
              Режим «APO на микрофоне»: этот замер относится к CABLE Output. Для APO на микрофоне см. вкладку «Подключение» → «APO не применяется».
            </p>
          )}
          <Btn
            className="w-full"
            onClick={() => download("voicemod-apo-test.txt", buildApoTestProfile(testDevice))}
            title="Preamp −20 dB: уровень должен упасть ровно на 20 дБ"
          >
            ⬇ Тестовый профиль (−20 дБ)
          </Btn>
        </div>
      )}
    </div>
  );
}
