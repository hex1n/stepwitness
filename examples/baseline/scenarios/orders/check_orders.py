#!/usr/bin/env python3
"""Replayable checks for the orders plan (.stepwitness/plans/orders/).

Each scenario ID drives the real HTTP entry through the harness Drive recipe and
judges committed state through the harness Evidence state read. Expected values
come from the sample file and REQUIREMENTS.md r1, never from the response.

    python3 .stepwitness/scenarios/orders/check_orders.py \
        --base http://127.0.0.1:PORT --data-dir DATA \
        [--sample .stepwitness/scenarios/orders/sample-seed.json] \
        [--ids SC-01,SC-02.3] [--json out.json]

Default IDs: the plan's launch A order. Launch B (a second fresh start): --ids SC-01.B2.

Prints one line per ID: "<ID> <status>". Exit 1 when any selected ID failed.
"""
import argparse
import json
import sys
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "harness"))
from demo import drive, state  # noqa: E402  harness Drive and Evidence recipes

# Plan "执行顺序", launch A. Launch B is a second fresh start running --ids SC-01.B2.
LAUNCH_A = ["SC-01", "SC-02.1", "SC-02.1.B1", "SC-02.1.B2", "SC-02.1.B3", "SC-02.1.B4",
            "SC-02.1.B5", "SC-02.1.B6", "SC-02.2", "SC-04.1", "SC-04.2", "SC-02.4", "SC-03",
            "SC-02.3", "SC-01.B1", "SC-01.B3", "SC-01.B4"]
HELD = {i: "NEEDS-DECISION" for i in ("SC-02.1.D1", "SC-02.4.D", "SC-04.1.D", "SC-04.2.D")}
SKUS = ("PEN", "BOOK")


class Ctx:
    def __init__(self, base, data_dir, sample):
        self.base, self.data_dir, self.sample = base, data_dir, sample

    def total(self, sku, qty, coupon=None):
        """R2, computed independently of the service."""
        price = Decimal(self.sample["products"][sku]["price"])
        discount = Decimal(self.sample["coupons"][coupon]) if coupon else Decimal(0)
        return str((price * qty * (1 - discount)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))

    def stock(self, sku):
        return state(self.data_dir, "stock", sku)

    def order_count(self):
        return len(state(self.data_dir, "orders"))


def assertion(results, name, expected, actual):
    results.append({"assert": name, "expected": expected, "actual": actual, "ok": expected == actual})


def place_ok(ctx, sku, qty, coupon=None):
    """SC-01 path: success creates the order and reduces stock (R1-R3)."""
    r = []
    s0, n0 = ctx.stock(sku), ctx.order_count()
    body = {"sku": sku, "qty": qty} | ({"coupon": coupon} if coupon else {})
    status, resp = drive(ctx.base, "POST", "/orders", body)
    assertion(r, "status", 201, status)
    oid = resp.get("id") if isinstance(resp, dict) else None
    want = {"id": f"ORD-{n0 + 1:04d}", "sku": sku, "qty": qty, "coupon": coupon,
            "total": ctx.total(sku, qty, coupon)}
    assertion(r, "response fields", want, {k: resp.get(k) for k in want} if isinstance(resp, dict) else resp)
    stored = state(ctx.data_dir, "order", oid) if oid else None
    g_status, g_body = drive(ctx.base, "GET", f"/orders/{oid}") if oid else (None, None)
    assertion(r, "stored order == 201 body", resp, stored)
    assertion(r, "GET /orders/{id} == 201 body", (200, resp), (g_status, g_body))
    assertion(r, "stock", s0 - qty, ctx.stock(sku))
    assertion(r, "order count", n0 + 1, ctx.order_count())
    return r, {"request": body, "response": [status, resp], "id": oid}


def rejected(ctx, body, want_status, want_body):
    """Route R-rej(body): a rejection leaves every product's stock and the orders unchanged (R4-R7)."""
    r = []
    before = {s: ctx.stock(s) for s in SKUS}
    n0 = ctx.order_count()
    status, resp = drive(ctx.base, "POST", "/orders", body)
    if want_status == "4xx":
        assertion(r, "status is 4xx", True, 400 <= status < 500)
    else:
        assertion(r, "status", want_status, status)
    if want_body is not None:
        assertion(r, "body", want_body, resp)
    assertion(r, "stock unchanged", before, {s: ctx.stock(s) for s in SKUS})
    assertion(r, "order count unchanged", n0, ctx.order_count())
    return r, {"request": body, "response": [status, resp]}


def sc03(ctx):
    r = []
    b0, p0, n0 = ctx.stock("BOOK"), ctx.stock("PEN"), ctx.order_count()
    assertion(r, "precondition BOOK stock", ctx.sample["products"]["BOOK"]["stock"], b0)
    st1, first = drive(ctx.base, "POST", "/orders", {"sku": "BOOK", "qty": b0})
    assertion(r, "first order status", 201, st1)
    assertion(r, "first order total", ctx.total("BOOK", b0), first.get("total") if isinstance(first, dict) else None)
    st2, second = drive(ctx.base, "POST", "/orders", {"sku": "BOOK", "qty": 1})
    assertion(r, "second order", (409, {"error": "OUT_OF_STOCK", "available": 0}), (st2, second))
    assertion(r, "final BOOK stock", 0, ctx.stock("BOOK"))
    assertion(r, "PEN stock unchanged", p0, ctx.stock("PEN"))
    assertion(r, "order count", n0 + 1, ctx.order_count())
    oid = first.get("id") if isinstance(first, dict) else None
    assertion(r, "first order id", f"ORD-{n0 + 1:04d}", oid)
    assertion(r, "first order stored == 201 body", first, state(ctx.data_dir, "order", oid) if oid else None)
    assertion(r, "GET first order == 201 body", (200, first), drive(ctx.base, "GET", f"/orders/{oid}") if oid else None)
    return r, {"responses": [[st1, first], [st2, second]]}


