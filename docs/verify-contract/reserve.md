> 历史资料，适用于 StepWitness 0.17 及之前的实现。当前用法见 仓库根目录的 `README.md`。

# 备用清单：现有条文里没有放进重建版的指令

用法：真实运行里漏了某条行为，就在「相关行为」一列查这条行为的编号，把对应单元的原句（审查前快照的文件与行号）连同理由加回，并在 `mapping.md` 记一笔「由某次运行换来」。

- 单元编号沿用五份审查清单：g1 用 `S#`（SKILL.md）、`I#`（INTERFACE.md）；其余用原文件行号，写作「文件 行号」，行号以审查前快照为准。
- 「原因」四类：**无证据**（没有找到评测、事故、实验或用户决定说明没有它会做错）；**模型会做**（审查清单判为接近默认行为，或在对照实验里没有这条的一方也做到了）；**工具强制**（脚本已经拦住或产出，条文只需一句）；**已合并**（意思并进了重建版的另一句，原句不再单独出现）。清单里判为「重复」「过时」「纯路由」的单元也列在最后，以便完整。
- 「相关行为」为空的，说明它不支撑行为清单里的任何一条；加回它需要先在清单里补一条行为。

## 一、最可能在真实运行里被证明需要的（优先加回候选）

原列的 R1（生产或受限环境，S34 前半）、R2（先留失败现场，RUN 167–169）、R3（间歇失败最多重试一次，RUN 179–180、REPORTING 80–82）已于 2026-12-09 按协调者指示「按风险保留」加回 SKILL.md（行为 33、34），从本清单移出。

| # | 单元 | 原句摘要 | 为什么可能需要 | 相关行为 |
|---|---|---|---|---|
| R4 | PAGE 100–102 | For asynchronously rendered fields, retry the live UI read and business comparison together until the expected record appears or the bound expires … | 页面脚本断言异步渲染字段时容易拿到旧值。来源是 0.5.x 的浏览器规则，没有找到对应评测。 | 18、11 |
| R5 | RUN 54–62 | For a planned page journey, check the actual entry … When several entries reach shared business logic, compare the prerequisites they enforce before that common path … Choose an oracle that proves the requested property. | 多入口共用后端逻辑时只比下游会漏掉前置校验差异；R3.4 曾要求把它给页面直跑读到。没有事故记录。 | 13、17 |

另有三条「证据里出现过、现有条文也没有」的缺口，没有写进重建版（不在 R 第四节允许的三条之内），列在这里供决定：

| # | 观察 | 证据 | 相关行为 |
|---|---|---|---|
| G1 | 新建与编辑共用一个操作名时，闸门的新建计数分不开，执行者只能拆场景。 | V3「暴露的问题」第 1 条 | 3、5 |
| G2 | 适配器把参照端成功响应里的字符串 `"0"` 当成错误，多出 5 条假错误响应；适配器的成败映射应先用一次已知成功校准。 | V4#2 | 9 |
| G3 | 空跑时被拦的请求，页面只显示通用网络错误；保存成功后的提示和跳转只能在写入运行里核对。 | V3「暴露的问题」第 2、5 条 | 8、11 |

