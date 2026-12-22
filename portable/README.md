# Шаблон портативного пакета

Здесь лежат **только файлы шаблона**, из которых GitHub Actions собирает портативный пакет релиза:

| Файл | Что это |
|---|---|
| `README-PORTABLE.txt` | инструкция, которая кладётся в `Voicemod-Studio-Portable-x.y.z.zip` |
| `Install-VB-CABLE.cmd` | запуск оригинального установщика VB-CABLE из пакета |

Готовые сборки (`Voicemod-Studio-Portable-x.y.z.zip`, `Voicemod-Studio-x.y.z-portable.exe`, установщик, `SHA256SUMS.txt`)
**в репозитории не хранятся** — скачивайте их из [Releases](../../../releases/latest): там всегда актуальная версия
с контрольными суммами. (Раньше здесь лежала сборка v1.10.0 — она устарела на несколько версий и была удалена, чтобы
её не скачивали по ошибке.)

Сборка пакета — `scripts/package-portable.sh`.

Портативный режим: настройки и кэш WebView2 хранятся в `Voicemod-Studio-Data` рядом с `.exe`.
VB-CABLE © VB-Audio Software, www.vb-cable.com — donationware: <https://vb-audio.com/Cable/>.
