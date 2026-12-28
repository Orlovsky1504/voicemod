import { useCallback, useEffect, useRef, useState } from "react";
import type { VoiceEngine } from "@/audio/engine";
import { ClickRecording, MAX_RECORD_SECONDS, RecorderStatus } from "@/audio/clickRecorder";
import { ClickGateSettings, ClickKind, ClickProfile, MIN_CLICKS, chainSignature, describeChain } from "@/audio/clickProfile";
import { ReplacedSamples, rememberReplaced } from "@/audio/replacedSample";
import { Badge, Btn, Card, Notice, Slider, Toggle } from "./ui";
import { hostOs } from "@/utils/platform";
import { MIC_BUSY_MESSAGE } from "@/audio/startErrors";
import { isDesktop } from "@/utils/desktop";
import { cn } from "@/utils/cn";
import { plural } from "@/utils/plural";

interface Props {
  running: boolean;
  /** Устройство пропало, идёт восстановление: подавлять сейчас нечего. */
  recovering?: boolean;
  /** Голос запускается — запись в этот момент перехватила бы у него микрофон. */
  busy?: boolean;
  settings: ClickGateSettings;
  setSettings: (s: ClickGateSettings) => void;
  engine: VoiceEngine;
  inputId: string;
  /** Сколько щелчков подавлено с запуска голоса. */
  getClicks: () => number;
  /** Читать микрофон средствами Windows при записи без запущенного голоса (как это делает голос), чтобы образец был после Equalizer APO. */
  native: boolean;
  /** Шумоподавление браузера, с которым читается голос: образец без него пишется с другим звуком удара. */
  noiseSuppression?: boolean;
  /** Программы, стоящие на микрофоне до приложения (id) — входят в подпись профиля. */
  pre: string[];
  /** Началась новая запись — сообщение о прерванной прошлой больше не нужно. */
  onRecordStart?: () => void;
  /** Панель закрылась посреди записи (ушли из раздела, окно выгружено в трей): запись отброшена, об этом надо сказать. */
  onRecordDropped?: (kind: ClickKind) => void;
}

/** Сколько мс без звука считаем обрывом записи. */
const STALL_MS = 2500;

const KIND_INFO: Record<ClickKind, { title: string; icon: string; what: string; how: string; counter: string }> = {
  key: {
    title: "Клавиатура",
    icon: "⌨️",
    what: "нажатия и отпускания клавиш",
    how: "Нажимайте клавиши по одной — разные, в том числе пробел и Enter, — с паузой около полсекунды. Не говорите. Не переключайтесь в другие окна: нажатия в них не считаются.",
    counter: "Отмечено нажатий",
  },
  mouse: {
    title: "Мышь",
    icon: "🖱️",
    what: "клики кнопок мыши",
    how: "Кликайте мышью по одному разу в любом месте окна (левой и правой кнопкой), с паузой около полсекунды. Во время записи клики ничего не нажимают. Не говорите.",
    counter: "Отмечено кликов",
  },
};

/**
 * Образец, который только что заменили или удалили: неудачная перезапись или случайное «Удалить» не должны стоить хорошей
 * записи. Живёт вне компонента — переживает уход в другой раздел и выгрузку окна в трей, но не перезапуск.
 */
let lastReplaced: ReplacedSamples = {};