## 二、SKILL.md（g1）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| S2、S3 | 两层各自的身份句 | 已合并（路由表情况格） | — |
| S5–S7 | 有页面先走页面层；页面层判什么、接口层判什么 | 已合并（路由表；「页面加后端」行） | 26 |
| S11 | State the mode and starting point. | 无证据 | — |
| S17、S18、S21–S23、S27 | 路由格里夹带的规则（四性质、授权请求、逐项对账、续跑保留编号等） | 已合并：按 R3.4 只留「什么情况、读哪些文件」；规则移到对应文件 | 2、26、29 |
| S21 中两项 | 「a reference comparison or whole-feature regression needing item-by-item coverage reconciliation」「dependent journeys needing planning」作为正式计划的触发 | 无证据：两项在试读 TC2、TF 里都判不清，真实运行没有用过；接口对照改为直接运行加清单计数 | 7、13、27 |
| S28 | Apply project rules and existing grants to the actions this scenario reaches. | 模型会做 | 2 |
| S29 | One action can cross several boundaries. | 无证据 | 2 |
| S33 | Install or download: reuse cached tools; fetch with a grant covering the dependency and source … | 无证据 | 32 |
| S35 | Start a service against owned local state; resolve uncertain destinations before startup … | 无证据 | 22、2 |
| S45 | The declared need sets each quantity, with no cap beyond it … | 已合并（Needed 一行） | 3 |
| S46 | The driver enforces what it can check mechanically: registered identifiers, protected objects, declared quantities. | 工具强制（页面驱动职责里写了闸门查什么）；对接口运行器不成立 | 3、5 |
| S47 | Unchanged observation by others rests on the plan's per-operation judgement, the independent check, and the report's list of actual effects. | 无证据 | 2 |
| S48 后半 | an operation still waiting for its answer is blocked | 已合并（「不依赖答复的工作照常做完」） | 2 |
| S54 | `cache/` (when needed) | 无证据 | — |
| S55 后半 | Keep unique evidence while a harness claim or open issue relies on it. | 无证据 | 30、25 |
| S60 | Earlier plans and reports under `.scratch/{feature}/e2e/` stay readable at their paths. | 过时 | 29 |
| S61 | When cleaning runs, preserve still-referenced evidence and reusable scenario inputs. | 无证据 | 12 |
| S62 | `git clean -fdX` or `-fdx` removes the whole ignored workspace; say so when asked how to clean. | 模型会做 | 31 |
| S64、S65 | 检查形式指向两层；第一次验证就用检查本身跑 | 已合并（PAGE「只为会重跑的写脚本」；SKILL 可复跑检查） | 11、12 |
| S69 | Keep run-specific observations with the report. | 模型会做 | 12 |
| S71 | A known defect fails its assertion while independent IDs still run. | 已合并（PAGE 第 8 节：其余失败是发现，脚本与预期不动） | 11 |
| S72 | For current-state lookups, manual-only steps, or an explicit one-time or no-script request, record the command or steps and observation. | 无证据（`X:20261129-default-replay` 的例外规则；行为 12 只要求留下的检查放对地方） | 12 |
| S73 | On shared targets, assertions about writes use only the run's identifiable records. | 已合并（四性质 Own、运行标记） | 3 |
| S74 | Declare capabilities such as restart on the target that owns them. | 无证据，意思不清 | — |
| S77 | Most runners skip dot directories (a bare `node --test` does), so rename only a check one would still collect. | 模型会做 | 12 |
| S79–S82 | 选流程从一个业务结果出发；先定角色、动作、预期与来源；已有脚本只算它跑到的步骤；用请求的环境，没指定就选最便宜的 | 无证据 | 7 |
| S85–S87 | 点名的计划或报告优先；否则取最新；续跑没点名时跨功能取最新、并列时问 | 无证据 | 29 |
| S91 后半 | An unavailable entry blocks its dependent claims. | 模型会做 | — |
| S98 | For each claim keep the entry and target/build evidence, reach evidence, expected and actual result, status and invocation | 已合并（DELIVER Verdicts、Run context） | 24 |
| S107 后半 | an older `implicit` no-error check also leaves business correctness unverified | 过时 | 23 |
| S108 | Where a dependency is a stand-in, scope the claim to the boundary actually reached. | 无证据（`X:20261130-invite-comparison` 里两组都自己写明了替身边界） | 23 |
| S111 后半 | Report that failure even when another assertion lacks a baseline, probe or grant; keep the gap visible. | 无证据 | 23 |
| S113 后半 | or the claim was narrowed to the part of an expectation the reachable evidence establishes, the rest kept as a gap | 无证据 | 23 |
| S122 | Use authorized fixtures. | 模型会做 | 15 |
| S83、S84、S90、S92、S93、S96、S97 | 指针与通用句 | 清单判删除或纯路由 | — |

## 三、INTERFACE.md（g1）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| I2、I3 | 有明确接口约定就走接口；点名的接口对照以接口为入口 | 已合并（路由表接口行） | 26 |
| I4 | Local services can verify backend outcomes. | 模型会做 | 22 |
| I5 | When asked to choose a workflow, select the operations one caller sends for one business outcome, in the order it sends them | 无证据 | 7 |
| I8 | Only a sequence of several operations that carry state is a scenario tree. | 已合并（PLAN.md「列表或场景树」） | 27 |
| I9 | Formal coverage applies when a reference comparison or whole-feature regression needs coverage reconciliation … | 无证据（见 S21） | 27 |

