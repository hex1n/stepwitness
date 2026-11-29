# StepWitness · 端到端业务验证

StepWitness 是 Claude Code 和 Codex 的端到端业务验收插件。交付前，你可以用它在本地或测试环境确认一项业务流程是否按预期运行。

涉及前端交互时，StepWitness 以实际用户的角色操作页面，检查用户最终看到的结果。纯后端流程或指定的 HTTP/RPC 接口，则通过服务入口执行，核对返回值和约定的业务状态。报告说明本次验到了哪一步，并留下证据，供后续回归或交接。

## 从一句验收请求开始

安装后，在业务仓库中新开会话。Claude Code 用 `/stepwitness:verify`，Codex 用 `$stepwitness:verify`，后面直接接平时会说的话。

| 你可以这样说 | StepWitness 怎么验 |
| --- | --- |
| 本地验一下这次改动 | 核对服务实际加载的代码是否包含当前改动。已有服务健康且版本匹配就复用。有可用的新产物就直接启动，确需编译时只构建目标及其所需依赖。随后通过真实入口验证业务结果。 |
| 去测试环境，从页面把这个流程走一遍 | 找到上游页面，用对应角色操作菜单、表单或按钮，检查用户最终看到的内容。按验收需要保留页面截图、操作轨迹，或捕获这次点击实际发出的请求。 |
| 只验这个 HTTP 或 RPC 接口 | 直接调用指定接口，按约定检查输入和返回值。涉及持久化就回读同一条记录，涉及异步处理就观察约定的最终状态。 |
| 快速回归这次改动 | 在指定范围内验证主流程，并根据变更选出最容易受影响的一处边界。报告说明选择依据和仍未执行的场景。 |

本地只有后端时，可以先验业务结果，把依赖页面的步骤留给后续验收。测试环境涉及业务写入时，需要用户明确授权。浏览器操作和取证使用当前环境可用的工具或项目已有的测试脚本。

## 验完能拿到什么

每次执行生成一份 Markdown 报告。开头说明哪些业务结果成立、哪里失败、哪些还缺证据。每个场景同时给出执行结果和预期来源（有文档、从代码推出、只是观察到的现状），没有需求文档照样执行，只是结论可信度低。每个结论都能追到运行环境和版本、实际入口、观察结果，以及复跑命令或操作步骤。

验业务规则或复现缺陷时，首次验收就通过可复跑的用例执行，优先调用项目已有的用例。新用例按功能保存在项目根目录的 `.stepwitness/scenarios/<feature>/`，下次新开会话先从这里找，换地址、换样本即可复跑。临时查当前数据，或你明确说“就这一次”“别留脚本”时，报告只需留下操作和观察结果。

有副作用的动作按一张分级表处理：安装、下载、访问你指定目标以外的环境、改已跟踪文件或提交代码都要你授权。项目的 AGENTS.md、CLAUDE.md 只能收紧这张表，内部构件坐标和公司数据不出本机。

StepWitness 新生成的文件都留在本机的 `.stepwitness/` 里，不进项目的 Git，适合公司项目：

| 目录 | 内容 | 寿命 |
| --- | --- | --- |
| `harness/` | 项目的启动、连接、操作和回读方法（`HARNESS.md`），以及各功能说明（`features/`） | 长期 |
| `scenarios/<feature>/` | 可复跑用例，目标和样本都是参数 | 长期 |
| `plans/<feature>/` | 验收计划 | 长期 |
| `runs/<feature>/<yyyymmdd-hhmm>/` | 每次运行的报告、日志和样本，时间取本机时间，报告开头记时区偏移 | 一次性，可随时删 |

长期产物只在本机，第一次生成时会问你要不要在项目外备份。目录自带只写 `*` 的 `.gitignore`；已提交的验证文档（如 `docs/verify/`）只读复用；报告写到别处同样不进 Git（[规则](plugins/stepwitness/skills/verify/SKILL.md#artifact-model)）。清理旧运行只删 `runs/` 里没被引用的（`runs/_harness/` 存环境证明）；`git clean -fdX` 会删掉整个 `.stepwitness/`。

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

## 需要指定工作方式时

普通请求会自动选择模式。需要单独出计划、从报告续跑或整理项目验证方法时，可以显式指定。

| 模式 | 适合什么时候用 |
| --- | --- |
| `plan <业务功能>` | 整个功能要回归或需要交接时，先列角色、场景、预期依据和覆盖缺口，交付验收计划。 |
| `run <功能、计划或报告>` | 小改动可以直接验。已有计划就执行选定场景，已有报告就结合之前的结果续跑。 |
| `harness <项目或目标>` | 第一次在项目里做验收，或启动方式变了。整理项目的启动、连接、操作和取证方法，并实际跑通。 |

例如，在 Codex 中输入 `$stepwitness:verify run <报告路径>` 即可续跑。完整规则见 [verify 技能说明](plugins/stepwitness/skills/verify/SKILL.md)。

StepWitness 源自 Organon 0.7.44（提交 `ee8cb6ffc016b067d201dfa53137ac093c91c976`）的 `organon:peira`，现以独立插件发布。
