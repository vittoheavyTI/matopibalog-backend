#!/usr/bin/env python3
"""Receptor local de webhook DocuSeal: HMAC + idempotência. Só stdlib.

Uso:
  DOCUSEAL_WEBHOOK_SECRET='whsec_...' python3 scripts/webhook-receiver.py [porta]
No DocuSeal (Settings > Webhooks) aponte para:
  http://host.docker.internal:8799/webhook   (app em container, receptor no host)
  http://127.0.0.1:8799/webhook              (tudo no mesmo host/rede)
Assinatura oficial: header X-Docuseal-Signature = "<timestamp>.<hex>",
hex = HMAC-SHA256(secret, "<timestamp>.<raw_body>"), tolerância 300s.
Idempotência: chave = sha256(event_type + id do objeto + timestamp do payload);
reentregas (retry do DocuSeal) retornam 200 sem reprocessar.
"""
import hashlib, hmac, json, os, sys, time
from http.server import BaseHTTPRequestHandler, HTTPServer

SECRET = os.environ.get("DOCUSEAL_WEBHOOK_SECRET", "")
SEEN_FILE = os.path.join(os.path.dirname(__file__), "..", "webhook-vistos.jsonl")
seen = set()
if os.path.exists(SEEN_FILE):
    for line in open(SEEN_FILE):
        try: seen.add(json.loads(line)["chave"])
        except Exception: pass

def verificar(raw: bytes, header: str) -> bool:
    if not SECRET or not header or "." not in header:
        return False
    ts, sig = header.split(".", 1)
    try:
        if abs(time.time() - int(ts)) > 300:
            return False
    except ValueError:
        return False
    esperado = hmac.new(SECRET.encode(), f"{ts}.".encode() + raw, hashlib.sha256).hexdigest()
    return hmac.compare_digest(esperado, sig)

class H(BaseHTTPRequestHandler):
    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if SECRET and not verificar(raw, self.headers.get("X-Docuseal-Signature", "")):
            self.send_response(401); self.end_headers(); self.wfile.write(b"assinatura invalida"); return
        try:
            payload = json.loads(raw)
        except Exception:
            self.send_response(400); self.end_headers(); return
        data = payload.get("data") or {}
        chave = hashlib.sha256(
            f"{payload.get('event_type')}|{data.get('id')}|{payload.get('timestamp')}".encode()
        ).hexdigest()
        duplicado = chave in seen
        if not duplicado:
            seen.add(chave)
            with open(SEEN_FILE, "a") as f:
                f.write(json.dumps({"chave": chave, "event_type": payload.get("event_type"),
                                    "data_id": data.get("id"), "recebido_em": time.time()}) + "\n")
            # TODO Matopiba: aqui entra a atualização idempotente do frete/contrato,
            # chaveada por data.id / external_id — nunca por ordem de chegada.
            print(f"[webhook] {payload.get('event_type')} id={data.get('id')}", flush=True)
        else:
            print(f"[webhook] duplicado ignorado {payload.get('event_type')} id={data.get('id')}", flush=True)
        self.send_response(200); self.end_headers(); self.wfile.write(b"ok")
    def log_message(self, *a): pass

if __name__ == "__main__":
    porta = int(sys.argv[1]) if len(sys.argv) > 1 else 8799
    print(f"ouvindo em 127.0.0.1:{porta} (HMAC {'ligado' if SECRET else 'DESLIGADO - so teste local'})")
    HTTPServer(("127.0.0.1", porta), H).serve_forever()
