# 🎛️ Voicemod Studio

Изменение голоса в реальном времени прямо в браузере — с полной поддержкой **Equalizer APO**.
Никаких установок и серверов: всё работает локально через Web Audio API, один HTML-файл.

![stack](https://img.shields.io/badge/React-19-61dafb) ![stack](https://img.shields.io/badge/Web%20Audio-AudioWorklet-a855f7) ![license](https://img.shields.io/badge/license-MIT-green)

## Возможности

- 🎭 **14 готовых голосов**: мужской, женский, ребёнок, бурундук, монстр, робот, далек, космос, пещера, рация, диктор, тёмный лорд, призрак.
- 🎚️ **Ручная настройка**: питч (±12 полутонов), кольцевая модуляция («робот»), искажение, эхо, реверб, громкость.
- 📈 **Параметрический эквалайзер** в стиле Equalizer APO: PK, LSC, HSC, LP, HP, NO, до 31 полосы, перетаскивание точек на графике, живой спектр.
- 🔌 **Интеграция с Equalizer APO**
  - экспорт `Preamp:` + `Filter n: ON …` (Parametric) или `GraphicEQ:`;
  - импорт существующих конфигов APO (в т.ч. AutoEQ/Peace);
  - авто-преамп (вычитание пика АЧХ — без клиппинга);
  - строка `Device:` для привязки к устройству, готовая строка `Include: voicemod.txt`;
  - режим «встроенный EQ выключен» — когда эквализацию делает сам APO, чтобы не было двойной обработки;
  - формулы биквадов (RBJ) идентичны APO, поэтому АЧХ на графике соответствует реальной.
- 🎧 Выбор микрофона, выхода (виртуальный кабель) и отдельного монитора для наушников.
- 💾 Настройки сохраняются в браузере.

## Быстрый старт

1. Скачайте `Voicemod-Studio.html` из [Releases](../../releases/latest) и откройте в **Chrome / Edge**.
2. Нажмите **▶ Запустить** и разрешите доступ к микрофону.
3. Выберите голос на вкладке «Голос».

### Использование в Discord / OBS / играх

1. Установите [VB-CABLE](https://vb-audio.com/Cable/).
2. В Voicemod Studio: вход — ваш микрофон, выход — **CABLE Input**.
3. В Discord/OBS/игре выберите микрофоном **CABLE Output**.
4. Чтобы слышать себя, включите «Прослушивание» и выберите наушники (только в наушниках!).

## Equalizer APO

Схема сигнала:

```
Микрофон ─► [APO на микрофоне*] ─► Voicemod Studio ─► [встроенный EQ] ─► CABLE Input
                                                                            │
                                         CABLE Output ─► [APO на CABLE Output*] ─► Discord / OBS
```

\* Выберите **один** из вариантов (или оба, но с разными задачами):

| Вариант | Где включить в Configurator | Когда использовать | Встроенный EQ |
|---|---|---|---|
| A. До эффектов | Capture devices → физический микрофон | чистка/выравнивание исходного микрофона | можно оставить |
| B. После эффектов | Capture devices → CABLE Output | финальная коррекция итогового голоса | **отключить** |

Установка профиля:

1. Вкладка **«Эквалайзер · APO»** → настройте кривую → **Скачать voicemod.txt**.
2. Положите файл в `C:\Program Files\EqualizerAPO\config\` и добавьте в `config.txt` строку `Include: voicemod.txt`.
   Или запустите (от администратора):
   ```powershell
   .\tools\install-apo-profile.ps1 -Profile "$env:USERPROFILE\Downloads\voicemod.txt"
   ```
3. Equalizer APO применяет изменения на лету. Удалить профиль: `-Remove`.

Поддерживаемые директивы при импорте: `Preamp`, `Filter n: ON|OFF PK|LS|LSC|HS|HSC|LP|LPQ|HP|HPQ|NO`, `GraphicEQ` (преобразуется в 15 PK-полос). Остальные директивы игнорируются.

> Полки в Web Audio имеют фиксированную добротность 0.707 (как LSC/HSC в APO по умолчанию), поэтому для них Q не редактируется.

## Разработка

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # dist/index.html — один самодостаточный файл
```

Структура:

```
src/audio/worklet.ts   питч-шифтер (AudioWorklet, две линии задержки с окном Ханна)
src/audio/engine.ts    граф: mic → pitch → ring-mod → distortion → echo → reverb → EQ → limiter → out
src/audio/eq.ts        биквады RBJ, экспорт/импорт Equalizer APO
src/audio/presets.ts   пресеты голоса
src/components/*       интерфейс
tools/                 скрипт установки профиля в Equalizer APO
```

## Релизы

Релиз создаётся по тегу `v*` через GitHub Actions (`.github/workflows/release.yml`): собирается `Voicemod-Studio.html` и `Voicemod-Studio.zip`.

## Ограничения

- Задержка ≈ 40–80 мс (окно питч-шифтера + аудиодрайвер).
- Питч-шифтер временной (не сохраняет форманты) — для экстремальных значений голос звучит «мультяшно», это часть эффекта.
- Выбор устройства вывода работает только в Chromium-браузерах.

## Лицензия

MIT
