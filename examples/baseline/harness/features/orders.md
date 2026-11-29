# orders：下单

- **Reach:** `POST $BASE/orders`，服务由 [HARNESS.md](../HARNESS.md) 的 Launch 启动。需要的数据是种子商品 `PEN`（库存 20）和 `BOOK`（库存 3）。verified 2026-11-29（`PEN`），[证明记录](../../runs/orders/20261129-1307-harness-proof/proof.txt)。
- **Drive:**
  1. 记下下单前库存：`demo.py state --data-dir $DATA stock <SKU>`。
  2. `demo.py drive --base $BASE POST /orders '{"sku":"<SKU>","qty":<n>[,"coupon":"<code>"]}'`。
  3. 成功时用返回的 `id` 读 `demo.py state --data-dir $DATA order <id>` 和 `GET /orders/<id>`。
  verified 2026-11-29（`PEN` × 2，无优惠券），[证明记录](../../runs/orders/20261129-1307-harness-proof/proof.txt)。
- **End state:** 库存减少 `qty`，存储里有该订单，金额等于 REQUIREMENTS.md R2 独立算出的值。被拒时库存和订单数都不变（R7）。成功路径 verified 2026-11-29，[证明记录](../../runs/orders/20261129-1307-harness-proof/proof.txt)；被拒路径 verified 2026-11-29（数量非法、超库存、未知商品、未知优惠券都已驱动），[运行报告](../../runs/orders/20261129-1315/20261129-orders-e2e-test-report.md)。产品在两处不满足这里的预期，预期保持不变：未知优惠券被拒后库存仍减少（[ISS-02](../../runs/orders/20261129-1315/issues/ISS-02-invalid-coupon-consumes-stock.md)），qty 10 被拒（[ISS-01](../../runs/orders/20261129-1315/issues/ISS-01-qty-10-rejected.md)）。
- **Gotchas:**
  - 订单号按数据目录递增，场景共用一次启动时不要写死 `ORD-0001`，用返回的 `id`。derived from source（`app.py` 的 `next_order`）。
  - 被拒请求的响应正确不代表状态没变，必须前后各读一次库存和订单数。verified 2026-11-29：未知优惠券的响应正确，库存却减少了，见 ISS-02。
  - `BOOK` 只有 3 本，几个场景共用一次启动时先读当前库存再构造缺货数量。

## 场景检查

- `.stepwitness/scenarios/orders/check_orders.py`：断言计划 `20261129-orders-e2e-test-plan.md` 的全部可执行 ID。
  一次全新启动跑启动 A：`python3 .stepwitness/scenarios/orders/check_orders.py --base $BASE --data-dir $DATA`；
  第二次全新启动跑启动 B：同一命令加 `--ids SC-01.B2`。样本默认取同目录的 `sample-seed.json`，可用 `--sample` 换。
