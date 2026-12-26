# StepWitness · 端到端业务验收

在业务主仓打开会话，Codex 使用 `$stepwitness:verify`，Claude Code 使用 `/stepwitness:verify`。
给出需求编号或文档、目标环境和要验证的业务结果。需要限制范围时，直接说明入口、角色或允许的操作。

## 从一句话开始

| 目标 | 示例 |
| --- | --- |
| 只出计划 | 按需求 R42 设计退款验收场景，列出前置条件、角色和预期，先不执行。 |
| 网页 | 在测试环境只测退款页面。填写申请后取消，确认列表没有新增记录。 |
| 服务端 | 在本地启动订单服务，只测退款接口。重复提交同一申请，核对只产生一笔退款。 |
| 前后端联合 | 在测试环境验收 R42。买家从页面申请，审核员批准，再核对同一订单的退款状态和余额。保存场景供复跑。 |
| 跨项目回归 | 订单服务改了退款状态。回归受影响的买家端和审核端需求，列出未验证的分支。 |

网页操作优先用可用的 Playwright。联合验收会沿用实际业务编号，关联页面操作、服务响应与最终状态。
多角色测试需要获准的登录入口和匹配的数据。提供入口或角色别名即可，勿粘贴凭证。
每次执行遵守当前全局和项目权限。共享写入、清理和其他影响按实际范围确认，历史授权不自动沿用。

## 新会话复跑

在同一主仓新开会话，无需指定资产目录。

- **复跑上次的需求** 按当前需求完整验收，即使上次只补测了一部分。
- **只重复上次那次执行** 沿用那一次的范围和预期，也可以指定运行 ID。
- **只复测 R42 上次完整验收中失败和阻塞的分支** 会重查缺失条件，按需重做前置步骤。
- **继续上次中断的测试** 先核实未确认的操作和遗留影响，再决定从哪里恢复。

查看通过、失败、阻塞、证据不足和未执行的数量时，分别核对需求规则、场景和分支。
报告还会说明已验证的业务链路、清理结果和遗留影响。复跑使用本轮实际证据。

## 资产与升级

默认在主仓的 `.stepwitness/` 下保存工作区，例如 `.stepwitness/main/`。
`projects/`、`requirements/`、`scenarios/` 和 `shared/` 保存跨项目关系、需求、场景和可复用操作，
`runs/` 分次保存计划、结果和脱敏证据。该目录默认由 Git 忽略，清理忽略文件前请备份。
换机器或换检出目录时，需要能访问原资产或团队共享目录。可通过 `STEPWITNESS_ASSETS` 指定工作区的父目录。

新版沿用 `verify` 名称和 `.stepwitness/` 目录。首次使用按当前需求建立工作区，已有历史文件原样保留。
0.17 的专用浏览器拦截、写入脚本、`results` 命令和报告封存流程已退出。历史报告和其他工具的记录不会自动导入。
依赖旧脚本的项目应先核对调用方式、写入约束和未清理操作。

## 用户级安装

在同一台机器上，每个宿主只需为当前用户安装一次。以下命令可在任意目录执行。

**Claude Code**

```sh
claude plugin marketplace add https://github.com/hex1n/stepwitness.git --scope user
claude plugin install stepwitness@stepwitness --scope user
```

**Codex**

```sh
codex plugin marketplace add https://github.com/hex1n/stepwitness.git --ref main
codex plugin add stepwitness@stepwitness
```

如果已在本机检出 StepWitness，也可以在 `marketplace add` 中使用它的绝对路径，或在 StepWitness 仓库根目录使用 `./`。用本地路径时省略 `--ref main`，安装作用域相同。

## 维护

[技能入口](plugins/stepwitness/skills/verify/SKILL.md) 按任务选择相关说明。
在仓库根目录运行 `bash ci/run-all.sh` 检查清单、文档和资产脚本。测试使用 Node.js 22、Python 3 和 Git。
