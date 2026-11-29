# orders 端到端验收计划

## 概览

- **Execution handoff**: execution-anchors/v1
- **执行者**：调用订单接口的 API 客户端。服务没有前端页面，`POST /orders` 就是用户入口（来源：`examples/demo-app/app.py` 只有 HTTP 处理器）。
- **业务结果**：下单成功后生成订单、扣减库存、金额和订单号正确；被拒的下单不改任何商品库存、不生成订单。
- **测试边界**：E2E，经真实 HTTP 入口打到运行中的进程，状态从存储文件独立回读。不含并发下单、`GET /stock`。
- **预期依据（authority）**：`examples/demo-app/REQUIREMENTS.md` 修订 r1，规则 R1–R7 及种子数据、订单号段落。
- **实现证据**：`examples/demo-app/app.py`（源码修订：工作区，基于提交 a214327）。只说明机制，不定义正确性。
- **入口、认证、身份**：见 harness `.stepwitness/harness/HARNESS.md` 的 local-process 目标（无认证）。本计划不覆盖 harness 的机制。

## 场景树

Fixture **F1**：harness Launch（`launch.sh`）新建空数据目录启动一次，种子 `PEN` 1.99 × 20、`BOOK` 12.50 × 3。同一次启动内的场景按“执行顺序”串行。

以下字段写在根上，所有场景继承：

- **State Footprint**: 读写 F1 数据目录下的 `store.json`（来源：本次 `launch.sh` 新建，归本次运行所有），生命周期 `delete`，由 harness Cleanup 删除。无外部副作用。
- **Capabilities**: harness Launch（建 F1，SC-01.B2 需要第二次全新启动）；入口 `POST /orders`、`GET /orders/{id}`；harness Evidence 的存储回读 `state stock|order|orders`；harness Cleanup。
- **Oracle / Expected Authority**: `specified`，`examples/demo-app/REQUIREMENTS.md` r1；金额按 R2 独立计算（单价 × 数量 ×（1 − 折扣），四舍五入到分，half up），单价取自需求里的种子数据。个别字段标 `derived` 的在该场景写明。
- **Implementation Evidence**: `examples/demo-app/app.py:47`（`place_order`），`:87`（`do_GET`），存储结构见 `Store`。

命名路由 **R-rej(body)**，供被拒场景引用：

1. 读 `state stock PEN`、`state stock BOOK` 得 `p0`、`b0`，读 `state orders` 得订单数 `n0`。
2. `POST /orders`，请求体为 `body`。
3. 读 `state stock PEN`、`state stock BOOK`、`state orders`。

### SC-01 下单成功：生成订单并扣减库存（Primary Happy Path）

- **Preconditions**: F1；`PEN` 当前库存 ≥ 本场景的 `qty`。
- **Actions**:
  1. 读 `state stock PEN` 得 `s0`，读 `state orders` 得订单数 `n0`。
  2. `POST /orders` `{"sku":"PEN","qty":2}`。
  3. 用响应里的 `id` 读 `state order <id>` 和 `GET /orders/<id>`，再读 `state stock PEN`、`state orders`。
- **Observes**: 第 3 步的存储回读即完成判据；同步接口，business threshold: none specified。
- **Expected Results**: 响应 `201`，body 的 `sku` = `PEN`、`qty` = 2、`total` = `"3.98"`（1.99 × 2）；`id` = `ORD-` 加 4 位的 `n0` + 1（需求“订单号段落”：按数据目录递增，被拒的下单不占号）；`coupon` = null（`derived`：R1 列出该字段，未带券时的取值需求未写，取 null）；201 body、存储里的订单、`GET /orders/<id>` 的 body 三者逐字段相等；库存 = `s0` − 2；订单数 = `n0` + 1（R1、R2、R3）。

| Variant | Changed condition | Expected Results |
|---|---|---|
| SC-01.B1 | 第 2 步改为 `{"sku":"PEN","qty":3,"coupon":"SAVE10"}` | `201`，`total` = `"5.37"`（5.97 × 0.9 = 5.373），`coupon` = `SAVE10`，`id` = `n0` + 1 号；三处逐字段相等；库存 = `s0` − 3；订单数 = `n0` + 1 |
| SC-01.B2 | 第 2 步改为 `{"sku":"PEN","qty":10}`（上界）；在第二次全新 F1 上执行 | `201`，`total` = `"19.90"`，`id` = `ORD-0001`；三处逐字段相等；库存 = 20 − 10 = 10；订单数 = 1（R4：10 合法） |
| SC-01.B3 | 第 2 步改为 `{"sku":"PEN","qty":1}`（下界） | `201`，`total` = `"1.99"`，`id` = `n0` + 1 号；三处逐字段相等；库存 = `s0` − 1；订单数 = `n0` + 1 |
| SC-01.B4 | 第 2 步改为 `{"sku":"PEN","qty":5,"coupon":"SAVE10"}`（恰好落在半分上） | `201`，`total` = `"8.96"`（9.95 × 0.9 = 8.955，half up），`id` = `n0` + 1 号；三处逐字段相等；库存 = `s0` − 5；订单数 = `n0` + 1 |

