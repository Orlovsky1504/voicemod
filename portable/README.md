# Портативная версия (приоритетная)

Здесь лежит готовая портативная сборка релиза **v1.10.0** (собрана GitHub Actions из тега `v1.10.0`, контрольные суммы
совпадают с `SHA256SUMS.txt` релиза):

| Файл | Что это |
|---|---|
| `Voicemod-Studio-Portable-1.10.0.zip` | **рекомендуется**: программа + папка `VB-CABLE` (оригинальный пакет) + `Install-VB-CABLE.cmd` + `README-PORTABLE.txt` |
| `Voicemod-Studio-1.10.0-portable.exe` | то же приложение одним файлом; VB-CABLE встроен и ставится кнопкой «Установить VB-CABLE» в мастере |
| `SHA256SUMS.txt` | контрольные суммы (`sha256sum -c SHA256SUMS.txt`) |

Файлы шаблона пакета: `README-PORTABLE.txt`, `Install-VB-CABLE.cmd`. Сборка пакета — `scripts/package-portable.sh`.
Источник истины для новых версий — [Releases](../../../releases/latest); эти файлы обновляются вместе с релизом.

Портативный режим: настройки и кэш WebView2 хранятся в `Voicemod-Studio-Data` рядом с `.exe`.
VB-CABLE © VB-Audio Software, www.vb-cable.com — donationware: <https://vb-audio.com/Cable/>.