/** «Спектр» профиля: 64 полосы по 250 Гц (0–16 кГц). Корень — чтобы слабые полосы были видны. */
function ProfileBars({ profile }: { profile: ClickProfile }) {
  const max = Math.max(...profile.bands, 1e-9);
  return (
    <div>
      <div className="flex h-14 items-end gap-px rounded-lg border border-white/[0.06] bg-black/30 p-1.5" aria-label="Спектр записанного звука">
        {profile.bands.map((v, i) => (
          <div key={i} className="flex-1 rounded-sm bg-gradient-to-t from-accent to-accent-2" style={{ height: `${Math.max(2, Math.sqrt(v / max) * 100)}%` }} />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-zinc-600">
        <span>0</span>
        <span>4 кГц</span>
        <span>8 кГц</span>
        <span>12 кГц</span>
        <span>16 кГц</span>
      </div>
    </div>
  );
}

function qualityOf(p: ClickProfile): { tone: "ok" | "warn" | "bad"; text: string } {
  if (p.consistency >= 0.85) return { tone: "ok", text: "чёткий образец" };
  if (p.consistency >= 0.7) return { tone: "warn", text: "образец разнородный" };
  return { tone: "bad", text: "в записи был шум или голос" };
}

export function ClickPanel({ running, recovering = false, busy, settings, setSettings, engine, inputId, getClicks, native, noiseSuppression = false, pre, onRecordStart, onRecordDropped }: Props) {
  const [recKind, setRecKind] = useState<ClickKind | null>(null);
  const [status, setStatus] = useState<RecorderStatus>({ events: 0, presses: 0, seconds: 0, level: 0 });
  const [starting, setStarting] = useState<ClickKind | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ kind: ClickKind; tone: "ok" | "warn" | "bad"; text: string } | null>(null);
  const [clicks, setClicks] = useState(0);
  const [replaced, setReplaced] = useState(lastReplaced);
  const keepReplaced = useCallback((kind: ClickKind, profile: ClickProfile | null) => {
    lastReplaced = rememberReplaced(lastReplaced, kind, profile);
    setReplaced(lastReplaced);
  }, []);
  const rec = useRef<ClickRecording | null>(null);
  const recKindRef = useRef<ClickKind>("key");
  const droppedRef = useRef(onRecordDropped);
  droppedRef.current = onRecordDropped;
  /** Раздел ещё открыт: запись, открывшаяся после ухода из него, должна сразу закрыться. */
  const alive = useRef(true);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const patch = (p: Partial<ClickGateSettings>) => setSettings({ ...settings, ...p });

  // счётчик подавленных щелчков
  useEffect(() => {
    if (!running || !settings.enabled) { setClicks(0); return; }
    const id = setInterval(() => { if (!document.hidden) setClicks(getClicks()); }, 400);
    return () => clearInterval(id);
  }, [running, settings.enabled, getClicks]);

  const stop = useCallback((save: boolean) => {
    const r = rec.current;
    rec.current = null;
    const kind = recKind;
    setRecKind(null);
    if (!r || !kind) return;
    if (!save) { r.discard(); return; }
    const { analysis, seconds, events } = r.finish();
    const micNote = r.otherMic ? " Запись шла не с выбранного микрофона (он не подключён) — подключите его и перезапишите." : "";
    const found = analysis.profiles[kind];
    const profile = found ? { ...found, via: chainSignature(r.captureVia, pre) } : null;
    if (profile) {
      const previous = settingsRef.current.profiles[kind];
      if (previous) keepReplaced(kind, previous);
      setSettings({ ...settingsRef.current, profiles: { ...settingsRef.current.profiles, [kind]: profile } });
      const q = qualityOf(profile);
      setResult({
        kind,
        tone: r.otherMic && q.tone === "ok" ? "warn" : q.tone,
        text: `Профиль сохранён: ${profile.count} из ${events} ${plural(events, "события", "событий", "событий")} использовано (нажатие и отпускание считаются отдельно), затухание ≈ ${Math.round(profile.decayMs)} мс. ${
          q.tone === "ok" ? "" : "Лучше перезаписать в тишине, без голоса и других звуков."
        }${micNote}`,
      });
    } else {
      const { quiet, overlap } = analysis.rejected;
      const hint = analysis.offBeat[kind]
        ? ""
        : events === 0
          ? `Не поймано ни одного события — ${kind === "key" ? "нажимайте клавиши" : "кликайте мышью"} в этом окне во время записи.`
          : analysis.accepted[kind] < MIN_CLICKS && quiet > overlap
          ? "Звук ударов не слышен на фоне шума: приблизьте микрофон к клавиатуре или мыши, уберите посторонний шум или нажимайте сильнее."
          : "Перед ударами не было тишины или они накладывались друг на друга: уберите голос, музыку и другие звуки, делайте паузу около полсекунды.";
      // прежний образец не трогаем: сообщаем, что он остался
      const kept = settingsRef.current.profiles[kind] ? " Прежний образец остался без изменений." : "";
      setResult({
        kind,
        tone: "bad",
        text: analysis.offBeat[kind]
          ? `Профиль не построен: звуки в записи не совпадают по времени с нажатиями — похоже, микрофон слышит что-то другое (музыку, писк, чужой стук). Уберите посторонние звуки и запишите ещё раз.${kept}${micNote}`
          : `Профиль не построен: принято ${analysis.accepted[kind]} из ${events} ${plural(events, "события", "событий", "событий")} (нажатие и отпускание считаются отдельно; нужно минимум ${MIN_CLICKS}, записано ${Math.round(seconds)} с). ${hint}${kept}${micNote}`,
      });
    }
  }, [recKind, setSettings, pre, keepReplaced]);

  const start = async (kind: ClickKind) => {
    if (rec.current || starting) return;
    setError("");
    setResult(null);
    setStarting(kind);
    (document.activeElement as HTMLElement | null)?.blur?.();
    try {
      const r = await ClickRecording.start({ kind, engine, inputId, native, noiseSuppression, onStatus: setStatus });
      // пока открывался микрофон, из раздела ушли: без этого запись шла бы без интерфейса — микрофон оставался открытым,
      // а клавиши и клики во всём приложении переставали работать до перезапуска
      if (!alive.current) { r.discard(); return; }
      rec.current = r;
      recKindRef.current = kind;
      onRecordStart?.();
      setStatus({ events: 0, presses: 0, seconds: 0, level: 0 });
      setRecKind(kind);
    } catch (e) {
      const name = (e as { name?: string })?.name;
      setError(
        name === "NotAllowedError"
          ? "Доступ к микрофону запрещён — без него записать звук нельзя."
          : name === "NotFoundError"
          ? "Микрофон не найден."
          : name === "NotReadableError"
          ? MIC_BUSY_MESSAGE
          : name === "VirtualMicError"
          ? (e as Error).message
          : `Не удалось начать запись: ${(e as Error)?.message ?? e}`
      );
    } finally {
      setStarting(null);
    }
  };

  // Esc — отмена; страховка по длине; уход со вкладки — отмена
  useEffect(() => {
    if (!recKind) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); stop(false); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recKind, stop]);
  useEffect(() => {
    if (recKind && status.seconds >= MAX_RECORD_SECONDS) stop(true);
  }, [recKind, status.seconds, stop]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (rec.current) {
        rec.current.discard();
        rec.current = null;
        droppedRef.current?.(recKindRef.current);
      }
    };
  }, []);
  // Звук перестал поступать (голос остановили или перезапустили во время записи, микрофон отключили): раньше счётчик секунд
  // продолжал идти, а запись молча была пустой, — теперь она отменяется с понятным сообщением
  useEffect(() => {
    if (!recKind) return;
    const id = setInterval(() => {
      const r = rec.current;
      if (!r || r.stalledMs() < STALL_MS) return;
      stop(false);
      setError("Звук с микрофона перестал поступать (голос остановили или перезапустили, либо микрофон отключён) — запись отменена. Начните заново.");
    }, 500);
    return () => clearInterval(id);
  }, [recKind, stop]);

  /** Возвращает прежний образец; тот, что стоял сейчас, сам становится «прежним» — нажатие можно отменить. */
  const restore = (kind: ClickKind) => {
    const previous = replaced[kind];
    if (!previous) return;
    keepReplaced(kind, settings.profiles[kind]);
    setSettings({ ...settings, profiles: { ...settings.profiles, [kind]: previous } });
    setResult((r) => (r?.kind === kind ? null : r));
  };
  const remove = (kind: ClickKind) => {
    keepReplaced(kind, settings.profiles[kind]);
    setSettings({ ...settings, profiles: { ...settings.profiles, [kind]: null } });
    // «Профиль сохранён…» под удалённым профилем — уже неправда
    setResult((r) => (r?.kind === kind ? null : r));
  };
  const hasProfile = !!settings.profiles.key || !!settings.profiles.mouse;
  // профиль снят в другом тракте (иначе читался микрофон / сменились программы на микрофоне) — форма удара могла измениться
  const nowVia = running ? chainSignature(engine.captureMode, pre) : null;
  const staleKinds = nowVia
    ? (["key", "mouse"] as ClickKind[]).filter((k) => {
        const v = settings.profiles[k]?.via;
        return !!v && v !== nowVia;
      })
    : [];
  const goal = 12;

  const kindCard = (kind: ClickKind) => {
    const info = KIND_INFO[kind];
    const profile = settings.profiles[kind];
    const active = recKind === kind;
    const busyOther = (recKind !== null && !active) || starting !== null || busy === true;
    const q = profile ? qualityOf(profile) : null;
    return (
      <Card
        key={kind}
        title={`${info.icon} ${info.title}`}
        subtitle={`Запишите свои ${info.what}, чтобы подавитель узнавал именно их`}
        right={profile ? <Badge tone={q!.tone}>{q!.text}</Badge> : <Badge>нет записи</Badge>}
      >
        <div className="space-y-3">
          {profile && !active && (
            <>
              <ProfileBars profile={profile} />
              <p className="text-xs text-zinc-500">
                Записано: {profile.count} {plural(profile.count, "звук", "звука", "звуков")} · затухание ≈ {Math.round(profile.decayMs)} мс · однородность {Math.round(profile.consistency * 100)}%
              </p>
            </>
          )}
          {!profile && !active && <p className="text-xs leading-relaxed text-zinc-500">{info.how}</p>}

          {active && (
            <div className="space-y-3 rounded-xl border border-red-400/30 bg-red-500/[0.07] p-3.5">
              <div className="flex items-center gap-2 text-sm font-medium text-red-200">
                <span className="vm-live inline-block h-2.5 w-2.5 rounded-full bg-red-400" /> Идёт запись · {Math.floor(status.seconds)} с
              </div>
              <p className="text-xs leading-relaxed text-red-100/80">{info.how}</p>
              <div>
                <div className="mb-1 flex justify-between text-xs text-zinc-300">
                  <span>{info.counter}</span>
                  <span className="font-mono tabular-nums">{status.presses} / {goal}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-black/40">
                  <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2 transition-all" style={{ width: `${Math.min(100, (status.presses / goal) * 100)}%` }} />
                </div>
              </div>
              <p className="text-[11px] leading-relaxed text-zinc-500">Счётчик показывает нажатия. Слышит ли удары микрофон, станет ясно после «Готово».</p>
              <div className="flex items-center gap-2 text-[11px] text-zinc-400">
                <span>Микрофон</span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/40">
                  <div className="h-full bg-emerald-400/80 transition-all" style={{ width: `${Math.min(100, Math.max(0, (20 * Math.log10(Math.max(status.level, 1e-5)) + 60) / 60) * 100)}%` }} />
                </div>
              </div>
              <div className="flex gap-2" data-click-ignore>
                <Btn variant="primary" onClick={() => stop(true)} disabled={status.events < 1}>Готово</Btn>
                <Btn onClick={() => stop(false)}>Отмена (Esc)</Btn>
              </div>
            </div>
          )}

          {!active && (
            <div className="flex flex-wrap gap-2">
              <Btn variant={profile ? "ghost" : "primary"} onClick={() => void start(kind)} disabled={busyOther}>
                {starting === kind ? "Запускаю…" : profile ? "Перезаписать" : "● Записать"}
              </Btn>
              {profile && <Btn variant="danger" onClick={() => remove(kind)} disabled={recKind !== null}>Удалить</Btn>}
              {replaced[kind] && (
                <Btn onClick={() => restore(kind)} disabled={recKind !== null || starting !== null} title={`Образец, который стоял до замены или удаления: ${qualityOf(replaced[kind]!).text}. Хранится до выхода из программы`}>
                  ↩ Вернуть прежний образец
                </Btn>
              )}
            </div>
          )}
          {result && result.kind === kind && !active && <Notice tone={result.tone === "bad" ? "bad" : result.tone === "warn" ? "warn" : "ok"}>
              {result.text}
              {result.tone !== "bad" && !settings.enabled && " Чтобы он заработал, включите «Подавлять щелчки» выше."}
            </Notice>}
        </div>
      </Card>
    );
  };

  return (
    <div className="space-y-5">
      <Card
        title="Подавление звуков клавиатуры и мыши"
        subtitle="Приглушает в голосе стук клавиш и щелчки мыши, оставляя речь"
        right={
          settings.enabled && running && recovering ? <Badge tone="warn">восстанавливаю устройство</Badge> : settings.enabled && running ? <Badge tone="ok">подавлено: {clicks}</Badge> : settings.enabled ? <Badge tone="info">включится при запуске</Badge> : <Badge>выключено</Badge>
        }
      >
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 md:grid-cols-2">
          <div className="space-y-4">
            <Toggle
              checked={settings.enabled}
              onChange={(v) => patch({ enabled: v })}
              label="Подавлять щелчки"
              hint="Работает на всём голосе: и с эффектами, и в режиме «Оригинал». Добавляет ≈ 11 мс задержки (только пока включено)."
            />
            {staleKinds.length > 0 && settings.enabled && (
              <Notice tone="warn">
                {staleKinds.map((k) => `${KIND_INFO[k].title}: образец записан в другом тракте микрофона (${describeChain(settings.profiles[k]!.via!)})`).join(". ")},
                а сейчас — {describeChain(nowVia!)}. Эквалайзер и шумодав меняют спектр удара, поэтому подавитель может хуже узнавать щелчки — перезапишите образец.
              </Notice>
            )}
            {!hasProfile && settings.enabled && (
              <Notice tone="warn">
                Свои звуки не записаны — работают универсальные профили клавиатуры и мыши. Они грубее: запишите клавиатуру и мышь ниже, и подавление станет точнее. Если записан только один вид, второй по-прежнему ловится универсальным профилем.
              </Notice>
            )}
          </div>
          <div className="space-y-5">
            <Slider label="Сила подавления" value={settings.strength} min={0} max={1} step={0.01} defaultValue={0.8} onChange={(v) => patch({ strength: v })} hint="Насколько глубоко гасится щелчок" />
            <Slider label="Чувствительность" value={settings.sensitivity} min={0} max={1} step={0.01} defaultValue={0.5} onChange={(v) => patch({ sensitivity: v })} hint="Выше — ловит и тихие щелчки, но может задеть резкие согласные" />
          </div>
        </div>
        {error && <Notice tone="bad" className="mt-4">{error}</Notice>}
      </Card>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-2">{(["key", "mouse"] as ClickKind[]).map(kindCard)}</div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-2">
        <Card title="Как это работает" subtitle="Запись нужна один раз">
          <ol className={cn("list-decimal space-y-2 pl-5 text-sm leading-relaxed text-zinc-400")}>
            <li>Нажмите «Записать», помолчите и сделайте 10–15 нажатий клавиш (или кликов). Приложение слушает микрофон и фиксирует момент каждого нажатия.</li>
            <li>По моментам нажатий оно находит в записи настоящий звук удара и запоминает его спектр и время затухания — это «отпечаток» вашей клавиатуры и мыши.</li>
            <li>Дальше подавитель следит за микрофоном: резкий всплеск с таким спектром вычитается из сигнала, а голос вокруг остаётся. {isDesktop() ? "Окно приложения для этого не нужно — работает и в трее." : "Вкладку можно свернуть, но не закрывать: вместе с ней голос остановится."}</li>
          </ol>
        </Card>
        <Card title="Советы" subtitle="Чтобы получилось чисто">
          <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-zinc-400">
            <li>Записывайте в той же обстановке, в которой играете или говорите: тот же микрофон, расстояние и клавиатура.</li>
            <li>Включите «Слушать свой голос» в разделе «Маршрут» и напечатайте что-нибудь — так проверите результат на слух.</li>
            <li>Если страдает голос (пропадают резкие «т», «к», «с») — снизьте чувствительность. Если щелчки пролезают — повысьте чувствительность или силу, либо перезапишите профиль.</li>
            <li>Не хватает точности — запишите профиль ещё раз, нажимая те клавиши, которые используете чаще всего (пробел, WASD, Enter).</li>
            <li>Запись использует микрофон запущенного голоса. Если голос выключен — приложение откроет микрофон на время записи само, тем же способом, что и голос{hostOs() === "windows" && " (в Windows-приложении — через Windows, поэтому образец снимается уже после Equalizer APO и других системных обработчиков)"}.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