## 四、PAGE.md（g2）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| PAGE 3 | 页面层身份句 | 重复 | — |
| PAGE 6 | When asked to choose a workflow … trace the user's entry through the project harness, upstream clients, roles, menus and routes, including separate front ends | 模型会做：`X:20261129-upstream-round5` 八组（含没有这条的对照方法）都从后端找到了上游页面并走真实菜单 | 7、16 |
| PAGE 25–27 前半 | It guards against writing the wrong data, which the driver's gate already stops on own data … | 已合并（PLAN.md 开头的理由） | 26 |
| PAGE 47–50 中「the scope items the run reaches (the scenarios, when an operation coverage map exists)」 | 三份清单中的第三份 | 已合并（覆盖按走到的项对清单计） | 7 |
| PAGE 50 后半 | a project adapter adds only what the snapshot cannot give, such as which label belongs to which control | 无证据 | 7 |
| PAGE 89 前半 | Start at the actor's normal entry on the intended target. | 模型会做（`X:20261129-nav-drift-round6`：七方全部从实际菜单进入） | 16 |
| PAGE 89 后半 | Map requested actions and counted controls to outcomes or gaps. | 已合并（清单与覆盖） | 7 |
| PAGE 92 | Exercise the menu when entry or visibility matters. | 模型会做（同上） | 16 |
| PAGE 93–94 | Each run starts from whatever the shared target holds: select own data by marker, read the starting state, judge changes against it. | 无证据（V2 的执行者没有这句也查明了别人的数据） | 3 |
| PAGE 100–102 | 异步渲染字段一起重试 | 无证据（见 R4） | 18 |
| PAGE 105 | For targeted edits or filters, check a non-target too. | 已合并（SKILL 选中与未选中） | 15 |
| PAGE 123–125 | Keep action, outcome and relevant traffic together, attributed to the driver: a screenshot for a visual claim, a trace for a sequence. Without the required traffic, capture the action again or leave the route unverified. | 模型会做；后半已合并（抓包不全判未验证） | 17 |
| PAGE 129–130 | If the real control, role or front end is unavailable, record the missing step and finish the independently reachable checks within scope. | 模型会做 | 16 |
| PAGE 215 后半 | after navigation or a dialog change, locate controls afresh | 模型会做 | 11 |
| PAGE 217–218 | Composite controls such as date groups, paging and row selection go through the harness's component helpers | 无证据（D B25 的设计；J 对照组 2 个定位失败不足以说明这条能避免） | 11 |
| PAGE 199–202 的「a line each for run context, cost and data left」 | 页面自己的报告骨架 | 已合并（R3.8：骨架只在 DELIVER） | 24 |

## 五、AUTHORING.md（g2）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| AUTHORING 10 | Use the repository's language for prose | 无证据 | — |
| AUTHORING 17 | Apply the permission model to the actions the recipe will exercise. | 已合并（证明一节：共用环境写入按四性质） | 2 |
| AUTHORING 18 | Ask for an environment or identity fact when its absence prevents the requested proof. | 模型会做 | 30 |
| AUTHORING 33 | what evidence the surface yields | 已合并（Evidence 一节） | 30 |
| AUTHORING 35 | whether several instances can run side by side: ports, data directories, namespaces | 无证据 | 28 |
| AUTHORING 38–47 | 仓库自己编不过是产品缺陷、先问再修；编不过的配方不写；只有本环境跑不了是阻断、继续；替身与关掉的效果写进目标行 | 无证据（第一句已合并进 SKILL 授权：改产品代码要授权） | 32、30 |
| AUTHORING 63 | Plans cite these rows; a claim is checked on the cheapest target where everything deciding its outcome is real. | 无证据 | 22 |
| AUTHORING 64–67 | 用应用自身配置组装的目标服务所有模块；手工切片只服务它切出的改动 | 无证据 | 22 |
| AUTHORING 73–75 | What one run observed (process IDs, run directories, timestamps …) stays in that run's record | 无证据 | 30 |
| AUTHORING 86–87 | 本次运行用今天日期；沿用的条目保留原日期 | 无证据 | 30 |
| AUTHORING 91–94 | 从配置读出的要求与失败保持 derived，直到运行证明 | 无证据 | 30 |
| AUTHORING 98 部分 | Launch 行：Skip earlier entries and recoverable component errors；Name the parts loaded by a slice；Share one start across scenarios | 无证据 | 22 |
| AUTHORING 100 部分 | Drive 行：Doubles only where the target's row lists them | 无证据 | 30 |
| AUTHORING 107–121 | `features/`：`index.md`、每个功能的 Reach、Drive、End state、Gotchas；纠正过时路由；产品不符时保留批准的结果 | 无证据（没有运行读过 `features/`；试读 E 不需要它） | 30 |
| AUTHORING 123–132 | `scenarios/` 与 `features/` 的分工；检查调用 Drive 与 Evidence；harness 模式不写检查 | 已合并（SKILL 可复跑检查）；末句无证据 | 12 |
| AUTHORING 137 | For maintenance, exercise each requested feature with data that distinguishes its promised outcome. | 无证据 | 30 |
| AUTHORING 140 | When investigating delays, separate build, startup to readiness and business execution. | 无证据 | 22 |
| AUTHORING 145 前半 | Replay corrected instructions. | 模型会做 | 30 |
| AUTHORING 148–150 | 跑过的拒绝路径只证明那条路径；没驱动成的写出实际失败点 | 无证据 | 30 |
| AUTHORING 159–160 | Name the conditions that call for harness mode again | 无证据 | 30 |
| AUTHORING 166–171 | 扩展已有目标；共用服务只写连接方式；本地目标用项目配置、复用一次启动 | 无证据 | 30、22 |
| AUTHORING 138、141、174 | 重复的状态句 | 清单判删除或合并 | — |