### SC-02 被拒的下单不改库存、不生成订单

- **Observes**: R-rej 第 2 步的响应和第 3 步的回读；business threshold: none specified。

#### SC-02.1 数量为 0

- **Preconditions**: F1；`PEN` 当前库存 ≥ 11，使各数量变体只触发 R4、不同时触发 R5。
- **Actions**: R-rej(`{"sku":"PEN","qty":0}`)
- **Expected Results**: `400` `{"error":"INVALID_QTY"}`；`PEN` = `p0`、`BOOK` = `b0`；订单数 = `n0`（R4、R7）。

| Variant | Changed condition | Expected Results |
|---|---|---|
| SC-02.1.B1 | 第 2 步请求体改为 `{"sku":"PEN","qty":11}` | `400` `{"error":"INVALID_QTY"}`；两种商品库存不变；订单数 = `n0` |
| SC-02.1.B2 | 第 2 步请求体改为 `{"sku":"PEN","qty":"2"}` | 同上（R4：须为整数） |
| SC-02.1.B3 | 第 2 步请求体改为 `{"sku":"PEN","qty":2.5}` | 同上 |
| SC-02.1.B4 | 第 2 步请求体改为 `{"sku":"PEN"}`（缺 `qty`） | 同上 |
| SC-02.1.B5 | 第 2 步请求体改为 `{"sku":"PEN","qty":-1}` | 同上 |
| SC-02.1.B6 | 第 2 步请求体改为 `{"sku":"PEN","qty":true}` | 同上 |

##### SC-02.1.D1 数量为 `2.0` `NEEDS-DECISION`

- **Actions**: R-rej(`{"sku":"PEN","qty":2.0}`)
- **Expected Results**: R4 的“整数”是否包括 JSON 里写成 `2.0` 的值，需求未定。实现拒绝（`app.py:53` 要求 Python `int`）。待需求方定；执行时挂起。

#### SC-02.2 数量超过库存

- **Preconditions**: F1；`BOOK` 库存为种子值 3。
- **Actions**: R-rej(`{"sku":"BOOK","qty":4}`)
- **Expected Results**: `409` `{"error":"OUT_OF_STOCK","available":3}`；两种商品库存不变；订单数 = `n0`（R5、R7）。

#### SC-02.3 未知优惠券

- **Preconditions**: F1；`PEN` 当前库存 ≥ 2。
- **Actions**: R-rej(`{"sku":"PEN","qty":2,"coupon":"BOGUS"}`)
- **Expected Results**: `400` `{"error":"INVALID_COUPON"}`；两种商品库存不变；订单数 = `n0`（R6、R7）。

#### SC-02.4 未知商品

- **Preconditions**: F1。
- **Actions**: R-rej(`{"sku":"NOPE","qty":1}`)
- **Oracle / Expected Authority**: 状态不变为 `specified`（R7）；“响应为 4xx”为 `derived`：R4–R6 的拒绝都以 4xx 报告，未知商品同属被拒的下单。
- **Expected Results**: 响应为 4xx；两种商品库存不变；订单数 = `n0`。具体状态码和错误体见 SC-02.4.D。

##### SC-02.4.D 未知商品的响应码和错误体 `NEEDS-DECISION`

- **Actions**: R-rej(`{"sku":"NOPE","qty":1}`)
- **Observes**: 第 2 步响应的状态码和 body。
- **Expected Results**: R7 只规定未知商品不改状态，没规定响应。实现返回 `404` `{"error":"UNKNOWN_SKU"}`（`app.py:51-52`），与实现一致不等于正确。待需求方定；执行时挂起。

### SC-03 连续下单把库存用完

- **Preconditions**: F1；`BOOK` 库存为种子值 3。
- **Actions**:
  1. 读 `state stock BOOK` 得 `b0`、`state stock PEN` 得 `p0`，读 `state orders` 得 `n0`。
  2. `POST /orders` `{"sku":"BOOK","qty":3}`。
  3. `POST /orders` `{"sku":"BOOK","qty":1}`。
  4. 读 `state stock BOOK`、`state stock PEN`、`state orders`，用第 2 步的 `id` 读 `state order <id>` 和 `GET /orders/<id>`。
- **Observes**: 第 4 步回读；business threshold: none specified。
- **Expected Results**: 第 2 步 `201`，`total` = `"37.50"`，`id` = `n0` + 1 号，201 body、存储订单、`GET /orders/<id>` 三者逐字段相等；第 3 步 `409` `{"error":"OUT_OF_STOCK","available":0}`；最终 `BOOK` 库存 = 0，`PEN` = `p0`，订单数 = `n0` + 1（R1–R3、R5、R7）。

### SC-04 多条拒绝规则同时满足

需求没规定错误优先级。每个子场景执行并判状态不变（R7）和“响应为 4xx”，具体报哪个错放在 `.D` 子场景挂起。

