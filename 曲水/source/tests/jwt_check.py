import base64
import json
import time

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature


def good(head, key, aud):
    un = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
    t, k = head.removeprefix("vapid t=").split(", k=")
    h, b, s = t.split(".")
    pub, raw = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), un(key)), un(s)
    pub.verify(encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")), f"{h}.{b}".encode(), ec.ECDSA(hashes.SHA256()))
    c = json.loads(un(b))
    return k == key and c["aud"] == aud and time.time() < c["exp"] < time.time() + 86400 and c["sub"].startswith("mailto:")