## 六、PLAN.md（g3，行号为文件内行号）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| PLAN 3–8 | 产出可执行场景与可见缺口；分析规模随行为；用户语言；何时写计划 | 已合并（开头改写）；其余无证据 | 27 |
| PLAN 12–19 | 先定角色、入口、业务结果、边界与排除；区分预期来源与实现证据；页面范围与接口入口的指针 | 无证据 | 7、23 |
| PLAN 21–25 | 变更带来的派生后果（原行为产生的记录、日志、事件）在没有来源另说时仍以原行为为预期 | 无证据 | 13、23 |
| PLAN 25–29 | 当前代码与测试只说明可达与现状；没有来源时保留特征场景并标 `NEEDS-DECISION` | 已合并（「没有来源记待决定；与当前代码一致不算」） | 23 |
| PLAN 31–39 | 从合法入口追到完成；同一角色与兼容夹具；改动沿共享写者、读者、调用者、订阅者追；替代与异步路径；场景写明到达条件 | 无证据（到达条件已在 SKILL Reach） | 21 |
| PLAN 41–47 | 入口拒绝样本时保留拒绝用例、找合法替代入口、写明各路线覆盖什么 | 无证据 | 21 |
| PLAN 49–75 | §2 按最低能暴露故障的层分配、下层测试映射（输入划分、何时列模型已于 2026-12-22 加回 SCENARIOS.md，第七次修订） | 无证据（R3.15 只要求保留一两句判断准则；重建版不放） | 7 |
| PLAN 79–96 | 场景树：最短完整主路径、变体挂在分叉步、独立结果各自成路径、只有负面合同时的规范路径、分组节点与可执行场景 | 无证据（格式部分在 PLAN-FORMAT） | 27 |
| PLAN 98–104 | 同步查询以完整响应结束；只读足迹不加零写探针；写入与异步要约定的状态；拒绝承诺状态不变要观察 | 无证据（RUN §3 同义） | 20 |
| PLAN 106 | Read the formal plan format when writing the executable scenario tree. | 纯路由（路由表已写） | — |
| PLAN 115–119 | 来源放在它支持的事实旁；流程图与模型表；树或列表是唯一的场景清单；判定词、证据保留、报告版式属于执行阶段 | 无证据 | 27 |
| PLAN 130–140 | 沿每条完整路径与运行顺序走查；经完整适配与翻译路径推导入口可见值；三个「能否」问题 | 无证据（交给独立检查） | 27 |
| PLAN 150–157 | 对账实例化义务；第一个切片；保留剩余义务 | 无证据 | 7 |
| PLAN 159–162 | `OUT-OF-SCOPE`、`ASSUMED` 的用法 | 无证据 | — |
| PLAN 192–195 | §5 交接（只在 run 模式） | 已合并（PLAN.md「Hand off」） | 28 |

