import { ReactNode } from "react";
import { Card } from "./ui";

const Step = ({ n, children }: { n: number; children: ReactNode }) => (
  <li className="flex gap-3">
    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-accent to-accent-2 text-xs font-bold text-ink-950">{n}</span>
    <span className="text-sm leading-relaxed text-zinc-300">{children}</span>
  </li>
);

export function HelpPanel() {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Как голос попадает в Discord / OBS / игры" subtitle="Приложение само не создаёт аудиодрайвер — используется бесплатный виртуальный кабель">
        <pre className="mb-4 overflow-x-auto rounded-xl border border-white/10 bg-black/30 p-3 text-xs leading-relaxed text-zinc-300">{`микрофон → [обработка «до»] → Voicemod Studio → CABLE Input
                                                      ↓
        Discord / OBS / игра ← [обработка «после»] ← CABLE Output`}</pre>
        <ol className="space-y-3">
          <Step n={1}>Установите виртуальный аудиокабель <b>VB-CABLE</b> — в Windows-приложении он встроен: «Создать виртуальный микрофон» → «Установить VB-CABLE» (в браузере — скачайте с vb-audio.com/Cable). Если Windows попросит, перезагрузите компьютер. VB-CABLE — donationware © VB-Audio (www.vb-cable.com), поддержать автора можно там же. Появятся <code>CABLE Input</code> (воспроизведение) и <code>CABLE Output</code> (запись).</Step>
          <Step n={2}>Запустите приложение. Кабель находится автоматически, а в разделе «Маршрут» выбран ваш микрофон.</Step>
          <Step n={3}>В Discord, OBS или игре выберите микрофоном <b>CABLE Output</b> (точное название подсказывает раздел «Маршрут»).</Step>
          <Step n={4}>Режим «Только через виртуальный микрофон» не даёт голосу уйти в динамики: без кабеля запуск не начнётся, а если кабель отключат, запись остановится.</Step>
          <Step n={5}>Чтобы слышать себя, включите «Прослушивание» и выберите наушники.</Step>
        </ol>
      </Card>

      <Card title="Как приложение учитывает стороннюю обработку" subtitle="Раздел «Обработка»">
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-zinc-400">
          <li>Микрофоны, уже обработанные программой (<b className="text-zinc-200">NVIDIA Broadcast, Krisp, Wave Link, Sonar, VoiceMeeter</b>), находятся по названию и разрешены к выбору — они не считаются кабелем.</li>
          <li>Для программ без своего устройства (<b className="text-zinc-200">Equalizer APO, эффекты драйвера</b>) отметьте их вручную и укажите, где они стоят: до приложения (на микрофоне) или после (на CABLE Output).</li>
          <li>Если шумы уже убирает внешняя программа, <b className="text-zinc-200">шумоподавление браузера отключается</b> — двойная обработка портит голос. Автоусиление и эхоподавление браузера выключены всегда.</li>
          <li>Приложение предупредит о возможной двойной обработке: два шумодава, АРУ плюс большое усиление, несколько эквалайзеров.</li>
          <li><b className="text-zinc-200">Проверка результата</b> читает CABLE Output вторым входом и показывает, на сколько дБ внешняя обработка «после» меняет сигнал.</li>
        </ul>
      </Card>

      <Card title="Обработка «до» не слышна?" subtitle="Особенность Chromium, на котором работает приложение">
        <p className="text-sm leading-relaxed text-zinc-400">
          Equalizer APO и эффекты драйвера встроены в Windows как стрим-эффекты устройства. Chromium (Chrome, Edge, WebView2) открывает микрофон в <b>raw-режиме</b>
          (<code>AUDCLNT_STREAMOPTIONS_RAW</code>), если драйвер его поддерживает, а такой поток эффекты обходит. Поэтому:
        </p>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-zinc-400">
          <li>Обработка в виде <b className="text-zinc-200">отдельного виртуального микрофона</b> (NVIDIA Broadcast, Krisp, VoiceMeeter) работает всегда — выбирайте именно его.</li>
          <li>Обработка <b className="text-zinc-200">на CABLE Output</b> (APO, VoiceMeeter) работает всегда — у виртуальных кабелей raw обычно нет.</li>
          <li>Эффекты <b className="text-zinc-200">на физическом микрофоне</b> приложение может не услышать. Проверка: меняйте усиление в программе и смотрите индикатор «Микрофон» — если он не реагирует, эффект обойдён.</li>
          <li>Надёжный обход: Win+R → <code>mmsys.cpl</code> → Запись → микрофон → Свойства → «Прослушать» → «Прослушивать с данного устройства» → второй кабель (<code>CABLE-A Input</code>). В приложении выберите микрофоном <code>CABLE-A Output</code>. Системное «прослушивание» читает микрофон без raw.</li>
          <li>В Equalizer APO → Device Selector → Troubleshooting options попробуйте режим установки <code>SFX/EFX</code> → <code>SFX/MFX</code> → <code>LFX/GFX</code> и отключите «Монопольный режим» у микрофона.</li>
        </ul>
      </Card>

      <Card title="Советы">
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-zinc-400">
          <li>Используйте Chrome или Edge (Chromium): там доступны выбор устройства вывода и AudioWorklet. Десктопная версия уже работает на WebView2.</li>
          <li>Не ставьте один и тот же кабель и микрофоном, и выходом: приложение это блокирует, чтобы не было петли.</li>
          <li>Шумоподавление браузера включайте, только если шумы больше нечем убрать.</li>
          <li>Задержка зависит от драйвера звуковой карты; для минимальной задержки используйте проводные наушники.</li>
          <li>Двойной клик по ползунку сбрасывает значение.</li>
        </ul>
      </Card>
    </div>
  );
}
