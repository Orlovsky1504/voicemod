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
PTH = "https://huggingface.co/wok000/vcclient_model/resolve/main/rvc/amitaro_contentvec_256/amitaro48k.pth"


def call(path, data=None, headers=None, timeout=600):
    req = urllib.request.Request(URL + path, data=data, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def form(path, fields, file=None):
    b = uuid.uuid4().hex
    body = b"".join(f'--{b}\r\nContent-Disposition: form-data; name="{n}"\r\n\r\n{v}\r\n'.encode()
                    for n, v in fields)
    if file:
        body += (f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{file.name}"\r\n\r\n'.encode()
                 + file.read_bytes() + b"\r\n")
    return call(path, body + f"--{b}--\r\n".encode(), {"Content-Type": f"multipart/form-data; boundary={b}"})


def import_pth(info):
    """Как кнопка "Добавить" в приложении: свой .pth в свободный слот."""
    file = Path("sample.pth").resolve()
    urllib.request.urlretrieve(PTH, file)
    slot = next(s["slotIndex"] for s in info["modelSlots"] if s.get("voiceChangerType") is None)
    form("/upload_file", [("filename", file.name)], file)
    params = {"voiceChangerType": "RVC", "slot": slot, "isSampleMode": False, "sampleId": "",
              "files": [{"name": file.name, "kind": "rvcModel", "dir": ""}], "params": {}}
    form("/load_model", [("slot", slot), ("isHalf", "false"), ("params", json.dumps(params))])
    return next(s for s in call("/info")["modelSlots"] if s["slotIndex"] == slot)


def setting(key, val):
    res = form("/update_settings", [("key", key), ("val", val)])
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
    server = subprocess.Popen([str(home / "MMVCServerSIO.exe"), "-p", "18888", "--https", "false", "--logLevel", "info"],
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
        onnx = next((s for s in info["modelSlots"] if s.get("voiceChangerType") == "RVC" and s["isONNX"]), None)
        if not onnx:
            raise RuntimeError("сервер не скачал образец RVC ONNX")
        run(onnx, -1, "rmvpe_onnx")
        pth = import_pth(info)
        run(pth, -1, "rmvpe")
        exported = call("/onnx")
        if not exported or not exported.get("filename"):
            raise RuntimeError(f"экспорт в ONNX не удался: {exported}")
        print("OK: экспорт .pth в ONNX:", exported["filename"], flush=True)
        try:
            run(onnx, 0, "rmvpe_onnx")
        except Exception as e:  # на машине сборки нет видеокарты
            print("::warning::DirectML не проверен на этой машине:", e)
    finally:
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(server.pid)], capture_output=True)
        log.close()
        print("---- конец лога сервера ----")
        print(Path("smoke-server.log").read_text(encoding="utf-8", errors="replace")[-6000:])
        detail = home / "vcclient.log"
        if detail.exists():
            lines = detail.read_text(encoding="utf-8", errors="replace").splitlines()
            print("---- ошибки из vcclient.log ----")
            print("\n".join(x[:400] for x in lines if any(w in x for w in ("rror", "xception", "Dml", "DML", "887A")))[-6000:])


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
