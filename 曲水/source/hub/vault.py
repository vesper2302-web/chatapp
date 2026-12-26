"""密钥。用 Windows 的 DPAPI 加密，只有这台电脑上的这个用户能解开。"""
import ctypes
import json
import os
from ctypes import wintypes

SALT = b"qushui-vault-1"


class _Blob(ctypes.Structure):
    _fields_ = [("n", wintypes.DWORD), ("p", ctypes.POINTER(ctypes.c_char))]


def _crypt(fn, data):
    src = _Blob(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    salt = _Blob(len(SALT), ctypes.cast(ctypes.create_string_buffer(SALT, len(SALT)), ctypes.POINTER(ctypes.c_char)))
    out = _Blob()
    # 1 = CRYPTPROTECT_UI_FORBIDDEN
    if not fn(ctypes.byref(src), None, ctypes.byref(salt), None, None, 1, ctypes.byref(out)):
        raise ctypes.WinError()
    try:
        return ctypes.string_at(out.p, out.n)
    finally:
        ctypes.windll.kernel32.LocalFree(out.p)


def seal(data):
    return _crypt(ctypes.windll.crypt32.CryptProtectData, data)


def unseal(data):
    return _crypt(ctypes.windll.crypt32.CryptUnprotectData, data)


class Vault:
    def __init__(self, path):
        self.path = path
        self.broken = False
        self.d = {}
        if path.exists():
            try:
                self.d = json.loads(unseal(path.read_bytes()))
            except Exception:
                # 换了用户或电脑就解不开。留着原文件，重新填即可。
                self.broken = True
                os.replace(path, path.with_suffix(".old"))

    def get(self, k, default=None):
        return self.d.get(k, default)

    def set(self, k, v):
        if v is None:
            self.d.pop(k, None)
        else:
            self.d[k] = v
        tmp = self.path.with_suffix(".tmp")
        with open(tmp, "wb") as f:
            f.write(seal(json.dumps(self.d).encode()))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)
