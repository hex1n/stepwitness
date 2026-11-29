# 验证 harness：示例订单服务

被测系统是 `examples/demo-app/app.py`，一个只用 Python 标准库的 HTTP 订单服务，业务规则以 `examples/demo-app/REQUIREMENTS.md`（r1）为准。本文件里的脚本都在 `.stepwitness/harness/` 下，路径相对仓库根目录。

## 目标

| 目标 | 入口地址 | 认证 | 身份与租户 | 与生产一致的部分 | 替换或缺失 | 运行触及但不归本次所有的东西 | 成本 |
|---|---|---|---|---|---|---|---|
| local-process | `http://127.0.0.1:<port>`，端口由 `launch.sh` 选空闲端口 | 无 | 无身份、无租户 | 整个应用进程，含真实的文件存储 | 无替身。没有生产部署，所以“生产”即本应用本身 | 无：数据目录由 `launch.sh` 新建，归本次运行 | 启动到就绪 0.26 s；每个场景约 0.13 s（verified 2026-11-29，[证明记录](../runs/orders/20261129-1307-harness-proof/proof.txt)） |

项目自身没有测试套件，也没有共享部署环境（derived from source：仓库里只有 `examples/demo-app/app.py` 一个入口）。可以并行起多份实例，每份用自己的端口和数据目录（derived from source：`app.py` 的 `--port`、`--data-dir` 参数）。

## Launch

- `.stepwitness/harness/launch.sh <run-dir> [port]`：新建空数据目录，后台启动服务，跟踪 `<run-dir>/app.log`，等到日志出现 `demo-app listening on` 且 `GET /health` 返回 200 才算就绪，5 秒内未就绪或进程退出即报失败并打印日志。成功时输出一行 `BASE=… DATA=… PID=… LOG=…`。verified 2026-11-29，[证明记录](../runs/orders/20261129-1307-harness-proof/proof.txt)。
- 依赖：无外部依赖，存储是数据目录下的 `store.json`，归本次运行所有（derived from source：`app.py` 的 `Store`）。
- 空数据启动即种子数据：`PEN` 单价 1.99、库存 20；`BOOK` 单价 12.50、库存 3。verified 2026-11-29（`PEN` 库存 20 见[证明记录](../runs/orders/20261129-1307-harness-proof/proof.txt)）；`BOOK` 的数值 derived from source（`app.py` 的 `SEED`）。
- 多个场景共用一次启动，每个场景用自己的商品或先读库存再断言差值。

## Doctor

- `curl -fsS $BASE/health` → `{"status": "ok", "data": "<数据目录>/store.json"}`，确认连到的是本次启动的数据目录。verified 2026-11-29，[证明记录](../runs/orders/20261129-1307-harness-proof/proof.txt)。
- 构建输入与加载代码的对应：服务直接运行工作区里的 `examples/demo-app/app.py`，没有构建步骤；记录 `git rev-parse HEAD` 和 `git status --short examples/demo-app`，未提交的改动以工作区文件为准。verified 2026-11-29，[证明记录](../runs/orders/20261129-1307-harness-proof/proof.txt)。

## Drive

- HTTP：`python3 .stepwitness/harness/demo.py drive --base $BASE <METHOD> <path> [json-body]` → 一行 `{"status": <code>, "body": <json>}`。作为库：`from demo import drive; drive(base, method, path, body)` 返回 `(status, body)`。verified 2026-11-29（`POST /orders`、`GET /orders/{id}`），[证明记录](../runs/orders/20261129-1307-harness-proof/proof.txt)。
- 接口（derived from source：`app.py` 的 `do_GET`、`do_POST`）：`POST /orders` `{"sku","qty","coupon"?}`；`GET /orders/{id}`；`GET /stock/{sku}`；`GET /health`。`GET /stock/{sku}` 本次未调用。

## Evidence

- 已提交状态直接读存储文件，不经过被测 API：`python3 .stepwitness/harness/demo.py state --data-dir $DATA stock <SKU>`、`… order <id>`、`… orders`。作为库：`state(data_dir, query, arg)`。verified 2026-11-29（`stock`、`order`），[证明记录](../runs/orders/20261129-1307-harness-proof/proof.txt)。
- 响应：`drive` 的输出原样保留。
- 日志：`<run-dir>/app.log`，每个请求一行 `<METHOD> <path> -> <status>`。verified 2026-11-29，[证明记录](../runs/orders/20261129-1307-harness-proof/proof.txt)。
- 证据写进本次运行目录 `.stepwitness/runs/{feature}/{stamp}/`，不写进仓库。

## Cleanup

- `.stepwitness/harness/cleanup.sh <PID> <DATA>`：停止该进程，只删除 `launch.sh` 建的数据目录（路径必须形如 `$TMPDIR/stepwitness-demo-data.*`，拒绝符号链接），再确认进程已退出、目录已不存在。运行目录里的日志和证据保留。verified 2026-11-29，[证明记录](../runs/orders/20261129-1307-harness-proof/proof.txt)。

## 何时重新运行 harness 模式

接口路由、启动参数、存储方式或种子数据变了，或者出现新的部署目标时。
