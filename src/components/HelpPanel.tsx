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
      <Card title="Equalizer APO — учтён, но работает снаружи">
        <p className="text-sm text-zinc-300">
          Приложение исходит из того, что Equalizer APO уже установлен и работает в системе. Эквалайзера внутри Voicemod Studio нет: весь EQ делает APO. Сейчас выбрано:{" "}
          <b className="text-fuchsia-200">{apoMode === "after" ? "APO на CABLE Output (после эффектов)" : "APO на микрофоне (до эффектов)"}</b>.
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-zinc-400">
          <li>Приложение только готовит профиль <code>voicemod.txt</code>{apoMode === "after" ? <> с <code>Device: CABLE Output</code></> : null} — подключите его в APO через <code>Include:</code>.</li>
          <li>Эхо-подавление и автоусиление браузера всегда выключены, чтобы не конфликтовать с APO.</li>
          <li>В Configurator Equalizer APO отметьте нужное устройство во вкладке «Capture devices» (а не «Playback devices»).</li>
        </ul>
      </Card>

      <Card title="APO не применяется? Почему приложение «не захватывает» обработку">
        <p className="text-sm text-zinc-300">
          Equalizer APO встраивается в Windows как <b>стрим-эффект</b> (SFX/EFX) устройства. Любое приложение, открывшее устройство в <b>raw-режиме</b> (<code>AUDCLNT_STREAMOPTIONS_RAW</code>), эти эффекты обходит.
          Именно так Chromium (Chrome, Edge, WebView2 — на нём работает это приложение) открывает микрофон, если драйвер поддерживает raw. Поэтому:
        </p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-zinc-400">
          <li><b className="text-amber-200">APO на физическом микрофоне</b> приложение не «слышит» — Chromium читает микрофон в обход APO (у виртуальных кабелей raw обычно не поддерживается, поэтому на CABLE Output APO работает).</li>
          <li><b className="text-amber-200">APO на CABLE Output</b> обрабатывает звук уже <i>после</i> приложения — внутри приложения результата не видно. Включите в карточке «Equalizer APO» → <b>«Захват результата APO»</b>: CABLE Output откроется вторым входом, появятся индикатор «После APO», спектр на графике и проверка «применяется / не применяется».</li>
          <li>Нет эффекта вообще — APO стоит не на том устройстве: микрофон ищите в <b>Capture devices</b>, а не в Playback; у каждого устройства (и у CABLE Output) отдельная галочка.</li>
        </ul>
        <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3">
          <div className="mb-1 text-sm font-semibold text-fuchsia-200">Проверка за минуту</div>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-zinc-400">
            <li>Скачайте «Тестовый профиль (−20 дБ)» в карточке APO и подключите его через <code>Include:</code> (или впишите в <code>config.txt</code> строку <code>Preamp: -20 dB</code>).</li>
            <li>CABLE Output: при включённом захвате приложение само покажет «APO применяется: −20 дБ». Микрофон: индикатор «Микрофон» должен упасть на 20 дБ — если не упал, микрофон открыт в raw-режиме.</li>
            <li>После проверки уберите тестовую строку.</li>
          </ol>
        </div>
        <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3">
          <div className="mb-1 text-sm font-semibold text-violet-200">Как заставить работать APO на микрофоне</div>
          <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-400">
            <li><b>Через кабель (надёжно):</b> Win+R → <code>mmsys.cpl</code> → Запись → микрофон → Свойства → Прослушать → «Прослушивать с данного устройства» → выберите <code>CABLE-A Input</code> (второй VB-Cable) или Hi-Fi Cable. Включите APO на микрофоне в Capture devices, а в приложении выберите входом <code>CABLE-A Output</code>. Системное «прослушивание» читает микрофон без raw — APO применяется.</li>
            <li><b>Проще:</b> ставьте APO на <b>CABLE Output</b> (режим «после») — это работает без обходов.</li>
            <li>В Equalizer APO → Device Selector → Troubleshooting options попробуйте другой режим установки: <code>SFX/EFX</code> → <code>SFX/MFX</code> → <code>LFX/GFX</code> (после смены — перезапуск службы Windows Audio).</li>
            <li>Отключите «Монопольный режим» у микрофона (Свойства → Дополнительно) и убедитесь, что «Отключить все звуковые эффекты» не отмечено.</li>
            <li>Только для старых браузеров/WebView2: запуск с <code>--disable-features=WASAPIRawAudioCapture</code> (в новых версиях Chromium этого флага уже нет). В .exe версии аргумент уже добавлен.</li>
          </ul>
        </div>
      </Card>

      <Card title="Виртуальный микрофон: как голос попадает в Discord / OBS / игры">
        <p className="mb-3 text-sm text-zinc-300">
          Пока приложение запущено, <b>весь</b> звук основного микрофона (с эффектами или без) идёт не напрямую, а через отдельное виртуальное устройство.
          Физический микрофон захватывает только Voicemod Studio, остальные программы слышат «виртуальный микрофон».
        </p>
        <pre className="mb-3 overflow-x-auto rounded-xl border border-white/10 bg-black/30 p-3 text-xs leading-relaxed text-zinc-300">{`физический микрофон → Voicemod Studio (эффекты) → CABLE Input
                                                         ↓
                  Discord / OBS / игра ← CABLE Output (виртуальный микрофон)`}</pre>
        <ol className="space-y-3">
          <Step n={1}>Установите виртуальный аудиокабель, например <b>VB-CABLE</b> (vb-audio.com/Cable) и перезагрузите компьютер. Он создаст пару устройств: <code>CABLE Input</code> (воспроизведение) и <code>CABLE Output</code> (запись). Приложение само создать аудиодрайвер не может.</Step>
          <Step n={2}>Запустите Voicemod Studio. Кабель находится автоматически: в карточке «Виртуальный микрофон» будет выбран <b>CABLE Input</b>, а в «Устройствах» — ваш физический микрофон (виртуальные кабели из списка микрофонов скрыты, чтобы не было петли).</Step>
          <Step n={3}>В Discord, OBS, игре и т. д. выберите микрофоном <b>CABLE Output</b> (приложение подсказывает точное название на схеме).</Step>
          <Step n={4}>Режим «Только через виртуальный микрофон» (включён по умолчанию) гарантирует, что голос не будет играть в динамики по умолчанию: без кабеля запуск не начнётся, а если кабель отключат во время работы — запись остановится.</Step>
          <Step n={5}>Чтобы слышать себя, включите «Прослушивание» и выберите наушники в поле «Монитор». Используйте наушники, иначе будет обратная связь.</Step>
        </ol>
      </Card>

      <Card title="Где ставить Equalizer APO — до или после эффектов">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-white/10 bg-black/20 p-3">
            <div className="mb-1 text-sm font-semibold text-fuchsia-200">B. APO на CABLE Output (после) — по умолчанию</div>
            <p className="text-sm text-zinc-400">Отметьте <b>CABLE Output</b> в Capture devices. APO обрабатывает итоговый голос уже после эффектов приложения.</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/20 p-3">
            <div className="mb-1 text-sm font-semibold text-violet-200">A. APO на реальном микрофоне (до)</div>
            <p className="text-sm text-zinc-400">Отметьте физический микрофон в <b>Capture devices</b>. APO очищает и выравнивает сигнал до эффектов: HP-фильтр, подавление гула, коррекция тембра.</p>
          </div>
        </div>
        <p className="mt-3 text-xs text-zinc-500">Профиль для APO готовится на вкладке «Профиль APO». Авто-преамп вычитает пик АЧХ, чтобы голос не клиппировал после усиления полос.</p>
        <p className="mt-1 text-xs text-zinc-500">В репозитории есть скрипт <code>tools/install-apo-profile.ps1</code>, который копирует профиль в папку APO и добавляет <code>Include:</code> в config.txt.</p>
      </Card>

      <Card title="Советы">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-zinc-400">
          <li>Используйте Chrome или Edge (Chromium): там доступен выбор устройства вывода и AudioWorklet.</li>
          <li>Эхо-подавление браузера отключено намеренно — оно портит голос с эффектами. Шумоподавление можно включить в «Студии».</li>
          <li>Задержка зависит от драйвера звуковой карты. Для минимальной задержки используйте проводные наушники и ASIO-драйвер через Windows-микшер.</li>
          <li>Сильное понижение тона (ниже −6 пт) лучше сочетать с профилем APO «Тёплый бас» — речь становится натуральнее.</li>
          <li>Двойной клик по слайдеру сбрасывает значение.</li>
        </ul>
      </Card>
    </div>
  );
}