## 七、PLAN-FORMAT.md（g3）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| PLAN-FORMAT 56–57 | An older plan may use one fixed localized label per fact, and a merged label there supplies each fact it names. | 与解析器不符（K4）：改为「解析器只认英文，旧计划手工解析」 | 27 |
| PLAN-FORMAT 65–70 | 执行者是新上下文代理，从哪个字段取什么 | 已合并（开头一句理由） | 27 |
| PLAN-FORMAT 131–132 | 优先级、步骤编号、Requirements 链接是可选注记 | 已合并 | — |

## 八、COVERAGE.md（g3）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| COVERAGE 3–48 | 三种覆盖模型、影响链模板、默认准则、实例化与合并义务 | 2026-12-22 精简后加回 SCENARIOS.md（第七次修订） | 37 |
| COVERAGE 50–67 | 测试需求台账 | 过时（R3.15：用户要求追溯矩阵时才建） | — |
| COVERAGE 69–98 | 操作覆盖表的行格式、`Covers` 与 `plan-check coverage`、参照细节写在清单文件里 | 已合并（清单、测到 / 总数、计划不复述）；`plan-check coverage` 属工具说明 | 7 |

## 九、RUN.md（g4）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| RUN 3–5 | 本阶段结果；优先用项目驱动；产品修复要授权 | 重复（清单判删除） | — |
| RUN 10–13 | 先读上游计划与最新约束；兼容的运行器入口与计划不符时先记计划缺口 | 无证据 | 29 |
| RUN 17–27 | 计划里的快速回归选择；第一个切片只定顺序不定完成边界；下层映射不是额外场景；子集保留共享前置与安全闸门 | 无证据（快速回归已在 SKILL 选中与未选中一节） | 15 |
| RUN 29–32 | 选定前确认每个 ID 的 Capabilities；计划缺这一锚点时从前置、观察、足迹推 | 无证据（挂起规则已放） | 27 |
| RUN 38–40 | 证据只支持预期的一部分时收窄结论、其余记缺口 | 无证据 | 23 |
| RUN 42–48 | 开跑前定每个场景的起点、触发、完成谓词、预期与来源、读写资源；锚点字段对应关系；报告标出推导的执行细节 | 已合并（`plan-check resolve`）；其余无证据 | 27 |
| RUN 51–52 | Derive mechanics from available sources before asking for facts | 模型会做 | — |
| RUN 54–62 | 计划写的入口不等于真实路径；多入口比较汇合前的前置校验；调用映射未解出判未验证；判据要证明所求性质 | 无证据（见 R5） | 13、17 |
| RUN 69 | Unknown authority permits characterization, not a business-correctness pass. | 重复 | 23 |
| RUN 107–109 | 场景树继承的指针 | 纯路由 | — |
| RUN 113–122 | 用项目驱动；按生效配置确认目标；选决定性依赖为真的最便宜目标；受限环境要明确指示；记录入口与运行身份；指定版本要证明部署的就是它；替身影响判定；默认串行 | 无证据或重复 | 22、28 |
| RUN 132–133 | A component test proves its own scope. For service E2E, drive the assembled application. | 无证据 | 22 |
| RUN 137–143 | 判约定的最终结果；同步查询以完整响应为终点；写入在清理前读回已提交状态；异步看完成谓词；被拒且承诺状态不变要前后探针 | 无证据（读回已合并进 SKILL 写入一节与 INTERFACE） | 3、20 |
| RUN 144–145 | For absence claims, retain the probe, its reach and its result. | 已合并（PAGE「指定路径」：先证明抓得到这类请求） | 17 |
| RUN 146–148 | 高风险读在有数据的结果上跑；已确认只读的路径不加数据库探针 | 无证据 | 1、20 |
| RUN 152–159 | 每个场景保留触发与探针命令、原始输出与关联 ID、预期与实际与来源、到达证据 | 已合并（DELIVER Verdicts、运行目录） | 24 |
| RUN 161–165 | 可重启的自有目标上复跑命令代替原始输出；快照只给复跑重现不了的东西 | 无证据 | 24 |
| RUN 170–171 | 批量输出可共用；子进程退出码不证明每个场景（167–169 先留失败现场已加回） | 无证据 | 24 |
| RUN 173–175 | 基础场景与变体分别判；修订后用新值；参照对照按接口层 | 已合并（PLAN-FORMAT 变体 ID；预期修改规则；路由） | 27 |
| RUN 177–178 | 缺陷归类 `product`、`plan`、`environment`、`tooling`、`unknown`，原因写一次 | 已合并（PAGE 偏离点表的类别；DELIVER Findings） | 10 |
| RUN 181–182 | 有需要纠正的发现时建问题记录 | 已合并（DELIVER Issue records，待用户定） | 25 |
| RUN 186–193 | 完成的定义：每个选中 ID 有终态与证据或缺口；保留数据有生命周期；证据、源码身份、复跑说明一致；切片有缺口算部分结果 | 无证据 | 24 |

