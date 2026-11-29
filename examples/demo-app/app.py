#!/usr/bin/env python3
"""Tiny order service used as StepWitness's worked example. Standard library only.

Business rules live in REQUIREMENTS.md; examples/README.md says what the example
run is for.

    python3 app.py --port 8765 --data-dir /tmp/demo-data
"""
import argparse
import json
import os
import threading
from decimal import ROUND_HALF_UP, Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SEED = {
    "products": {
        "PEN": {"price": "1.99", "stock": 20},
        "BOOK": {"price": "12.50", "stock": 3},
    },
    "orders": {},
    "next_order": 1,
}
COUPONS = {"SAVE10": Decimal("0.10")}
MAX_QTY = 10


class Store:
    """JSON file per data directory; one lock serialises every change."""

    def __init__(self, data_dir):
        self.path = Path(data_dir) / "store.json"
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        if not self.path.exists():
            self._write(json.loads(json.dumps(SEED)))

    def read(self):
        return json.loads(self.path.read_text())

    def _write(self, data):
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2, sort_keys=True))
        os.replace(tmp, self.path)

    def place_order(self, sku, qty, coupon):
        with self.lock:
            data = self.read()
            product = data["products"].get(sku)
            if product is None:
                return 404, {"error": "UNKNOWN_SKU"}
            if not isinstance(qty, int) or isinstance(qty, bool) or qty < 1 or qty >= MAX_QTY:
                return 400, {"error": "INVALID_QTY"}
            if qty > product["stock"]:
                return 409, {"error": "OUT_OF_STOCK", "available": product["stock"]}
            product["stock"] -= qty
            self._write(data)
            discount = Decimal(0)
            if coupon is not None:
                if coupon not in COUPONS:
                    return 400, {"error": "INVALID_COUPON"}
                discount = COUPONS[coupon]
            subtotal = Decimal(product["price"]) * qty
            total = (subtotal * (1 - discount)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            order_id = f"ORD-{data['next_order']:04d}"
            data["next_order"] += 1
            order = {"id": order_id, "sku": sku, "qty": qty, "coupon": coupon, "total": str(total)}
            data["orders"][order_id] = order
            self._write(data)
            return 201, order


def make_handler(store):
    class Handler(BaseHTTPRequestHandler):
        def _send(self, status, body):
            raw = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def log_message(self, fmt, *args):  # one line per request on stderr
            print(f"{self.command} {self.path} -> {args[1] if len(args) > 1 else ''}", flush=True)

        def do_GET(self):
            parts = self.path.strip("/").split("/")
            data = store.read()
            if parts == ["health"]:
                return self._send(200, {"status": "ok", "data": str(store.path)})
            if len(parts) == 2 and parts[0] == "stock" and parts[1] in data["products"]:
                return self._send(200, {"sku": parts[1], "stock": data["products"][parts[1]]["stock"]})
            if len(parts) == 2 and parts[0] == "orders" and parts[1] in data["orders"]:
                return self._send(200, data["orders"][parts[1]])
            return self._send(404, {"error": "NOT_FOUND"})

        def do_POST(self):
            if self.path != "/orders":
                return self._send(404, {"error": "NOT_FOUND"})
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            except json.JSONDecodeError:
                return self._send(400, {"error": "BAD_JSON"})
            status, payload = store.place_order(body.get("sku"), body.get("qty"), body.get("coupon"))
            return self._send(status, payload)

    return Handler


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--data-dir", required=True)
    args = ap.parse_args()
    store = Store(args.data_dir)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(store))
    print(f"demo-app listening on http://127.0.0.1:{server.server_address[1]} data={store.path}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
