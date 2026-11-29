#!/usr/bin/env python3
"""Drive and Evidence recipes for the demo order service (HARNESS.md).

Import it from a scenario check, or call it from the command line:

    python3 .stepwitness/harness/demo.py drive  --base http://127.0.0.1:8765 POST /orders '{"sku":"PEN","qty":2}'
    python3 .stepwitness/harness/demo.py state  --data-dir /tmp/demo-data stock PEN
    python3 .stepwitness/harness/demo.py state  --data-dir /tmp/demo-data orders
"""
import argparse
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path


def drive(base, method, path, body=None, timeout=5):
    """Send one HTTP request; return (status, parsed JSON body)."""
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read() or b"null")


def state(data_dir, query, arg=None):
    """Read committed state straight from the store file, not through the API.

    query: "stock" (arg = SKU) -> int, "orders" -> {id: order}, "order" (arg = id) -> order or None
    """
    store = json.loads((Path(data_dir) / "store.json").read_text())
    if query == "stock":
        return store["products"][arg]["stock"]
    if query == "orders":
        return store["orders"]
    if query == "order":
        return store["orders"].get(arg)
    raise ValueError(f"unknown state query {query!r}")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("drive")
    d.add_argument("--base", required=True)
    d.add_argument("method")
    d.add_argument("path")
    d.add_argument("body", nargs="?")
    s = sub.add_parser("state")
    s.add_argument("--data-dir", required=True)
    s.add_argument("query", choices=["stock", "orders", "order"])
    s.add_argument("arg", nargs="?")
    a = ap.parse_args()
    if a.cmd == "drive":
        status, body = drive(a.base, a.method, a.path, json.loads(a.body) if a.body else None)
        print(json.dumps({"status": status, "body": body}))
        return 0
    print(json.dumps(state(a.data_dir, a.query, a.arg)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