## 十、STATEFUL-EXECUTION.md（g4）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| STATEFUL 3–4 | 只用相关小节；每个事实记一次 | 已合并（DELIVER「每个事实写一次」） | 24 |
| STATEFUL 8–30 | 按生效目标确认触达的存储与队列；核对真正用到的表结构与工具版本；改环境后复查就绪；修可逆的本地环境问题并留命令；下载失败不算产品缺陷；用工具的只读描述接口；阻断落到具体原因；真实依赖不可达阻断依赖场景；故意断上游只用于有降级约定的场景；时间与随机数要控制或独立观察 | 无证据 | 22、2 |
| STATEFUL 34–35 | 四性质决定能不能做，本节管怎么做 | 已合并 | 2 |
| STATEFUL 37–40 | 夹具走正规业务入口或声明过的测试工具；复用的只读数据记来源、不虚构归属；直接改库只是测试环境钩子 | 无证据 | 3 |
| STATEFUL 42–43 | 写入数据记归属、标识、恢复前原状态、清理命令、保留范围、生命周期 | 已合并（运行标记、登记、账本、回读）；其余无证据 | 3 |
| STATEFUL 47–50 | 用户要求保留数据时重新考虑破坏性场景；注错与重放用专用夹具 | 无证据 | 3 |
| STATEFUL 52–54 | 已有的造数与清理命令可作复现手段 | 无证据 | 3 |
| STATEFUL 58–74 | 有序列表或依赖图；前置边有依据、产出值显式传递；并行要证明可变目标不相交；扰动类单独跑；等有上限的完成谓词；业务阈值与安全上限；跨存储一致性核对 | 无证据（并行预检已按 IMP F1 放进 PLAN） | 28 |
| STATEFUL 78–82 | 清理前把证据、标识、判定写进报告并核对；证据没留住时保留现场；不拿丢掉的证据换干净 | 无证据（「先留失败现场」部分已随 RUN 167–169 加回） | 3、34 |
| STATEFUL 85–86 | 文件系统清理防路径穿越与符号链接逃逸 | 无证据 | 3 |
| STATEFUL 88–90 | 清理的四种状态；先处理数据再删空的归属结构 | 无证据 | 3 |

## 十一、HANDOFF.md（g4）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| HANDOFF 8–9 | 父会话写简报、掌控、负责修复循环；代理执行与诊断 | 已合并（简报的范围一项） | 28 |
| HANDOFF 18–19 | 通过且未改的写场景不再跑（简报里重复） | 已合并（SKILL 写入一节） | 3 |
| HANDOFF 42–43 | Forward later user constraints and any interruption request to the agent as they arrive, and relay its permission requests and progress. | 无证据 | 28 |
| HANDOFF 59–60 | The parent need not reread the report to deliver it. | 无证据 | — |
| HANDOFF 64–68 | 修复循环：父会话掌握累计次数与停止条件；续跑简报写已用次数、剩余次数、预期的修复版本 | 无证据 | 29 |

