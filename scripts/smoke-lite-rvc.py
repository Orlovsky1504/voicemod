#!/usr/bin/env python3
"""Проверка сборки на Windows: сервер стартует, а RVC действительно преобразует звук.

Запуск: python smoke-lite-rvc.py КАТАЛОГ_С_MMVCServerSIO.exe
"""
import base64
import json
import math
import struct
import subprocess
import sys
import time
import urllib.request
import uuid
from pathlib import Path

URL = "http://127.0.0.1:18888"


def call(path, data=None, headers=None, timeout=600):
    req = urllib.request.Request(URL + path, data=data, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def setting(key, val):
    b = uuid.uuid4().hex
    body = "".join(f'--{b}\r\nContent-Disposition: form-data; name="{n}"\r\n\r\n{v}\r\n'
                   for n, v in (("key", key), ("val", val))) + f"--{b}--\r\n"
    res = call("/update_settings", body.encode(), {"Content-Type": f"multipart/form-data; boundary={b}"})
    if res is None:
        raise RuntimeError(f"сервер не принял {key}={val}")
    return res


def convert():
    """Шесть блоков по 0,5 с. Ошибку модели сервер прячет за тишиной, поэтому тишина на выходе - провал."""
    peak = 0
    for i in range(6):
        pcm = struct.pack("<24000h", *(int(9000 * math.sin(2 * math.pi * 180 * (i * 24000 + n) / 48000))
                                       for n in range(24000)))
        body = json.dumps({"timestamp": i, "buffer": base64.b64encode(pcm).decode()}).encode()
        res = call("/test", body, {"Content-Type": "application/json"})
        if not isinstance(res, dict):
            raise RuntimeError(f"ошибка преобразования: {res}")
        out = base64.b64decode(res["changedVoiceBase64"])
        peak = max([peak] + [abs(x) for x in struct.unpack(f"<{len(out) // 2}h", out)])
    if not peak:
        raise RuntimeError("на выходе тишина")
    return peak


def run(slot, gpu, f0):
    setting("modelSlotIndex", int(time.time()) * 1000 + slot["slotIndex"])
    setting("gpu", gpu)
    setting("f0Detector", f0)
    started = time.time()
    peak = convert()
    print(f"OK: {slot['name']} onnx={slot['isONNX']} gpu={gpu} f0={f0} пик={peak} "
          f"блок 0,5 с за {(time.time() - started) / 6 * 1000:.0f} мс", flush=True)


def main():
    home = Path(sys.argv[1]).resolve()
    log = open("smoke-server.log", "w", encoding="utf-8", errors="replace")
    server = subprocess.Popen([str(home / "MMVCServerSIO.exe"), "-p", "18888", "--https", "false"],
                              cwd=home, stdout=log, stderr=log)
    try:
        deadline = time.time() + 1500  # первый запуск скачивает базовые модели
        while True:
            try:
                info = call("/info", timeout=10)
                break
            except OSError:
                if server.poll() is not None or time.time() > deadline:
                    raise RuntimeError("сервер не поднялся")
                time.sleep(5)
        print("сервер отвечает; видеокарты CUDA:", info.get("gpus"))
        slots = [s for s in info["modelSlots"] if s.get("voiceChangerType") == "RVC"]
        pth = next((s for s in slots if not s["isONNX"]), None)
        onnx = next((s for s in slots if s["isONNX"]), None)
        if pth:
            run(pth, -1, "rmvpe")
            exported = call("/onnx")
            if not exported or not exported.get("filename"):
                raise RuntimeError(f"экспорт в ONNX не удался: {exported}")
            print("OK: экспорт в ONNX", exported["filename"])
        if onnx:
            run(onnx, -1, "rmvpe_onnx")
            try:
                run(onnx, 0, "rmvpe_onnx")
            except Exception as e:  # на машине сборки нет видеокарты, DirectML здесь не показателен
                print("::warning::DirectML не проверен на этой машине:", e)
        if not (pth or onnx):
            raise RuntimeError("сервер не скачал ни одного образца RVC")
        if not onnx:
            print("::warning::образца ONNX нет, путь ONNX не проверен")
    finally:
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(server.pid)], capture_output=True)
        log.close()
        print("---- конец лога сервера ----")
        print(Path("smoke-server.log").read_text(encoding="utf-8", errors="replace")[-6000:])


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
