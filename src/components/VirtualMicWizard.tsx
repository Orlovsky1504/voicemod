import { ReactNode, useEffect, useRef, useState } from "react";
import { Btn, Notice } from "./ui";
import { VirtualMicPlan, cleanLabel } from "@/audio/virtualMic";
import { cableGuide, hostOs } from "@/utils/platform";
import { cn } from "@/utils/cn";

export type CableInstallStatus = "idle" | "installing" | "verifying" | "done" | "error";

/** Встроенный в приложение VB-CABLE (только Windows-приложение; в браузере его нет). */
export interface CableInstaller {
  available: boolean;
  version: string;
  status: CableInstallStatus;
  error: string;
  onInstall: () => void;
}

interface Props {
  scanning: boolean;
  /** Ошибка проверки устройств (например, запрещён доступ к микрофону). */
  scanError: string;
  plan: VirtualMicPlan;
  running: boolean;
  /** Микрофон выключен кнопкой: в кабель идёт тишина. */
  muted?: boolean;
  /** Эффекты выключены: в кабель идёт обычный голос. */
  bypass?: boolean;
  /** Выбран «Оригинал»: голос идёт без эффектов — обещать «выбранный голос» нечем. */
  noEffects?: boolean;
  /** Устройство пропало, идёт восстановление. */
  recovering?: boolean;
  /** С микрофона приходит полная тишина. */
  silent?: boolean;
  /** Голос берётся с запасного микрофона (его название): выбранный не подключён. */
  backupMic?: string;
  busy: boolean;
  /** Ошибка запуска обработки голоса. */
  startError: string;
  /** Включён режим «Только через виртуальный микрофон». */
  strict?: boolean;
  /** Крестик действительно прячет окно в трей (настройка включена и значок создан). */
  hidesToTray?: boolean;
  /** Автозапуск с Windows и автоматический старт голоса уже включены. */
  startsWithWindows?: boolean;
  /** Установщик встроенного VB-CABLE; не передан в браузере. */
  cable?: CableInstaller;
  onRescan: () => void;
  onStart: () => void;
  onStop: () => void;
  onClose: () => void;
}

type StepState = "done" | "active" | "todo" | "fail";

function Step({ state, title, children }: { state: StepState; title: string; children?: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        className={cn(
          "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-bold",
          state === "done" && "border-emerald-400/40 bg-emerald-500/15 text-emerald-300",
          state === "active" && "border-accent/50 bg-accent/15 text-indigo-200",
          state === "todo" && "border-white/10 bg-white/[0.03] text-zinc-600",
          state === "fail" && "border-red-400/40 bg-red-500/15 text-red-300"
        )}
        aria-hidden
      >
        {state === "done" ? "✓" : state === "fail" ? "!" : state === "active" ? <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-300" /> : "·"}
      </span>
      <div className="min-w-0 flex-1">
        <div className={cn("text-sm font-medium", state === "todo" ? "text-zinc-500" : "text-zinc-100")}>{title}</div>
        {children && <div className="mt-0.5 text-xs leading-relaxed text-zinc-400">{children}</div>}
      </div>
    </li>
  );
}

function ManualSteps() {
  const os = hostOs();
  if (os === "linux")
    return (
      <p className="mt-2 text-xs leading-relaxed text-zinc-300">
        Создайте в PipeWire / PulseAudio виртуальный выход и микрофон из его монитора, оба с «Virtual Cable» в названии, затем нажмите «Проверить ещё раз». Эта сборка в Linux не проверялась.
      </p>
    );
  if (os === "mac")
    return (
      <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-zinc-300">
        <li>
          Скачайте BlackHole 2ch (или <code>brew install blackhole-2ch</code>):
          <CopyLink />
        </li>
        <li>Запустите установщик <code>.pkg</code> и перезагрузите Mac.</li>
        <li>Нажмите «Создать виртуальный микрофон», а в Discord / OBS выберите микрофоном «BlackHole 2ch».</li>
      </ol>
    );
  return (
    <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-zinc-300">
      <li>
        Скачайте VB-CABLE (бесплатно):
        <CopyLink />
      </li>
      <li>Распакуйте архив и запустите <code>VBCABLE_Setup_x64.exe</code> от имени администратора, нажмите «Install Driver».</li>
      <li>Перезагрузите компьютер и снова откройте Voicemod Studio.</li>
      <li>Нажмите «Создать виртуальный микрофон» — всё остальное сделаю я.</li>
    </ol>
  );
}

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function CopyLink() {
  const url = cableGuide().url;
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setFailed(false);
    } catch {
      setFailed(true); // раньше кнопка молчала, и было непонятно, скопировано ли
    }
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <code className="select-all break-all text-[12px]">{url}</code>
      <Btn onClick={copy} className="!px-2.5 !py-1 !text-xs">{copied ? "Скопировано ✓" : failed ? "Не скопировалось — выделите вручную" : "Скопировать ссылку"}</Btn>
      {!isTauri && (
        <a href={url} target="_blank" rel="noopener noreferrer" className="rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-white/[0.09]">
          Открыть сайт ↗
        </a>
      )}
    </div>
  );
}

