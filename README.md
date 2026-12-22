# StepWitness · 端到端业务验证

StepWitness 是 Claude Code 和 Codex 的端到端业务验收插件。交付前，你可以用它在本地或测试环境确认一项业务流程是否按预期运行。它是一个技能 `verify`，分页面和接口两层，共用一套判定、授权、报告和结果格式的规则：

| 层 | 从哪里进 | 判定什么 |
| --- | --- | --- |
| 页面层 | 用户界面：以实际用户的角色操作页面 | 先限时探索页面，找没人写下来的问题；再在探索留下的请求记录上核对说好的请求形状、字段与错误响应；控件按页面实际呈现的清单逐项覆盖 |
| 接口层 | HTTP/RPC 或服务入口 | 接口行为、与参照（另一实现、上一版本或另一入口）是否一致、落库与异步结果是否正确 |

页面层自带网页会话（`scripts/ui/`）：项目只写一份 `clients.json`，没登记为只读的请求一律拦下。它需要 Playwright（项目里或全局安装）和 Chrome 或 Edge。微信里的网页用 `wechat-page` 驱动。小程序用 `miniprogram` 驱动，需要已登录并开启服务端口的微信开发者工具、`miniprogram-automator`、源码或构建产物，以及一个可用的 AppID。公众号消息回调走接口层，自带签名适配器。目前的验证范围：小程序只在自带样例和一个开源商城上实跑过，只读、未登录、开发者工具模拟器；真机和真实公众号的回调没有验过。

有页面的验收从页面层进，页面触发的操作交给接口层做后端对照，只做一次。纯接口的验收只走接口层。报告说明本次验到了哪一步，并留下证据，供后续回归或交接。

## 从一句验收请求开始

安装后，在业务仓库中新开会话。Claude Code 写作 `/stepwitness:verify`，Codex 写作 `$stepwitness:verify`，后面直接接平时会说的话。可以在参数里写明从页面还是从接口验；不写时由技能入口按请求判断，不写技能名时也会按请求自动触发。

| 你可以这样说 | 走哪一层 | StepWitness 怎么验 |
| --- | --- | --- |
| 去测试环境，从页面把这个列表页验一下 | 页面层 | 先确认打开页面时自动发出的查询不会改数据，再在只读的写入闸门后用交互式浏览器限时探索：每个控件带值操作一次，试边界和出错路径，专看用户看得到的状态，范围清单没走完不提前结束。随后用 `capture-check` 在请求记录上核对字段约定，每条发现对照约定和源码核过再报，同一个执行者一直做到报告。带自建数据的新增、编辑、删除由写入脚本执行（含放行名单、每个操作的校验函数和数量声明），执行后清理回读；探索本身始终只读。只有不满足四个性质的操作、或项目没声明该规则时的写入，才出计划、做独立检查。 |
| 只验这个 HTTP 或 RPC 接口 | 接口层 | 直接调用指定接口，按约定检查输入和返回值。涉及持久化就回读同一条记录，涉及异步处理就观察约定的最终状态。 |
| 这组接口的 v2 应与 v1 行为相同，对照一遍 | 接口层 | 以 v1 为参照，两边用同样的输入调用，逐个操作对照返回和落库；约定里 v2 独有的字段按约定文档单独判定。计划就是操作覆盖表加例外。 |
| 按上周的验收报告续跑 | 按原报告的层 | 从报告还原范围、预期和未完成的项，先证明修复已加载再判定，只用本次的新证据把失败改判为通过，旧证据和原判定保留。 |
| 我修好部署了，重新跑一下 / 现在测全了吗 | 按已有的用例 | 先用 `results status` 看这个功能的现状：来源要求多少项、真实通过多少、只在替身上通过多少、多少没测；要重跑时用 `results rerun` 跑已保存的用例，和上次逐条对比 |
| 本地验一下这次改动 / 快速回归 | 按入口 | 核对服务实际加载的代码包含当前改动，验证主流程和变更最容易影响的一处边界，报告说明选择依据和仍未执行的场景。 |

在共用的测试环境里写数据时，每个会改变状态的操作都按四个性质判断：只动本轮自建的数据、落点确属测试环境、数量来自场景声明的需要、用后能删除并回查。项目在自己的说明里声明采用这条规则后，四条都有依据的操作直接做，报告列出实际用量；其余的合并成一次授权请求。没有声明时，范围里有写入才列出读写范围问你一次，纯只读的运行不问。共用环境上的自建数据默认用后删除并回查；要保留失败现场，会放进那一次授权请求里问你。项目声明的受保护对象任何情况下都不碰。

## 验完能拿到什么

每次执行生成一份 Markdown 报告。开头说明哪些业务结果成立、哪里失败、哪些还缺证据。每个结论都能追到运行环境和版本、实际入口、预期依据、观察结果，以及复跑命令或操作步骤。

验业务规则或复现缺陷时，首次验收就通过可复跑的用例执行，优先调用项目已有的用例。页面验收只为三类东西写脚本：写入旅程、要修的缺陷的复现、每次换构建都要回归的核对；只读的核对不写脚本，以探索的请求记录和 `capture-check` 的判定为证据。新用例按功能保存在项目根目录的 `.stepwitness/scenarios/<feature>/`，下次新开会话先从这里找，换地址、换样本即可复跑。临时查当前数据，或你明确说“就这一次”“别留脚本”时，报告只需留下操作和观察结果。往项目自己的测试套件或 CI 里加测试、改动项目已跟踪的文件、提交代码，都需要你另外授权。