def scenarios(ctx):
    inv = {"error": "INVALID_QTY"}
    book_stock = ctx.sample["products"]["BOOK"]["stock"]

    def needs_book_seed(fn):
        """SC-02.2, SC-04.x and SC-03 need BOOK at its seed stock."""
        def run():
            have = ctx.stock("BOOK")
            if have != book_stock:
                return None, {"blocked": f"precondition BOOK stock {book_stock}, found {have}"}
            return fn()
        return run

    def needs_pen(n, fn):
        def run():
            have = ctx.stock("PEN")
            if have < n:
                return None, {"blocked": f"precondition PEN stock >= {n}, found {have}"}
            return fn()
        return run

    q = lambda body: lambda: rejected(ctx, body, 400, inv)  # noqa: E731
    four = lambda body: lambda: rejected(ctx, body, "4xx", None)  # noqa: E731
    return {
        "SC-01": needs_pen(2, lambda: place_ok(ctx, "PEN", 2)),
        "SC-01.B1": needs_pen(3, lambda: place_ok(ctx, "PEN", 3, "SAVE10")),
        "SC-01.B2": needs_pen(10, lambda: place_ok(ctx, "PEN", ctx.sample["max_qty"])),
        "SC-01.B3": needs_pen(1, lambda: place_ok(ctx, "PEN", 1)),
        "SC-01.B4": needs_pen(5, lambda: place_ok(ctx, "PEN", 5, "SAVE10")),
        "SC-02.1": needs_pen(11, q({"sku": "PEN", "qty": 0})),
        "SC-02.1.B1": needs_pen(11, q({"sku": "PEN", "qty": ctx.sample["max_qty"] + 1})),
        "SC-02.1.B2": needs_pen(11, q({"sku": "PEN", "qty": "2"})),
        "SC-02.1.B3": needs_pen(11, q({"sku": "PEN", "qty": 2.5})),
        "SC-02.1.B4": needs_pen(11, q({"sku": "PEN"})),
        "SC-02.1.B5": needs_pen(11, q({"sku": "PEN", "qty": -1})),
        "SC-02.1.B6": needs_pen(11, q({"sku": "PEN", "qty": True})),
        "SC-02.2": needs_book_seed(lambda: rejected(ctx, {"sku": "BOOK", "qty": book_stock + 1}, 409,
                                                    {"error": "OUT_OF_STOCK", "available": book_stock})),
        "SC-02.3": needs_pen(2, lambda: rejected(ctx, {"sku": "PEN", "qty": 2, "coupon": "BOGUS"}, 400,
                                                 {"error": "INVALID_COUPON"})),
        "SC-02.4": four({"sku": "NOPE", "qty": 1}),
        "SC-03": needs_book_seed(lambda: sc03(ctx)),
        "SC-04.1": needs_book_seed(four({"sku": "BOOK", "qty": 11})),
        "SC-04.2": needs_book_seed(four({"sku": "BOOK", "qty": book_stock + 1, "coupon": "BOGUS"})),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--data-dir", required=True)
    ap.add_argument("--sample", default=str(HERE / "sample-seed.json"))
    ap.add_argument("--ids", help="comma-separated IDs, in run order (default: plan run order)")
    ap.add_argument("--json", help="write per-assertion results here")
    a = ap.parse_args()
    ctx = Ctx(a.base, a.data_dir, json.loads(Path(a.sample).read_text()))
    table = scenarios(ctx)
    ids = a.ids.split(",") if a.ids else LAUNCH_A
    out, any_failed = [], False
    for sid in ids:
        if sid in HELD:
            out.append({"id": sid, "status": "blocked", "reason": f"held: plan {HELD[sid]}, no trigger run"})
        elif sid not in table:
            out.append({"id": sid, "status": "blocked", "reason": "unknown ID for this check"})
        else:
            asserts, trace = table[sid]()
            if asserts is None:
                out.append({"id": sid, "status": "blocked", "reason": trace["blocked"] + ", no trigger run"})
            else:
                status = "passed" if all(x["ok"] for x in asserts) else "failed"
                any_failed |= status == "failed"
                out.append({"id": sid, "status": status, "assertions": asserts, "trace": trace})
        print(f"{sid} {out[-1]['status']}" + (f"  ({out[-1]['reason']})" if "reason" in out[-1] else ""))
        for x in out[-1].get("assertions", []):
            if not x["ok"]:
                print(f"    {x['assert']}: expected {x['expected']!r}, actual {x['actual']!r}")
    if a.json:
        Path(a.json).write_text(json.dumps(out, indent=2, ensure_ascii=False))
    return 1 if any_failed else 0


if __name__ == "__main__":
    sys.exit(main())