/** Обязательная по лицензии VB-Audio пометка: происхождение драйвера и возможность его поддержать. */
export function CableCredit({ version }: { version?: string }) {
  // в macOS и Linux мастер VB-CABLE не предлагает — и пометка о нём не нужна
  if (hostOs() !== "windows") return null;
  return (
    <p className="mt-4 border-t border-white/[0.06] pt-3 text-[11px] leading-relaxed text-zinc-500">
      Виртуальный кабель — <b className="text-zinc-300">VB-CABLE{version ? ` ${version}` : ""}</b> © Vincent Burel / VB-Audio Software, <code>www.vb-cable.com</code>.
      VB-CABLE — <b className="text-zinc-300">donationware</b>: любое участие приветствуется. Если драйвер вам полезен, поддержите автора: <code>vb-audio.com/Cable</code>.
    </p>
  );
}

function CableInstall({ cable }: { cable: CableInstaller }) {
  const busy = cable.status === "installing" || cable.status === "verifying";
  return (
    <div className="space-y-2.5 rounded-xl border border-accent/30 bg-accent/[0.07] px-4 py-3.5" data-testid="cable-installer">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-zinc-100">VB-CABLE {cable.version} встроен в приложение</div>
          <div className="text-[11px] text-zinc-400">Бесплатный драйвер виртуального микрофона. Скачивать ничего не нужно.</div>
        </div>
        <Btn variant="primary" onClick={cable.onInstall} disabled={busy}>
          {cable.status === "installing" ? "Идёт установка…" : cable.status === "verifying" ? "Проверяю устройство…" : cable.status === "done" || cable.status === "error" ? "Установить ещё раз" : "Установить VB-CABLE"}
        </Btn>
      </div>
      {cable.status === "idle" && (
        <p className="text-[11px] leading-relaxed text-zinc-400">
          Откроется оригинальный установщик VB-Audio — разрешите запрос администратора (UAC) и нажмите в нём «Install Driver».
          Когда он закроется, я сам найду устройство и настрою маршрут.
        </p>
      )}
      {cable.status === "installing" && (
        <Notice tone="info">Окно установщика VB-Audio открыто (оно может быть за этим окном). Нажмите в нём «Install Driver», затем «OK».</Notice>
      )}
      {cable.status === "verifying" && <Notice tone="info">Установщик закрыт. Жду, когда Windows покажет новое устройство…</Notice>}
      {cable.status === "done" && (
        <Notice tone="warn">
          Установщик закрыт, но устройство пока не появилось. Драйвер требует <b>перезагрузки компьютера</b> — перезагрузитесь и снова откройте приложение.
          Если вы отменили установку — нажмите «Установить ещё раз».
        </Notice>
      )}
      {cable.status === "error" && <Notice tone="warn">{cable.error || "Не удалось установить VB-CABLE."}</Notice>}
    </div>
  );
}

