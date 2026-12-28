#!/usr/bin/env python3
"""Собирает облегчённый MMVCServerSIO из официального архива w-okada/voice-changer 1.5.3.18a.

Что меняется: PyTorch CUDA -> PyTorch CPU той же версии, ONNX Runtime CUDA -> DirectML той же версии,
убраны окно Electron, отладочные файлы и веса, не нужные RVC. API сервера не меняется.
Модели .onnx считаются на любой видеокарте с DirectX 12, модели .pth - на процессоре.

Запуск: python build-lite-rvc.py [--work КАТАЛОГ]   (нужен Python 3.9+, для .7z - установленный 7-Zip)
"""
import argparse
import hashlib
import re
import shutil
import subprocess
import urllib.request
import zipfile
from pathlib import Path

ROOT = "MMVCServerSIO/"
SOURCES = {
    "server": (
        "https://huggingface.co/wok000/vcclient000/resolve/main/MMVCServerSIO_win_onnxgpu-cuda_v.1.5.3.18a.zip",
        "d3b3458a3e7f9944336f446477d10a0987ca12fc97b2e6f5ab0aa75e50577ceb",
    ),
    "torch": (
        "https://download.pytorch.org/whl/cpu/torch-2.0.1%2Bcpu-cp310-cp310-win_amd64.whl",
        "ca88b499973c4c027e32c4960bf20911d7e984bd0c55cda181dc643559f3d93f",
    ),
    "torchaudio": (
        "https://download.pytorch.org/whl/cpu/torchaudio-2.0.2%2Bcpu-cp310-cp310-win_amd64.whl",
        "514995f6418d193caf1a2e06c912f603959ec6d8557b48ef52a9ceb8e5d180d1",
    ),
    "onnxruntime": (
        "https://files.pythonhosted.org/packages/fb/ca/df1be197f1fe093f8aaf8f2edb670d2fc0e0cf39e0ca5dc0c3286900d4fb/"
        "onnxruntime_directml-1.13.1-cp310-cp310-win_amd64.whl",
        "4f02c2b84f70c352f6673dfa65c6656836057830b99eec8dc4c1c30fa11a0b96",
    ),
}

# из официального архива не берётся
DROP_SERVER = re.compile(
    r"^(torch|functorch|onnxruntime|torchaudio/lib|nvfuser|locales)/"
    # окно Electron: сервер переживает его отсутствие, управляет им Voicemod Studio
    r"|^(voice-changer-native-client\.exe|ffmpeg\.dll|libEGL\.dll|libGLESv2\.dll|vk_swiftshader.*|vulkan-1\.dll"
    r"|d3dcompiler_47\.dll|icudtl\.dat|snapshot_blob\.bin|v8_context_snapshot\.bin|[^/]*\.pak"
    r"|LICENSES\.chromium\.html)$"
    # детектор тона "crepe" на PyTorch; вместо него есть crepe_full / crepe_tiny на ONNX
    r"|^torchcrepe/assets/full\.pth$"
    r"|^fairseq/examples/hubert/tests/"
)
# из пакетов PyTorch не нужно то, что требуется только для компиляции расширений и тестов
DROP_WHEEL = re.compile(r"^torch/(include|test|share|bin)/|\.(lib|h|hpp|cpp|pyi)$")

# Сервер докачивает эти веса при первом запуске, хотя RVC ими не пользуется. Пустой файл отменяет загрузку.
STUBS = [
    "pretrain/hubert/hubert-soft-0d54a1f4.pt",
    "pretrain/nsf_hifigan/model",
    "pretrain/nsf_hifigan/config.json",
    "pretrain/nsf_hifigan/nsf_hifigan.onnx",
    "pretrain/whisper_tiny.pt",
]

