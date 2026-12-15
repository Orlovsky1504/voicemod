import { ApoMode } from "@/audio/apo";
import { Card } from "./ui";

const Step = ({ n, children }: { n: number; children: React.ReactNode }) => (
  <li className="flex gap-3">
    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-fuchsia-500 text-xs font-bold text-white">{n}</span>
    <span className="text-sm text-zinc-300">{children}</span>
  </li>
);

export function HelpPanel({ apoMode }: { apoMode: ApoMode }) {
  return (
    <div className="space-y-4">
      <Card title="Equalizer APO — уже учтён">
        <p className="text-sm text-zinc-300">
          Приложение исходит из того, что Equalizer APO установлен и работает. Текущий режим:{" "}
          <b className="text-fuchsia-200">{apoMode === "after" ? "APO на CABLE Output (после эффектов)" : apoMode === "before" ? "APO на микрофоне (до эффектов)" : "без APO"}</b>.
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-zinc-400">
          <li>В режиме «после» встроенный EQ отключается автоматически, а экспортируемый профиль содержит <code>Device: CABLE Output</code>.</li>
          <li>Эхо-подавление и автоусиление браузера всегда выключены, чтобы не конфликтовать с APO.</li>
          <li>Настройки APO: в Configurator отметьте нужное устройство в «Capture devices» (а не «Playback devices»).</li>
        </ul>
      </Card>

      <Card title="Как использовать голос в Discord / OBS / играх">
        <ol className="space-y-3">
          <Step n={1}>Установите виртуальный аудиокабель, например <b>VB-CABLE</b> (vb-audio.com/Cable). Он создаст пару устройств: <code>CABLE Input</code> (воспроизведение) и <code>CABLE Output</code> (запись).</Step>
          <Step n={2}>В Voicemod Studio выберите <b>микрофон</b> как вход, а <b>CABLE Input</b> — как «Выход (в приложения)».</Step>
          <Step n={3}>В Discord, OBS, игре и т. д. выберите микрофоном <b>CABLE Output</b>.</Step>
          <Step n={4}>Чтобы слышать себя, включите «Прослушивание» и выберите наушники в поле «Монитор». Используйте наушники, иначе будет обратная связь.</Step>
        </ol>
      </Card>

      <Card title="Где ставить Equalizer APO — до или после эффектов">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-white/10 bg-black/20 p-3">
            <div className="mb-1 text-sm font-semibold text-violet-200">A. APO на реальном микрофоне (до)</div>
            <p className="text-sm text-zinc-400">В Configurator отметьте физический микрофон во вкладке <b>Capture devices</b>. APO очищает и выравнивает сигнал до обработки эффектами: HP-фильтр, подавление гула, коррекция тембра. Встроенный EQ приложения можно оставить включённым для финальной подстройки.</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/20 p-3">
            <div className="mb-1 text-sm font-semibold text-fuchsia-200">B. APO на CABLE Output (после)</div>
            <p className="text-sm text-zinc-400">Отметьте <b>CABLE Output</b> в Capture devices. APO будет обрабатывать итоговый голос. В этом случае <b>отключите встроенный EQ</b> на вкладке «Эквалайзер», чтобы не получить двойную обработку.</p>
          </div>
        </div>
        <p className="mt-3 text-xs text-zinc-500">Профиль для APO экспортируется на вкладке «Эквалайзер · APO». Авто-преамп вычитает пик АЧХ, чтобы голос не клиппировал после усиления полос.</p>
        <p className="mt-1 text-xs text-zinc-500">В репозитории есть скрипт <code>tools/install-apo-profile.ps1</code>, который копирует профиль в папку APO и добавляет <code>Include:</code> в config.txt.</p>
      </Card>

      <Card title="Советы">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-zinc-400">
          <li>Используйте Chrome или Edge (Chromium): там доступен выбор устройства вывода и AudioWorklet.</li>
          <li>Эхо-подавление браузера отключено намеренно — оно портит голос с эффектами. Шумоподавление можно включить в «Студии».</li>
          <li>Задержка зависит от драйвера звуковой карты. Для минимальной задержки используйте проводные наушники и ASIO-драйвер через Windows-микшер.</li>
          <li>Сильное понижение тона (ниже −6 пт) лучше сочетать с эквалайзером «Тёплый бас» — речь становится натуральнее.</li>
          <li>Двойной клик по слайдеру сбрасывает значение.</li>
        </ul>
      </Card>
    </div>
  );
}
