# Tri-OP client for Python 3 (pip install requests). Keep the key on your server.
import os, uuid, requests

BASE_URL = os.environ.get("TRIOP_BASE_URL", "https://ops.triconna.com")
API_KEY = os.environ["TRIOP_API_KEY"]          # the key Triconna gave you

def triop(method, path, query=None, body=None, idempotency_key=None, files=None):
    headers = {"Authorization": "Bearer " + API_KEY}
    if method == "POST" and not files:
        headers["Idempotency-Key"] = idempotency_key or str(uuid.uuid4())   # a retry with the same key never creates a second record
    r = requests.request(method, BASE_URL + "/api/v1" + path, params=query, json=body, files=files, headers=headers, timeout=30)
    data = r.json() if r.content else None
    if not r.ok:
        raise RuntimeError(f"Tri-OP answered {r.status_code}: {data and data.get('message')}")
    return data

# ---- examples: remove the comment marks to try them ----
# estates = triop("GET", "/estates", query={"page_size": 3})
# print("estates:", [e["name"] for e in estates["data"]])

# lead = triop("POST", "/leads", idempotency_key="website-lead-5521",
#              body={"name": "Tola Bello", "phone": "08051112222", "email": "tola@example.com", "ready_for_inspection": True})
# print("lead id:", lead["data"]["id"])

# ticket = triop("POST", "/tickets", body={"subject": "Enquiry: payment plans", "requester_name": "Tola Bello",
#                "requester_phone": "08051112222", "category": "enquiry", "description": "Please send the 12 month plan."})
# print("reference to show the person:", ticket["data"]["ticket_no"])
