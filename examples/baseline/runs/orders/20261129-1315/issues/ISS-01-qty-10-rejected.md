# ISS-01 数量 10 被拒：合法上界下不了单

- **业务影响**：顾客一次买 10 件（需求允许的上限）会被拒为 `INVALID_QTY`，订单丢失；1–9 件不受影响。
- **类别**：`product`
- **处置**：`OPEN`，负责人：未指派（修复需要产品代码的修改授权，本次运行不改代码）
- **来源运行**：[20261129-orders-e2e-test-report.md](../20261129-orders-e2e-test-report.md)，启动 B；源码为 HEAD `a214327` 加未提交的 `examples/demo-app/`，`app.py` sha256 `ed36562b23a7…`
- **受影响场景**：[SC-01.B2](../20261129-orders-e2e-test-report.md#sc-01b2-failed)

## 复现

1. 全新数据目录启动：`.stepwitness/harness/launch.sh <run-dir>`，记下 `BASE`、`DATA`。
2. `python3 .stepwitness/scenarios/orders/check_orders.py --base $BASE --data-dir $DATA --ids SC-01.B2`

## 预期与实际

| 项 | 预期（REQUIREMENTS.md r1：R1、R2、R4） | 实际 |
|---|---|---|
| 响应 | `201`，`id` = `ORD-0001`，`total` = `"19.90"` | `400` `{"error":"INVALID_QTY"}` |
| `PEN` 库存 | 10 | 20 |
| 订单数 | 1 | 0 |

## 证据

- [run-transcript.txt](../attachments/run-transcript.txt) 的 “Launch B” 一节；逐条断言见 [launch-b-results.json](../attachments/launch-b-results.json)
- 下单前的存储回读：[launch-b-store-before-cleanup.json](../attachments/launch-b-store-before-cleanup.json)
- 服务日志：[launch-b/app.log](../launch-b/app.log)，`POST /orders -> 400`

## 原因（已知）

`examples/demo-app/app.py:53` 的上界判断写成 `qty >= MAX_QTY`，把 10 排除在外；R4 要求包含 10。

## 修复约束与关闭条件

- 只改上界比较，`MAX_QTY = 10` 不变；11 仍须被拒（SC-02.1.B1）。
- 修复载入后重跑启动 B 的 SC-01.B2 和启动 A 的 SC-02.1 组，全部 `passed` 才能关闭。
