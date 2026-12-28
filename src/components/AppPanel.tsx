import { Badge, Btn, Card, Notice, Toggle } from "./ui";
import { ShellInfo } from "@/utils/desktop";

interface Props {
  info: ShellInfo | null;
  /** Автозапуск с Windows сейчас включён. */
  autostart: boolean;
  onAutostart: (v: boolean) => void;
  autostartBusy: boolean;
  /** Ошибка включения автозапуска (например, запись в реестр запрещена политикой). */
  error: string;
  autoStartVoice: boolean;
  setAutoStartVoice: (v: boolean) => void;
  closeToTray: boolean;
  setCloseToTray: (v: boolean) => void;
  running: boolean;
  /** Тест без кабеля: голос «работает», но в программы не идёт. */
  preview?: boolean;
  muted?: boolean;
  recovering?: boolean;
  /** Эффекты выключены: идёт обычный голос. */
  bypass?: boolean;
  /** Голос идёт в обычное устройство вывода, а не в виртуальный кабель. */
  speakers?: boolean;
  /** Выбранный микрофон не подключён, голос берётся с другого. */
  backupMic?: boolean;
  /** С микрофона приходит полная тишина. */
  silent?: boolean;
  portable: boolean;
  /** Крестик действительно прячет окно в трей (переключатель включён и значок создан). */
  hidesToTray?: boolean;
  /** Включён строгий режим «Только через виртуальный микрофон». */
  virtualOnly?: boolean;
  onHide: () => void;
  onQuit: () => void;
}

/** Раздел «Программа» (только Windows-приложение): трей, автозапуск, выход. */
export function AppPanel({
  info, autostart, onAutostart, autostartBusy, error, autoStartVoice, setAutoStartVoice,
  closeToTray, setCloseToTray, running, preview = false, muted = false, recovering = false, bypass = false, speakers = false, backupMic = false, silent = false, portable, hidesToTray = true, virtualOnly = true, onHide, onQuit,
}: Props) {
  const trayOk = info?.trayAvailable !== false;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-2">
      <Card
        title="Работа в фоне"
        subtitle="Голос идёт в Discord / OBS / игры, пока запущена эта программа"
        right={
          <Badge tone={!running ? "neutral" : recovering || muted || silent || preview || speakers || bypass || backupMic ? "warn" : "ok"}>
            {!running ? "голос выключен" : recovering ? "восстанавливаю устройство" : muted ? "микрофон выключен" : silent ? "тишина с микрофона" : preview ? "тест: в программы не идёт" : speakers ? "в динамики, не в кабель" : bypass ? "эффекты выключены" : backupMic ? "запасной микрофон" : "голос работает"}
          </Badge>
        }
        className="lg:col-span-2"
      >
        <Notice tone="info">
          <b>Нужна ли программа для VB-CABLE?</b> Драйвер VB-CABLE, один раз установленный в Windows, работает сам и программы не требует. Но он
          лишь «труба»: что попало в <code>CABLE Input</code>, то выходит из <code>CABLE Output</code>. Менять голос и класть его в кабель
          должна Voicemod Studio — если её закрыть, в Discord / OBS будет тишина.{" "}
          {hidesToTray
            ? "Поэтому крестик сворачивает программу в трей, а не закрывает, и её можно запускать вместе с Windows."
            : <><b>Сейчас крестик закрывает программу</b>, и голос остановится вместе с ней: сворачивание в трей {trayOk ? "выключено" : "недоступно"}.</>}
        </Notice>
      </Card>

      <Card title="Запуск" subtitle="Чтобы голос работал сразу после включения компьютера">
        <div className="space-y-3">
          <Toggle
            checked={autostart}
            onChange={onAutostart}
            disabled={autostartBusy || info?.autostartSupported === false}
            label="Запускать вместе с Windows"
            hint={`Программа стартует при входе в систему ${trayOk ? "сразу в трей — окно не появляется" : "с открытым окном: значок в трее создать не удалось"}. Права администратора не нужны, меняется только ваш профиль.`}
          />
          {error && <Notice tone="warn">{error}</Notice>}
          {autostart && info?.autostartOther && (
            <Notice tone="warn">
              При входе в Windows запускается <b>другая копия</b> программы, а не эта: <code className="break-all">{info.autostartOther}</code>.
              У неё могут быть свои настройки. Чтобы запускалась эта, выключите и снова включите переключатель.
            </Notice>
          )}
          {portable && (
            <Notice tone="neutral">
              Портативный режим: автозапуск запоминает текущее расположение <code>.exe</code>. Если папку с программой переместить, запустите
              программу один раз из нового места — путь обновится сам.
            </Notice>
          )}
          <Toggle
            checked={autoStartVoice}
            onChange={setAutoStartVoice}
            label="Включать голос автоматически"
            hint={`При старте программы сразу запускается обработка и подача голоса ${virtualOnly ? "в виртуальный микрофон" : "в выбранное устройство вывода (это могут быть и динамики)"}. Если Windows ещё не загрузила звук или кабель, программа повторяет попытки пару минут, а после этого — когда появится новое устройство.`}
          />
        </div>
      </Card>

      <Card title="Трей" subtitle="Значок возле часов: левый клик — открыть окно, правый — меню (голос вкл/выкл, выход)">
        <div className="space-y-3">
          <Toggle
            checked={closeToTray && trayOk}
            onChange={setCloseToTray}
            disabled={!trayOk}
            label="Крестик сворачивает в трей"
            hint="Окно закрывается, а программа и голос продолжают работать. Полностью выйти — «Выход» в меню значка или кнопка ниже."
          />
          {!trayOk && <Notice tone="warn">Значок в трее создать не удалось — окно закрывается как обычно.</Notice>}
          <div className="flex flex-wrap gap-2 pt-1">
            <Btn onClick={onHide} disabled={!trayOk}>Свернуть в трей</Btn>
            <Btn onClick={onQuit} variant="danger">Выйти из программы</Btn>
          </div>
        </div>
      </Card>
    </div>
  );
}