README = """MMVCServerSIO lite (на основе w-okada/voice-changer 1.5.3.18a, MIT)

Распакуйте и укажите эту папку в Voicemod Studio, раздел "AI-голоса".
Модели .onnx считаются на видеокарте через DirectML. Модели .pth считаются на процессоре:
переведите их в ONNX кнопкой экспорта в программе.
Своего окна у этой сборки нет. Не работают DDSP-SVC, Diffusion-SVC и детектор тона "crepe".
"""


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(1 << 20):
            h.update(block)
    return h.hexdigest()


def fetch(name: str, cache: Path) -> Path:
    url, digest = SOURCES[name]
    path = cache / url.rsplit("/", 1)[1].replace("%2B", "+")
    if not path.exists():
        print("скачиваю", path.name, flush=True)
        part = path.with_suffix(".part")
        with urllib.request.urlopen(url) as src, part.open("wb") as dst:
            shutil.copyfileobj(src, dst, 1 << 20)
        part.rename(path)
    if sha256(path) != digest:
        raise SystemExit(f"{path.name}: контрольная сумма не совпала, удалите файл и повторите")
    return path


def extract(archive: Path, dest: Path, pick):
    """pick(имя в архиве) -> путь внутри dest или None."""
    with zipfile.ZipFile(archive) as z:
        for info in z.infolist():
            rel = None if info.is_dir() else pick(info.filename)
            if rel is None:
                continue
            target = (dest / rel).resolve()
            if not target.is_relative_to(dest.resolve()):
                raise SystemExit(f"подозрительный путь в архиве: {info.filename}")
            target.parent.mkdir(parents=True, exist_ok=True)
            with z.open(info) as src, target.open("wb") as dst:
                shutil.copyfileobj(src, dst, 1 << 20)


def server_file(name: str):
    rel = name.removeprefix(ROOT)
    return None if rel == name or DROP_SERVER.search(rel) else rel


def wheel_file(prefixes: tuple):
    return lambda n: n if n.startswith(prefixes) and not DROP_WHEEL.search(n) else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", type=Path, default=Path("lite-build"))
    args = ap.parse_args()
    cache, out = args.work / "cache", args.work / "MMVCServerSIO"
    cache.mkdir(parents=True, exist_ok=True)
    shutil.rmtree(out, ignore_errors=True)

    extract(fetch("server", cache), out, server_file)
    extract(fetch("torch", cache), out, wheel_file(("torch/", "functorch/")))
    extract(fetch("torchaudio", cache), out, wheel_file(("torchaudio/lib/",)))
    extract(fetch("onnxruntime", cache), out, wheel_file(("onnxruntime/capi/",)))
    # .py из пакета onnxruntime уже вшиты в .exe, на диске нужны только библиотеки
    for py in (out / "onnxruntime").rglob("*.py"):
        py.unlink()
    shutil.rmtree(out / "onnxruntime/capi/training", ignore_errors=True)

    for stub in STUBS:
        (out / stub).parent.mkdir(parents=True, exist_ok=True)
        (out / stub).write_bytes(b"")
    (out / "README-LITE.txt").write_text(README, encoding="utf-8-sig")

    seven = shutil.which("7z") or shutil.which("7zz")
    packed = args.work / ("MMVCServerSIO_lite_directml." + ("7z" if seven else "zip"))
    packed.unlink(missing_ok=True)
    if seven:
        subprocess.run([seven, "a", "-t7z", "-mx=9", "-ms=on", str(packed.resolve()), "MMVCServerSIO"],
                       cwd=args.work, check=True)
    else:
        shutil.make_archive(str(packed.with_suffix("")), "zip", args.work, "MMVCServerSIO")

    before = (cache / SOURCES["server"][0].rsplit("/", 1)[1]).stat().st_size
    after = packed.stat().st_size
    unpacked = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"\nархив: {before / 1e6:.0f} МБ -> {after / 1e6:.0f} МБ (-{100 - 100 * after / before:.1f}%)")
    print(f"после распаковки: {unpacked / 1e6:.0f} МБ")


if __name__ == "__main__":
    main()