StepWitness 新生成的文件都留在本机的 `.stepwitness/` 里，不进项目的 Git，适合公司项目：

| 目录 | 内容 |
| --- | --- |
| `harness/` | 项目的启动、连接、操作和回读方法（`HARNESS.md`） |
| `scenarios/<feature>/` | 场景计划（`inventory.json`，给人看的页面是 `scenario-plan.md`）与可复跑用例，按功能跨会话保留 |
| `plans/<feature>/` | 正式计划：获批写操作的执行计划，或交接用的计划 |
| `runs/<feature>/<stamp>/` | 每次运行的报告、截图、日志和样本 |

目录里自带一个只写 `*` 的 `.gitignore`，项目根目录的 `.gitignore` 不用改。项目已经提交过的验证文档（比如 `docs/verify/`）只读复用，要改会先问你。报告或计划指定写到别处时，只要那里在某个 Git 仓库里，新建的运行目录同样自带忽略规则；写进已有目录的单个文件（比如 `docs/acceptance.md`）不会动那里的 `.gitignore`，只在本机的 `.git/info/exclude` 里加一行，删掉即可恢复。下次把报告路径交给 `run`，就能接着验证未完成的步骤。清理旧运行记录只删 `runs/`，用例和计划都保留；但 `git clean -fdX` 会把整个 `.stepwitness/` 连同本地用例一起删掉。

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

## 升级与回退

本版在验收产物里多出几样东西，旧的工作区照常可用：

- 工具写的结果文件带凭证（`evidence-receipt/1`），交付前用 `results close` 核对运行目录，`--final` 之后目录封存，工具不再往里写。
- `results status` 从所有运行的证据推导每个功能的现状，不写文件；`results rerun` 按上次已交付的运行重跑只读用例，写用例不发送。清单里的 `basis`（来源和总数）、运行文件里目标的 `simulated`（替身）与 `version`（版本）都是可选的，旧文件不用改。
- 带写入的运行多出 `effects.json`、`scope/` 与 `ledger.jsonl`：写调用在发送前按获批范围核对并登记，只读运行没有这些文件。
- 计划用 `plan-check pin` 固定版本与检查记录（`plan-receipt/1`）；页面控件只按驱动写的动作记录（`control-actions/1`）计数。

旧工作区：`.stepwitness/` 里已有的运行目录、计划和场景不用改。旧的 `scenario-results/1` 结果照样能读、能合并；对旧运行目录跑 `results close` 会把缺 `run.json`、缺凭证列为缺口，不会补造凭证。2026-12-15 在两个项目已有的 98 个运行目录副本上各跑了一次，没有一个让工具出错。进行中的旧运行按开始时的版本做完，或在原目录补上 `run.json` 后接着做。

回退：装回上一版本即可。已产生的运行目录、harness 与场景都留着；若本版已经在共用环境写过数据，先按台账做完清理与回读，再回退。

## 需要指定工作方式时

普通请求会自动选择模式。需要单独出计划、从报告续跑或整理项目验证方法时，可以显式指定。

| 模式 | 适合什么时候用 |
| --- | --- |
| `plan <业务功能>` | 先看要测什么：按业务流程、输入、规则、状态、依赖失败和影响范围列出全部场景与预期，不执行。验收整个功能时会自动先列。只验一个点不用列。授权请求获批的写操作，只为那一个操作出计划。 |
| `run <功能、计划或报告>` | 小改动可以直接验。已有计划就执行选定场景，已有报告就结合之前的结果续跑。 |
| `harness <项目或目标>` | 第一次在项目里做验收，或启动方式变了。整理项目的启动、连接、操作和取证方法，并实际跑通。 |

例如，在 Codex 中输入 `$stepwitness:verify run <报告路径>` 即可续跑。完整规则从技能入口 [SKILL.md](plugins/stepwitness/skills/verify/SKILL.md) 开始，它按情况列出接着读哪些文件。

## 维护：脚本自测

技能目录 `plugins/stepwitness/skills/verify/scripts/` 下的五个工具都带测试，只用 Node 自带的测试运行器，不装依赖包。每套里除了举例的测试，还有一组不变量测试：把约定里“每个”“从不”“只有”这类句子写成性质，用固定种子的随机输入（`scripts/testing/random.mjs`）去验，失败时打印反例。工具按 Node 20 或更高版本编写；这些测试在 Node 26.7.0 上全部通过（2026-12-23：capture-check 29、interface-check 75、plan-check 39、results 88、ui 41；ui 中的浏览器测试需要 Playwright，小程序实测需要微信开发者工具，没有时会跳过并说明），其他版本没有实跑过。

```sh
node --test plugins/stepwitness/skills/verify/scripts/capture-check/core.test.mjs
node --test plugins/stepwitness/skills/verify/scripts/interface-check/core.test.mjs
node --test plugins/stepwitness/skills/verify/scripts/plan-check/core.test.mjs
node --test plugins/stepwitness/skills/verify/scripts/results/results.test.mjs
node --test plugins/stepwitness/skills/verify/scripts/results/status.test.mjs
```

`bash ci/run-all.sh` 会连同其他自检一起跑这四套测试。各工具库文件（`core.mjs`、`results.mjs`）导出的函数以代码为准，技能正文不再逐个列出。

StepWitness 源自 Organon 0.7.44（提交 `ee8cb6ffc016b067d201dfa53137ac093c91c976`）的 `organon:peira`，现以独立插件发布。
