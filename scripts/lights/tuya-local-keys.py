"""One-off: fetch each Tuya bulb's local key through a Smart Life QR login.

No Tuya IoT Platform subscription is needed (the same login Home Assistant's Tuya integration uses).
Usage: python tuya-local-keys.py <user code from Smart Life: Me > Settings > Account and Security>
Shows a QR image to scan in Smart Life (Me > top-right scan icon), waits, then saves
name, id and local key per device, DPAPI-encrypted (a PowerShell credential), to %LOCALAPPDATA%\\noctis-secrets\\tuya-local.xml.
Needs: pip install tuya-device-sharing-sdk "qrcode[pil]"
"""
import json, os, subprocess, sys, time

import qrcode
from tuya_sharing import LoginControl, Manager, SharingTokenListener

CLIENT_ID, SCHEMA = "HA_3y9q4ak7g4ephrvke", "haauthorize"
user_code = sys.argv[1]
login = LoginControl()
qr = login.qr_code(CLIENT_ID, SCHEMA, user_code)
if not qr.get("success"):
    sys.exit(f"QR request refused: {qr.get('msg') or qr.get('code')} (check the user code)")
shot = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tuya-qr.png")
qrcode.make("tuyaSmart--qrLogin?token=" + qr["result"]["qrcode"]).save(shot)
print("QR saved:", shot, flush=True)

for _ in range(60):  # about 3 minutes
    ok, info = login.login_result(qr["result"]["qrcode"], CLIENT_ID, user_code)
    if ok:
        break
    time.sleep(3)
else:
    sys.exit("Timed out waiting for the scan")

class Listener(SharingTokenListener):
    def update_token(self, token_info): pass

manager = Manager(CLIENT_ID, user_code, info["terminal_id"], info["endpoint"], info, Listener())
manager.update_device_cache()
found = {
    d.id: {"name": d.name, "category": d.category, "ip": d.ip, "key": d.local_key, "online": d.online}
    for d in manager.device_map.values()
}
for i, d in found.items():
    print(f"{d['name']:<20} {i}  ip={d['ip']}  category={d['category']}  online={d['online']}")

out = os.path.join(os.environ["LOCALAPPDATA"], "noctis-secrets", "tuya-local.xml")
# The node reads it like its other logins: a PSCredential whose password is the JSON map id -> key.
subprocess.run(
    ["powershell", "-NoProfile", "-Command",
     "$p = [Console]::In.ReadToEnd() | ConvertTo-SecureString -AsPlainText -Force;"
     f"[pscredential]::new('tuya-local', $p) | Export-Clixml -LiteralPath '{out}'"],
    input=json.dumps({i: {"key": d["key"]} for i, d in found.items()}), text=True, check=True)
os.remove(shot)
print("Saved", out)