- **Observes**: R-rej 第 2 步的响应和第 3 步的回读；business threshold: none specified。
- **Oracle / Expected Authority**: 状态不变为 `specified`（R7）；“响应为 4xx”为 `derived`，理由同 SC-02.4。

#### SC-04.1 数量非法且超库存

- **Preconditions**: F1；`BOOK` 库存为种子值 3。
- **Actions**: R-rej(`{"sku":"BOOK","qty":11}`)
- **Expected Results**: 响应为 4xx；两种商品库存不变；订单数 = `n0`（R7）。

##### SC-04.1.D 该报 `INVALID_QTY` 还是 `OUT_OF_STOCK` `NEEDS-DECISION`

- **Actions**: R-rej(`{"sku":"BOOK","qty":11}`)
- **Observes**: 第 2 步响应的错误码。
- **Expected Results**: 待定。实现先查数量（`app.py:53`）。执行时挂起。

#### SC-04.2 超库存且券无效

- **Preconditions**: F1；`BOOK` 库存为种子值 3。
- **Actions**: R-rej(`{"sku":"BOOK","qty":4,"coupon":"BOGUS"}`)
- **Expected Results**: 响应为 4xx；两种商品库存不变；订单数 = `n0`（R7）。

##### SC-04.2.D 该报 `OUT_OF_STOCK` 还是 `INVALID_COUPON` `NEEDS-DECISION`

- **Actions**: R-rej(`{"sku":"BOOK","qty":4,"coupon":"BOGUS"}`)
- **Observes**: 第 2 步响应的错误码。
- **Expected Results**: 待定。实现先查库存（`app.py:55`）。执行时挂起。

## 执行顺序

**启动 A**（一次全新 F1），串行：

SC-01 → SC-02.1 → SC-02.1.B1 → SC-02.1.B2 → SC-02.1.B3 → SC-02.1.B4 → SC-02.1.B5 → SC-02.1.B6 → SC-02.2 → SC-04.1 → SC-04.2 → SC-02.4 → SC-03 → SC-02.3 → SC-01.B1 → SC-01.B3 → SC-01.B4

挂起不执行：SC-02.1.D1、SC-02.4.D、SC-04.1.D、SC-04.2.D。

**启动 B**（第二次全新 F1）：SC-01.B2。

- `PEN`：SC-01 后 18，满足 SC-02.1 组“≥ 11”和 SC-02.3“≥ 2”；被拒场景不改库存；SC-01.B1、B3、B4 依次需要 3、1、5，执行后为 9。SC-02.3 放在它们之前，后面的成功下单能发现被拒请求占用订单号。
- `BOOK`：SC-02.2、SC-04.1、SC-04.2 都要求 3，必须在 SC-03 之前；SC-03 后为 0。
- SC-01.B2 要 10 件，启动 A 末尾只剩 9（或更少），所以单独一次启动。

## 覆盖与缺口

**输入空间**（Base-Choice，基准元组：`PEN`、`qty` 2、无券、库存充足）：

| 特征 | 分块 | 覆盖 |
|---|---|---|
| qty 合法 | 1（下界）/ 2–9（内部）/ 10（上界） | SC-01.B3 / SC-01 / SC-01.B2 |
| qty 非法 | 0、11、负数、字符串、小数、布尔、缺失 | SC-02.1、.B1、.B5、.B2、.B3、.B6、.B4 |
| qty 待定 | `2.0` | SC-02.1.D1（`NEEDS-DECISION`） |
| coupon | 无 / `SAVE10` / 未知 | SC-01 / SC-01.B1、B4 / SC-02.3 |
| 库存关系 | 足够 / 超出 / 用完后再下 | SC-01 / SC-02.2 / SC-03 |
| sku | 已知 / 未知 | SC-01 / SC-02.4 |

**决策逻辑**：R4、R5、R6、R7 各条规则各有场景；规则同时满足时的状态不变由 SC-04.1、SC-04.2 覆盖，错误优先级挂在 `.D`（`NEEDS-DECISION`）。

**订单号**：每个成功场景断言 `id` = `n0` + 1 号，被拒场景在中间穿插，可发现被拒请求占号。

**缺口**：

- 舍入只能部分区分。种子数据下唯一落在半分上的金额是 SC-01.B4 的 8.955，它只能区分 half up 与截断 / half down；half up 与 half even、`Decimal` 与二进制浮点在这个值上结果都是 8.96。能区分的金额需要别的单价，服务没有建商品的入口。`BLOCKED`：缺能造任意单价商品的 fixture。
- 并发下单是否会超卖：需求没写，`OUT-OF-SCOPE`（本计划边界）。
- `GET /stock/{sku}`：不在需求里，`OUT-OF-SCOPE`。
- 下层测试：项目没有单元或集成测试，无可映射的下层断言。

## 首批执行

最高优先：SC-01（主路径）、SC-02.3（被拒但可能已改库存，风险最高）、SC-01.B2（上界）。三者都按“执行顺序”里的位置执行，不另排顺序；只跑首批时，按启动 A 的顺序跑 SC-01、SC-02.3，再在启动 B 跑 SC-01.B2。
