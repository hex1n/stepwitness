# 示例：拿 StepWitness 验一个小服务

这里是 StepWitness 自己的试用记录：给一个极小的订单服务严格按 verify 技能的 harness → plan → run 三个模式走一遍，把产出原样留作基准，并记下规则在实际执行中暴露的问题。

| 路径 | 内容 |
|---|---|
| [demo-app/app.py](demo-app/app.py) | 被测服务：Python 标准库写的 HTTP 下单服务，数据存在启动时指定的目录 |
| [demo-app/REQUIREMENTS.md](demo-app/REQUIREMENTS.md) | 需求 r1（R1–R7），计划和报告的预期依据 |
| [baseline/](baseline/) | 一次完整运行的产出，目录结构和 `.stepwitness/` 一致 |
| [rule-findings.md](rule-findings.md) | 试用中发现的规则问题和建议改法 |

## 刻意埋的两个缺陷

服务里故意留了两处与需求不符的地方，用来检验计划能不能找出来。两处都被找到了：

1. 数量上界判断写成 `qty >= 10`，买 10 件被拒（违反 R4）。由边界变体 SC-01.B2 发现，记为 [ISS-01](baseline/runs/orders/20261129-1315/issues/ISS-01-qty-10-rejected.md)。
2. 先扣库存再校验优惠券，券无效时订单被拒、库存却已减少（违反 R7）。响应完全正确，靠被拒前后各读一次库存才发现，记为 [ISS-02](baseline/runs/orders/20261129-1315/issues/ISS-02-invalid-coupon-consumes-stock.md)。

缺陷不修：基准要保持“2 个失败”，CI 正是靠这一点确认用例还能抓到它们。

## 基准里有什么

- **harness**：[HARNESS.md](baseline/harness/HARNESS.md)（目标表和 Launch、Doctor、Drive、Evidence、Cleanup 五节），[features/orders.md](baseline/harness/features/orders.md)，以及它调用的 `launch.sh`、`demo.py`、`cleanup.sh`。证明运行在 [runs/orders/20261129-1307-harness-proof/](baseline/runs/orders/20261129-1307-harness-proof/proof.txt)。
- **计划**：[20261129-orders-e2e-test-plan.md](baseline/plans/orders/20261129-orders-e2e-test-plan.md)，`execution-anchors/v1`，22 个场景和变体 ID。
- **可复跑用例**：[check_orders.py](baseline/scenarios/orders/check_orders.py) 和样本 `sample-seed.json`。
- **运行报告**：[20261129-orders-e2e-test-report.md](baseline/runs/orders/20261129-1315/20261129-orders-e2e-test-report.md)，16 `passed`、2 `failed`、4 `blocked`（需求未定，挂起未触发），附原始输出、清理前的存储快照和两份缺陷记录。

### 计划的独立检查记录

PLAN.md 要求交付前由新上下文的检查者挑错，但检查记录只进回复、不进计划，这里补上（另见 [rule-findings.md](rule-findings.md) 的 P1）：检查者是不带规划上下文的子代理，共三轮。第一轮发现 12 处，第二轮确认修复并新发现 4 处，第三轮确认全部修复。典型问题：变体沿用了主路径“库存 20、无订单”的字面前提，但在同一次启动里排在后面执行；一个变体同时触发两条拒绝规则，而需求没有规定优先级；关于浮点舍入可区分的缺口说法不成立。

## 复跑

基准里的命令按工作区写成 `.stepwitness/...`。直接从基准跑，把前缀换成 `examples/baseline/`：

```bash
eval "$(bash examples/baseline/harness/launch.sh /tmp/demo-run)"   # 设置 BASE DATA PID LOG
python3 examples/baseline/scenarios/orders/check_orders.py --base $BASE --data-dir $DATA
bash examples/baseline/harness/cleanup.sh $PID $DATA
```

`--ids SC-01.B2` 要在另一次全新启动上跑（启动 A 结束时库存不够 10 件）。

CI 的 [check_example.py](../ci/check_example.py) 做同样的事：核对基准结构，用基准自己的 harness 启动服务、跑用例，再要求每个 ID 的结果与报告标题里记录的状态一致。报告是唯一的预期来源，没有另外的预期文件。

## 这份基准为什么进了 Git

StepWitness 的产出本应留在本机、不进项目 Git。这里是用户明确要求把一次试用的产出拷出来作为仓库基准，`.stepwitness/` 本身仍然不被跟踪。
