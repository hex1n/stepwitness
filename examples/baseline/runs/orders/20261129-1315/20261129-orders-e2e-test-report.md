# orders 端到端验收报告

**结论**：下单主流程可用，但有两处会直接造成业务损失。一次买 10 件（需求允许的上限）会被错误拒绝，订单丢失（[ISS-01](issues/ISS-01-qty-10-rejected.md)）；输错优惠券时订单被拒、库存却照样扣减，可售库存会悄悄流失（[ISS-02](issues/ISS-02-invalid-coupon-consumes-stock.md)）。两处都要改产品代码，需要另行授权。错误优先级和小数数量的四个问题需求没有规定，等产品负责人定。

**计数**：选中 22 个 ID：16 `passed`，2 `failed`，4 `blocked`（`NEEDS-DECISION` 挂起，未触发），0 `skipped`，0 `unverified`。

通过的场景按 `examples/demo-app/REQUIREMENTS.md` r1 判定：成功下单的金额、订单号、存储和 `GET` 回读一致；数量非法、超库存、未知商品都被拒且不改库存。未覆盖：金额舍入方式（种子数据下 half up 与 half even 不可区分，`BLOCKED`，缺夹具）、并发、`GET /stock`（`OUT-OF-SCOPE`），以及上面四个待定项。

## 运行上下文

| 项 | 值 |
|---|---|
| 计划 | [20261129-orders-e2e-test-plan.md](../../../plans/orders/20261129-orders-e2e-test-plan.md)，sha256 `c18b909954da320c6cef4ee057da7d3a969cfbf66e1f41ffdb27d9d759060e4b`，无覆盖改动 |
| 选择 | 整份计划：启动 A 按计划“执行顺序”17 个 ID，启动 B 1 个；4 个 `.D` 子项持有 `NEEDS-DECISION`，记 `blocked`，未触发 |
| 需求权威 | `examples/demo-app/REQUIREMENTS.md` r1，sha256 `fd772da5ea9f376431eeee1b31acf8b9a6971e31879ccce03aff952840936534` |
| 被测源码 | HEAD `a21432746880f111d54a06e6c45ade811d3f356c` 加未提交的 `examples/demo-app/`；`app.py` sha256 `ed36562b23a7acc989563899107e45ac0fa77df824ab4fdd064ece212ef58ea0`；Python 3.13.18，直接运行源码，无构建 |
| 目标 | HARNESS 的本地进程目标：每次启动一个全新临时数据目录，进程和数据都归本次运行所有；无替身 |
| 用例 | [check_orders.py](../../../scenarios/orders/check_orders.py) sha256 `c7462fbcbb5329500197cea4c7f97dbe613216f01dc521b08db82de0132597c5`；样本 [sample-seed.json](../../../scenarios/orders/sample-seed.json) sha256 `1f7f95589a91c7254d0aedc8b56d18fa246d39a8836ef621eba66c95d378549a`；harness [demo.py](../../../harness/demo.py) sha256 `159ea766cd3be63b7830fbfebb2cec014042dacc198b94e791e4863a942b43c9` |
| 时间 | 2026-11-29 13:15（UTC），两次启动合计约 1 秒 |

全部原始输出：[run-transcript.txt](attachments/run-transcript.txt)。逐条断言的预期和实际：[launch-a-results.json](attachments/launch-a-results.json)、[launch-b-results.json](attachments/launch-b-results.json)。目标归本次运行所有且可重启，下面的重跑命令代替逐请求原始输出。

## 场景结果

每条的预期取自计划对应字段，oracle 为 `specified`（R1–R7），金额由用例按 R2 独立计算；标 `derived` 的字段见计划。成功场景都断言：状态码、响应字段、存储中的订单 = 201 响应体、`GET /orders/{id}` = 201 响应体、库存、订单数。被拒场景都断言：状态码、错误体、两种商品库存前后不变、订单数不变。

### SC-01 `passed`

`PEN` qty 2 → `201`，`ORD-0001`，`total` `"3.98"`；库存 20 → 18；订单数 1。6/6。

### SC-02.1 `passed`

qty 0 → `400` `INVALID_QTY`；库存、订单数不变。4/4。

### SC-02.1.B1 `passed`

qty 11 → `400` `INVALID_QTY`；不变。4/4。

### SC-02.1.B2 `passed`

qty `"2"` → `400` `INVALID_QTY`；不变。4/4。

### SC-02.1.B3 `passed`

qty 2.5 → `400` `INVALID_QTY`；不变。4/4。

### SC-02.1.B4 `passed`

缺 qty → `400` `INVALID_QTY`；不变。4/4。

### SC-02.1.B5 `passed`

qty −1 → `400` `INVALID_QTY`；不变。4/4。

