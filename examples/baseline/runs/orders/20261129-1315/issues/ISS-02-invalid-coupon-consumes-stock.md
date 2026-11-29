# ISS-02 无效优惠券被拒后库存仍被扣减

- **业务影响**：顾客输错券码时，订单被拒但库存照样减少，每次误输都让可售库存“蒸发”，直到人工修正。响应本身正确，顾客和前端看不出问题。
- **类别**：`product`
- **处置**：`OPEN`，负责人：未指派（修复需要产品代码的修改授权，本次运行不改代码）
- **来源运行**：[20261129-orders-e2e-test-report.md](../20261129-orders-e2e-test-report.md)，启动 A；源码为 HEAD `a214327` 加未提交的 `examples/demo-app/`，`app.py` sha256 `ed36562b23a7…`
- **受影响场景**：[SC-02.3](../20261129-orders-e2e-test-report.md#sc-023-failed)

## 复现

1. 全新数据目录启动：`.stepwitness/harness/launch.sh <run-dir>`，记下 `BASE`、`DATA`。
2. `python3 .stepwitness/scenarios/orders/check_orders.py --base $BASE --data-dir $DATA --ids SC-02.3`
   （单独跑时 `PEN` 起点是 20；本次运行在 SC-01 之后执行，起点是 18。）

## 预期与实际

| 项 | 预期（REQUIREMENTS.md r1：R6、R7） | 实际 |
|---|---|---|
| 响应 | `400` `{"error":"INVALID_COUPON"}` | 相同 |
| `PEN` 库存（前 → 后） | 18 → 18 | 18 → 16 |
| `BOOK` 库存 | 0 → 0 | 0 → 0 |
| 订单数 | 不变 | 不变 |

## 证据

- [run-transcript.txt](../attachments/run-transcript.txt) 的 “Launch A” 一节；逐条断言见 [launch-a-results.json](../attachments/launch-a-results.json) 中的 `SC-02.3`
- 清理前的存储：[launch-a-store-before-cleanup.json](../attachments/launch-a-store-before-cleanup.json)，`PEN` 最终 7 = 20 − 2（SC-01）− 2（本缺陷）− 3 − 1 − 5，五笔订单合计只扣 11 件
- 服务日志：[launch-a/app.log](../launch-a/app.log) 第 20 行 `POST /orders -> 400`

## 原因（已知）

`examples/demo-app/app.py:57-58` 先扣库存并写盘，`:60-62` 才校验优惠券；券无效时直接返回，没有回滚已写入的库存。

## 修复约束与关闭条件

- 全部校验（含优惠券）通过后才扣库存；不能靠事后补回，以免并发下出现中间态。
- 修复载入后重跑整个启动 A：SC-02.3 `passed`，且 SC-01.B1、B3、B4 的库存断言仍通过，才能关闭。
