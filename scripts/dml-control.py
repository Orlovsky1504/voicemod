"""Контроль: создаёт ли вообще ONNX Runtime сессию DirectML на этой машине (вне сервера)."""
import sys

import onnxruntime as ort

try:
    s = ort.InferenceSession(sys.argv[1], providers=["DmlExecutionProvider"], provider_options=[{"device_id": 0}])
    print("CONTROL: чистый onnxruntime-directml создал сессию:", s.get_providers())
except Exception as e:
    print("CONTROL: чистый onnxruntime-directml тоже не работает:", str(e)[:400])