/** Что будет с голосом после закрытия окна — только то, что соответствует настройкам. */
export function keepRunningNote(desktop: boolean, hidesToTray: boolean, startsWithWindows: boolean): string {
  if (!desktop) return "Не закрывайте эту вкладку: вместе с ней голос остановится.";
  const close = hidesToTray
    ? "Закрытие окна сворачивает его в трей и голос не обрывает."
    : "Не закрывайте окно: сворачивание в трей выключено или недоступно, и вместе с программой голос остановится.";
  return startsWithWindows
    ? `${close} После включения компьютера голос запустится сам.`
    : `${close} Чтобы голос работал сразу после включения компьютера, включите автозапуск и автоматический старт голоса в разделе «Программа».`;
}

/** Мастер «Создать виртуальный микрофон»: найти кабель → настроить маршрут → запустить голос. */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function VirtualMicWizard(p: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(p.onClose);
  onCloseRef.current = p.onClose;

  // Фокус: при открытии уходит в диалог, Tab не выходит за его пределы, при закрытии возвращается на кнопку, открывшую окно
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => {
      if (prev && prev.isConnected) prev.focus();
    };
  }, []);

  // Esc закрывает окно
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCloseRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const root = dialogRef.current;
    if (!root) return;
    const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (items.length === 0) {
      e.preventDefault();
      root.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (!active || !root.contains(active)) {
      // фокус потерян (например, нажатая кнопка стала недоступной) — возвращаем его в диалог
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
      return;
    }
    if (e.shiftKey && (active === first || active === root)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // проверка не удалась — остальные шаги и «Запустить» показывать нечестно, даже если кабель в списке есть
  const ready = !p.scanError && p.plan.state === "ready" ? p.plan : null;
  const missing = !p.scanning && !p.scanError && p.plan.state === "missing";
  const live = ready && p.running;
  // голос запущен, но в кабель идёт не то, что обещает заголовок «идёт с эффектом»
  const caveat = !live
    ? ""
    : p.recovering
      ? "Устройство звука пропало — идёт восстановление, сейчас в микрофон ничего не идёт."
      : p.muted
        ? "Микрофон выключен кнопкой — другие программы получают тишину."
        : p.silent
          ? "С микрофона приходит полная тишина — проверьте, не выключен ли он и тот ли микрофон выбран."
          : p.bypass
          ? "Эффекты выключены — другие программы слышат ваш обычный голос."
          : p.backupMic !== undefined
            ? `Выбранный микрофон не подключён — голос берётся с другого${p.backupMic ? `: «${p.backupMic}»` : ""}.`
            : "";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-3 sm:items-center" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()} onKeyDown={trapTab}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="vm-wizard-title" className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-white/10 bg-ink-800 p-5 shadow-2xl shadow-black/60 outline-none">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-accent to-accent-2 text-xl shadow-lg shadow-accent/25">🎙️</div>
            <div>
              <h2 id="vm-wizard-title" className="text-base font-bold">Виртуальный микрофон</h2>
              <p className="text-xs text-zinc-500">Голос из Voicemod Studio — как отдельный микрофон для Discord, OBS и игр</p>
            </div>
          </div>
          <button onClick={p.onClose} aria-label="Закрыть" className="rounded-lg px-2 py-1 text-zinc-400 hover:bg-white/[0.08] hover:text-white">✕</button>
        </div>

        <ol className="mt-5 space-y-4">
          <Step
            state={p.scanError ? "fail" : p.scanning ? "active" : ready ? "done" : p.plan.state === "missing" ? "fail" : "todo"}
            title={p.scanning ? "Проверяю аудио-устройства…" : ready ? "Виртуальный кабель найден" : missing ? "Виртуальный кабель не найден" : "Проверка устройств"}
          >
            {p.scanError ? p.scanError : ready ? `Воспроизведение: «${cleanLabel(ready.sink.label)}»` : missing ? "В системе нет виртуального аудио-устройства." : p.scanning ? "Браузер может запросить доступ к микрофону — он нужен, чтобы увидеть названия устройств." : undefined}
          </Step>

          <Step state={ready ? "done" : "todo"} title="Маршрут настроен">
            {!ready ? undefined : p.strict === false
              ? `${p.running ? "Голос уже идёт" : "Выход настроен"} в виртуальный кабель — маршрут не менялся. Режим «Только через виртуальный микрофон» выключен.`
              : `Голос ${p.running ? "уходит" : "пойдёт"} только в виртуальный кабель, а не в динамики («Только через виртуальный микрофон»).`}
          </Step>

          <Step
            state={caveat ? "active" : live ? "done" : ready ? (p.startError ? "fail" : "active") : "todo"}
            title={caveat ? "Голос запущен, но есть нюанс" : live ? "Голос обрабатывается и идёт в виртуальный микрофон" : p.busy ? "Запускаю обработку голоса…" : "Запуск обработки голоса"}
          >
            {p.startError || caveat || (ready && !live && !p.busy ? "Нажмите «Запустить», чтобы начать." : undefined)}
          </Step>
        </ol>

        {ready && (
          <div className="mt-5 rounded-xl border border-cyan-400/25 bg-cyan-500/[0.07] px-4 py-3.5">
            <div className="text-[11px] uppercase tracking-wider text-cyan-200/70">В Discord / OBS / игре выберите микрофон</div>
            <div className="mt-1 break-words text-lg font-bold text-cyan-300">{ready.micForApps}</div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">
              {/* выключенные микрофон или эффекты, тишина, восстановление: строкой выше сказано, что это не выбранный голос */}
              {caveat || p.muted || p.bypass
                ? "Выбранный голос программы с этим микрофоном получат, когда голос запущен, а микрофон и эффекты включены и работают."
                : p.noEffects
                  ? "Сейчас выбран «Оригинал»: программы с этим микрофоном получают ваш голос без эффектов. Чтобы изменить его, выберите другой в разделе «Голос»."
                  : "Пока голос запущен, программы, где выбран этот микрофон, получают вас с выбранным голосом."}{" "}
              Остальные слышат обычный микрофон.{" "}
              {keepRunningNote(isTauri, p.hidesToTray !== false, p.startsWithWindows === true)}
              {!ready.source && " Если устройства записи нет в списке программы, перезапустите её."}
            </p>
          </div>
        )}

        {missing && (
          <div className="mt-5 space-y-3">
            {p.cable?.available ? (
              <>
                <CableInstall cable={p.cable} />
                <details className="text-xs text-zinc-400">
                  <summary className="cursor-pointer select-none text-zinc-300 hover:text-white">Установить вручную</summary>
                  <ManualSteps />
                </details>
              </>
            ) : (
              <>
                <Notice tone="warn">
                  {hostOs() === "windows" ? (
                    <>Приложение не может создать звуковое устройство само — Windows разрешает это только драйверу. Один раз поставьте бесплатный драйвер <b>VB-CABLE</b>: он станет вашим виртуальным микрофоном, а Voicemod Studio будет менять через него голос.</>
                  ) : (
                    <>Приложение не может создать звуковое устройство само. Нужен <b>{cableGuide().name}</b>: он станет вашим виртуальным микрофоном, а Voicemod Studio будет менять через него голос.</>
                  )}
                </Notice>
                <ManualSteps />
              </>
            )}
            <p className="text-[11px] text-zinc-500">Если драйвер уже установлен, но не виден — нажмите «Проверить ещё раз»: окно также само заметит новое устройство.</p>
          </div>
        )}

        {p.plan.state === "no-labels" && !p.scanning && !p.scanError && (
          <Notice tone="warn" className="mt-5">Названия устройств недоступны — разрешите доступ к микрофону и нажмите «Проверить ещё раз».</Notice>
        )}

        <div className="mt-6 flex flex-wrap justify-end gap-2">
          {(missing || p.scanError || p.plan.state === "no-labels") && <Btn onClick={p.onRescan} disabled={p.scanning}>{p.scanning ? "Проверяю…" : "Проверить ещё раз"}</Btn>}
          {ready && !p.running && <Btn variant="primary" onClick={p.onStart} disabled={p.busy}>{p.busy ? "Запуск…" : "Запустить"}</Btn>}
          {ready && p.running && <Btn variant="danger" onClick={p.onStop}>Остановить</Btn>}
          <Btn variant={live ? "primary" : "ghost"} onClick={p.onClose}>{live ? "Готово" : "Закрыть"}</Btn>
        </div>
        <CableCredit version={p.cable?.available ? p.cable.version : undefined} />
      </div>
    </div>
  );
}
