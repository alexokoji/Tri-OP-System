# Tri-Pay: send a signed event to Tri-OP (Python 3, pip install requests).
import hashlib, hmac, json, os, time, uuid, requests
TRIOP = os.environ.get("TRIOP_BASE_URL", "https://ops.triconna.com")
SECRET = os.environ["TRIPAY_WEBHOOK_SECRET"].encode()      # the shared secret Triconna gave you

def send_event(type_, data, event_id=None):
    body = json.dumps({"event_id": event_id or str(uuid.uuid4()), "type": type_, "company_code": "TRC", "data": data}, separators=(",", ":"))
    ts = str(int(time.time()))
    sig = hmac.new(SECRET, f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()      # sign exactly these bytes
    r = requests.post(TRIOP + "/integrations/tripay/webhooks", data=body.encode(),
                      headers={"Content-Type": "application/json", "x-tripay-timestamp": ts, "x-tripay-signature": sig}, timeout=30)
    if not r.ok: raise RuntimeError(f"Tri-OP answered {r.status_code}: {r.json().get('message')}")   # not 2xx: send again later with the same event id
    return r.json()

# ---- example: remove the # marks to try it ----
# print(send_event("estate.prices.synced", {"estate_ref": "TP-EST-ACH", "prices": [{"size_sqm": 450, "price_kobo": 405000000}]}, "price-sync-1"))
