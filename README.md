# StepWitness · 端到端业务验证

在运行中的系统上规划、执行和续跑端到端业务验收。StepWitness 是独立的 Claude Code 和 Codex 插件。技能源码在 [skills/verify](plugins/stepwitness/skills/verify/SKILL.md)。

## 从本地仓库安装

在本仓库根目录运行相应命令。Claude Code 使用：

```sh
claude plugin marketplace add ./
claude plugin install stepwitness@stepwitness
```

Codex 使用：

```sh
codex plugin marketplace add ./
codex plugin add stepwitness@stepwitness
```

在要验收的业务仓中新开会话。Claude Code 使用 `/stepwitness:verify`，Codex 使用 `$stepwitness:verify`。两端使用相同的模式和参数。

| 模式 | 用途 |
| --- | --- |
| `plan <业务功能>` | 制定验收计划，标明预期和覆盖缺口。 |
| `run <功能、计划或报告>` | 执行场景，或从历史报告继续验证；留下结果和证据。 |
| `harness <项目或目标>` | 梳理项目的启动、操作和取证方法，并实跑验证。 |

在 Codex 中输入 `$stepwitness:verify run <报告路径>` 可以续跑验收。项目配方放在 `docs/verify/`，执行记录按功能写入 `.scratch/<feature>/e2e/`。

用户指定功能时，StepWitness 从该功能的实际用户入口开始。委托 StepWitness 自选时，它从当前项目的用户流程中选择，并说明依据。有前端时从页面操作，按业务约定检查可见结果及必要的持久化结果。明确要求只验 HTTP/RPC 时直接调用接口。本地只有后端时，报告会说明本地验证到了哪一步，列出待验的页面步骤。

入口、预期、样本和观察方法明确的小任务可以在当前会话直接运行，留下短报告和复跑命令。整模块回归、覆盖审计或跨人交接使用正式计划。已有场景可以共用一个按 ID 调用的脚本。

明确要求“快速回归这次改动”时，StepWitness 在指定范围内验证主线，并选择最可能受本次变更影响的一条边界，说明哪些相关场景尚未执行。单个指定接口仍按原要求验证。

项目特有的业务流程、接口标识和预期结果应写在该项目的验收计划、验证配方或报告中。

本项目从 Organon 0.7.44（提交 `ee8cb6ffc016b067d201dfa53137ac093c91c976`）的 `organon:peira` 技能抽取。独立插件使用 `stepwitness:verify`。