### SC-02.1.B6 `passed`

qty `true` → `400` `INVALID_QTY`；不变。4/4。

### SC-02.1.D1 `blocked`

qty `2.0` 该接受还是拒绝，需求未定（`NEEDS-DECISION`）。未触发。

### SC-02.2 `passed`

`BOOK` qty 4（库存 3）→ `409` `{"error":"OUT_OF_STOCK","available":3}`；不变。4/4。

### SC-02.3 `failed`

`PEN` qty 2 + 券 `BOGUS` → 响应 `400` `INVALID_COUPON` 正确、订单数不变，但 `PEN` 库存 18 → 16，违反 R7。3/4。见 [ISS-02](issues/ISS-02-invalid-coupon-consumes-stock.md)。

### SC-02.4 `passed`

未知 SKU → `4xx`（`derived`，实际 404）；不变。3/3。

### SC-02.4.D `blocked`

未知商品的响应码和错误体需求未定（`NEEDS-DECISION`）。未触发。

### SC-03 `passed`

`BOOK` qty 3 → `201` `"37.50"`；再下 qty 1 → `409` `available` 0；`BOOK` 0，`PEN` 不变，订单数 +1。10/10。

### SC-04.1 `passed`

`BOOK` qty 11（同时非法且超库存）→ `4xx`（实际 400）；不变。3/3。具体报哪个错误挂在 SC-04.1.D。

### SC-04.1.D `blocked`

该报 `INVALID_QTY` 还是 `OUT_OF_STOCK` 未定（`NEEDS-DECISION`）。未触发。

### SC-04.2 `passed`

`BOOK` qty 4 + 券 `BOGUS` → `4xx`（实际 409）；不变。3/3。

### SC-04.2.D `blocked`

该报 `OUT_OF_STOCK` 还是 `INVALID_COUPON` 未定（`NEEDS-DECISION`）。未触发。

### SC-01.B1 `passed`

`PEN` qty 3 + `SAVE10` → `201` `"5.37"`，`ORD-0003`；库存 −3。6/6。

### SC-01.B3 `passed`

`PEN` qty 1 → `201` `"1.99"`，`ORD-0004`；库存 −1。6/6。

### SC-01.B4 `passed`

`PEN` qty 5 + `SAVE10` → `201` `"8.96"`（8.955 half up），`ORD-0005`；库存 −5。6/6。

### SC-01.B2 `failed`

启动 B，全新 F1：`PEN` qty 10 → 预期 `201` `ORD-0001` `"19.90"`、库存 10、订单 1；实际 `400` `INVALID_QTY`、库存 20、订单 0，违反 R4。0/6。用例在非 201 时仍比较存储和 `GET` 与响应体，这两条的读数没有意义，状态码、库存、订单数三条已足以判定。见 [ISS-01](issues/ISS-01-qty-10-rejected.md)。

## 发现

| 问题 | 影响场景 | 类别 | 处置 | 下一步 |
|---|---|---|---|---|
| [ISS-01](issues/ISS-01-qty-10-rejected.md) 数量 10 被拒 | SC-01.B2 | `product` | `OPEN` | 修 `app.py:53` 上界，重跑 SC-01.B2、SC-02.1 组 |
| [ISS-02](issues/ISS-02-invalid-coupon-consumes-stock.md) 无效券扣库存 | SC-02.3 | `product` | `OPEN` | 校验全部通过后再扣库存，重跑启动 A |

待定项（需求负责人）：SC-02.1.D1、SC-02.4.D、SC-04.1.D、SC-04.2.D，各自的问题写在计划对应节点。

## 重跑与清理

```bash
.stepwitness/harness/launch.sh <run-dir>/launch-a          # 打印 BASE= DATA= PID= LOG=
python3 .stepwitness/scenarios/orders/check_orders.py --base $BASE --data-dir $DATA
.stepwitness/harness/cleanup.sh $PID $DATA
.stepwitness/harness/launch.sh <run-dir>/launch-b
python3 .stepwitness/scenarios/orders/check_orders.py --base $BASE --data-dir $DATA --ids SC-01.B2
.stepwitness/harness/cleanup.sh $PID $DATA
```

两次启动的进程（3772、3816）已停止，临时数据目录已删除；清理脚本的回执和独立检查（`test -e` 不存在、`kill -0` 失败）见 transcript 的 “Cleanup” 一节。清理前的存储快照保留为 [launch-a-store-before-cleanup.json](attachments/launch-a-store-before-cleanup.json)、[launch-b-store-before-cleanup.json](attachments/launch-b-store-before-cleanup.json)。没有遗留业务数据。

本次写入的文件：本目录全部内容。用例在 `.stepwitness/scenarios/orders/`，项目没有测试命令，CI 脚本也不收集它。