## 十二、REPORTING.md（g5）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| REPORTING 5–6 | 语言顺序：用户要求 → 计划 → 上一份报告 → 用户提示 | 已合并（用户的语言）；其余无证据 | — |
| REPORTING 7–9 | 委派消息的语言不改变读者；只有标识符等保持原拼写 | 无证据；重复 | — |
| REPORTING 11 | Give each selected scenario or variant ID one heading carrying its ID and status. | 无证据（3/4 份报告用了一行一个操作，与一页要求一致） | 24 |
| REPORTING 12–13 | Keep the business conclusion and full evidence in this Markdown, without a second data model. | 无证据 | 24 |
| REPORTING 21–24 | 开头不懂断言词也能读懂；用判定模型说明一致意味着什么；同来源同边界的用例合组；点名结论跨过的替身 | 无证据或模型会做 | 23、24 |
| REPORTING 25–26 | When later evidence reveals a defect, lead with it while preserving the earlier check results | 无证据 | 24 |
| REPORTING 35 | Scope that conclusion to the selection. | 已合并（没测到的范围） | 24 |
| REPORTING 61–68 | 工作区内用链接、外部写路径与哈希；判定行不需跨文件拼；来源与部署事实只放一处；下游消费者要求的格式 | 无证据（哈希已在运行上下文） | 24 |
| REPORTING 70–72 | Before delivery, recheck hashes of upstream artifacts used. | 无证据 | 24 |
| REPORTING 76–84 | 全部从保留的检查复跑且通过时报告很短；同一目标上的一次通过不关闭间歇失败 | 无证据（后半「一次通过不关闭间歇失败」已随 RUN 179–180 加回） | 12、34 |
| REPORTING 96–103 | `attachments/`、`plan-snapshot.md`、机器可读结果只为有名的消费者 | 无证据 | 24 |
| REPORTING 105–107 | 复跑说明是项目命令或记录的适配序列，逐步重放 | 无证据 | 12 |
| REPORTING 111–121 | 交付前选择与结果双向核对；标出只在计划里的引用；保留失败与阻断；问题文件核对；清理声明要有回执；单独读开头 | 无证据（4 份报告看不出做过；L:g5 第八节） | 24、25 |
| REPORTING 表「Business results」 | One row per business step: the step, the request it sent, the result. | 已合并进 Verdicts（L:g5 第八节判断 1：最长的单项） | 24 |

## 十三、CONTINUE.md（g5）

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| CONTINUE 20–21 | Expand to the entire plan only when impact or the user requires it. | 模型会做 | 29 |
| CONTINUE 23–25 | 只重推被改动作废的执行细节；从没执行过的依赖项按同样锚点解析、保留计划记录的安全边 | 无证据；「safety edges」意思不清 | 29 |
| CONTINUE 29–30 | Reuse prior metadata only when it still describes the effective target. | 无证据 | 29、22 |
| CONTINUE 35–36 前半 | For a comparison, retain the sanitized prior baseline with its provenance | 重复 | 23 |
| CONTINUE 44–50 | 「修到全绿」请求：每轮报告不可改；停止条件与默认 8 轮上限；同一前提两次修复失败时写下前提并先做能证伪它的观察 | 无证据（后半是用户全局规则的复述） | 29 |

## 十四、ISSUES.md（g5）

第 25 条行为「待用户定」。用户决定保留时，下列单元是加回的首选；决定删除时，DELIVER.md 的 Issue records 一节一并删去。

| 单元 | 原句摘要 | 原因 | 相关行为 |
|---|---|---|---|
| ISSUES 5 | Scenario results describe observations; a root cause can affect several scenarios. | 无证据 | 25 |
| ISSUES 8–10 | 根因不明也记录并标明；失败的命令或说不清的观察不是确认的产品缺陷；无依据的怀疑留在报告 | 已合并（PAGE 证伪三类、`unverified`） | 10 |
| ISSUES 12–16 | 每个问题一个稳定 ID 与文件、链接所有受影响场景；只合并确认的重复；续跑链接旧问题；没有就不建空文件 | 无证据 | 25、29 |
| ISSUES 20–26 | 处置词：`OPEN`、`CLOSED`、`MITIGATED`、`ACCEPTED`、`NEEDS-DECISION`、`BLOCKED`、`OUT-OF-SCOPE` | 无证据（只在问题记录里用；`NEEDS-DECISION`、`BLOCKED` 另有用处已放） | 25 |
| ISSUES 28–35 | 计划处置词沿用；`ASSUMED` 转 `ACCEPTED`；原因放在类别里；只有 `OPEN` 是可执行的下一步；被推翻的计划要求记为 overridden | 无证据 | 25 |
| ISSUES 37–41 | 问题记录的字段；有多个问题时才建索引 | 无证据 | 25 |
| ISSUES 43–45 | 修复加载且相关场景有新的通过证据后才关闭产品缺陷 | 已合并（CONTINUE「判修复」） | 29、21 |
