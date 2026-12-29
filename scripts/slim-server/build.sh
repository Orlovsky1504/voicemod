#!/usr/bin/env bash
# Сборка компактных архивов сервера AI-голосов.
# Нужны: python3, 7zz, x86_64-w64-mingw32-gcc, ~15 ГБ диска, ~3 ГБ ОЗУ.
# Вход: распакованный lite-архив в ./x (внутри папка MMVCServerSIO).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
x86_64-w64-mingw32-gcc -Os -s -static -o client_stub.exe "$here/client_stub.c"
for p in uni rtx; do
  cp -al x "$p"
  PYTHONPATH="$here" python3 "$here/prune.py" "$p" "$p"
done
PYTHONPATH="$here" python3 "$here/verify.py"
for p in uni rtx; do
  (
    cd "$p/MMVCServerSIO"
    # Electron-клиент и файлы Chromium, нужные только ему
    rm -rf voice-changer-native-client.exe resources resources.pak locales chrome_*_percent.pak \
      icudtl.dat LICENSES.chromium.html libGLESv2.dll libEGL.dll vk_swiftshader.dll \
      vk_swiftshader_icd.json vulkan-1.dll v8_context_snapshot.bin snapshot_blob.bin \
      ffmpeg.dll d3dcompiler_47.dll version
    cp ../../client_stub.exe voice-changer-native-client.exe
  )
  name=nvidia; [ "$p" = rtx ] && name=rtx
  (cd "$p" && 7zz a -t7z -m0=lzma2 -mx=9 -md=192m -mfb=128 -ms=on -mmt=2 \
    "../MMVCServerSIO_win_onnxgpu-cuda_v.1.5.3.18a-$name.7z" MMVCServerSIO)
done
