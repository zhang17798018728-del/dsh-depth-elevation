# dsh-depth-elevation

**把你的「升维询问」规则，从提示词约定变成 harness 级强制。**

[English](README.en.md) | 中文

---

## 问题

你写过这样的规则进 `AGENTS.md`：

> 当用户提出具备深度探索空间的重要任务时，主动询问是否按专家级标准重构。

但它不生效。因为**规则没有强制力**——模型每轮都读到它，也每轮都可以自己判断「这任务琐碎，跳过」。

实测数据（62 轮真实会话，来自本地 dsh 会话库）：

| 指标 | 数值 |
|---|---|
| 应触发的实质任务 | 24 个 |
| 模型自主触发 | **1 个独立任务** |
| 触发率 | ~4% |

模型推理轨迹里的原话：

> *"skip the elevation offer to avoid annoying"*

它不是不知道规则，是**自己决定不执行**。

## 方案

一个原生 Cordis 插件，在 `agent/pre-step` 拦截点插入判定：

```
用户输入 → [插件判定] → 命中硬判据?
                ↓ 是
         向消息批次追加一条带来源归因的指令
                ↓
         模型第一个动作必须是 ask_user_question
```

关键设计：**用 `additionalContext` 语义，不用 `reject`**。

`PreStepDecision.reject` 会**丢弃用户自己的消息**。漏一次询问可以补救，丢一条提示不可恢复——这个取舍是刻意的。

## 效果

本机真实语料回放的实测结果（数字随会话增长）：

| 指标 | 结果 |
|---|---|
| 重建的 claimed 批次 | 467（127 个会话） |
| 磁盘上真实发生的触发 | 25 |
| 回放复现 + 已解释的差异 | 419/467（90%） |
| 无法解释的漏拦 | **0** |
| 已启用工作区内的误拦 | **2/467（0.4%）** |

「已解释的差异」共有两类，都是本次审计修掉的缺陷：5 次是插件现在正确跳过的 subagent / 非人类消息，1 次是重复弹窗（旧代码按 Agent 对象去重，resume 后会重弹）。

早期版本曾把「匹配率」写成效果指标——那只是命中率，不是合规率也不是成功率。真正该看的是最后一行的误拦率。

跑 `node test/decide.test.mjs` 可看到你本机的最新数字。回放用的不是固定夹具，而是从 `agent/inbox/spliced` 重建的 **claimed 批次**——也就是 harness 真正交给插件的那个数组——并把判定结果与磁盘上真实发生过的触发逐一对照。无法解释的漏拦必须为 0，否则测试失败。

附加说明：注入的指令现在会写明命中的子句（如 `(b:设计)`、`(c:material)`），而不是笼统声称「命中硬判据」。这样日志、模型和你都能分辨这次是真正的语义触发，还是正则撞上了一段路径。

## 安装

```sh
# 1. 取得源码
git clone https://github.com/zhang17798018728-del/dsh-depth-elevation.git
```

```cmd
:: 2. 链接到 profile（bundle 形式，无需写依赖）
mklink /J %USERPROFILE%\.dsh\profiles\<profile>\node_modules\dsh-depth-elevation ^
      path\to\dsh-depth-elevation

:: 3. 加进 bundles —— 编辑 profile 的 package.json
::    "dsh": { "profile": { "bundles": [ ..., "dsh-depth-elevation" ] } }

:: 4. 重启 DSH
```

Linux/macOS 把 `mklink /J` 换成 `ln -s`。

### 开发期

junction 直接指向 clone 下来的目录，改代码立即生效，无需复制或重装：

```sh
python tools/bootstrap-peers.py    # 首次：从已装 harness 抽出 peer，供离线测试
npm test
```

改完开新会话即可验证——插件在会话启动时加载。

## 配置

挂载后每个键都能在 profile 的 `cordis.patch.yml` 里覆盖：

```yaml
- id: depth-elevation
  config:
    enabled: true                      # 总开关
    verbs: ['设计', '方案', '分析']     # 触发动词表
    exemptPrefix: ['改成', '换成']      # 追问编辑豁免（仅 <=30 字符）
    minChars: 6                        # 单点查询上限
    listMinChars: 40                   # 列表算子句 (a) 的最小长度
    materialMinChars: 150              # 粘贴素材阈值
    deliverableMinChars: 20            # 交付请求阈值
```

## 验证

```sh
npm test
```

每套针对不同的失效模式。这张表由 `test/docs.mjs` 对照 `test/suites.mjs` 校验 —— 加了套件
却忘了改表，测试会红，不会悄悄过期：

<!-- suites:begin -->
| 套件 | 检查什么 |
|---|---|
| `decide` | 判定核：精选用例 + 策略守卫 + **真实 claimed 批次回放**（与磁盘上真实触发逐一对照） |
| `apply` | 挂载接线：seam 注册、来源归因、用户消息不被改、每会话去重 |
| `e2e` | 真实多消息批次：顺序、来源、下游 reject 透传 |
| `regress` | 插件对自己承诺的行为：线性时间、会话级去重、subagent 跳过、reject 可恢复 |
| `fidelity` | 选了「升维」之后模型是否真的产出四段式重写稿（分类器自证 + 真实语料测量） |
| `encoding` | 每个 Python 入口在 cp1252 stdout 下不因打印中文而崩 |
| `live` | 重启后自检 live 层的判定函数：known-answer fixture 证明它指向正确 |
| `contract` | `live_probe.mjs --json` 的机器契约：stdout 恰好一个 JSON 对象、两种模式可区分 |
| `docs` | 文档守卫：本表与 `test/suites.mjs` 一致、引用的脚本与文件真实存在 |
<!-- suites:end -->

判定逻辑抽成 `lib/decide.js` 纯函数，**验证器测的就是出货代码**，不是重新实现的副本。

离线跑测试需要 peer（运行时由 harness 供给），抽取一次即可：

```sh
python tools/bootstrap-peers.py
```

### 重启后自检

重启是唯一让「昨天还好用」不再算证据的时刻。三层验三件不同的事，分开报，因为
「测试过了」不等于「正在跑的那个在拦」：

```sh
npm run check:restart
```

| 层 | 命令 | 检查什么 | 需要宿主 |
|---|---|---|---|
| `suites` | `node test/all.mjs` | 出货代码行为未变 | 否 |
| `mount` | `python tools/verify_elevation_plugin.py` | profile 仍组装该行、运行时路径仍是活 junction、旧 hook 仍退役 | 需要已安装 harness |
| `live` | `node tools/live_probe.mjs` | **运行中宿主**里 fiber 是 ACTIVE、`inject: ['agents']` 已解析、handler 已注册、真拦一条实质输入、放行「收到」、实例判定器过全套 fixture | 是（默认等 120s） |

`live` 层通过宿主自带的 Inspector（CDP `127.0.0.1:9230`）读取活着的 Cordis 运行时，
并真实驱动一次已注册的 `agent/pre-step`。它两种输出模式共享同一个 `checks[]`：
默认给人读，`--json` 给机器读，`tools/post-restart-check.mjs` 直接消费后者，
不再刮人类文本。

唯一副作用是插件那个模块私有的一次性 latch（按 agent id 去重的 Set），探针按
**对象身份**精确复原并复扫确认，不会消耗任何真实会话的首次机会。

宿主没起来或 Inspector 没开时，该层报 `UNAVAILABLE` 并以 **exit 2** 结束——跳过
的层永远不显示为 PASS（这条纪律来自 CONTRIBUTING.md）。没有宿主的环境里，
`npm test` 里的 `live` 套件用 known-answer fixture 证明判定函数指向正确。

## 审计

`docs/AUDIT.md` 记录了 2026-10-21 的一次全量审计：148 份真实会话回放、16 个变异体测试、harness 契约反编译。结论是插件立论成立（模型服从率 100%，prompt-only 是 4%），但测试套件变异杀伤率只有 37.5%，且存在 1 个 P0 性能缺陷与 3 个 P1 逻辑缺陷——已全部修复，`test/regressions.mjs` 就是那些修复的守卫。

## 变更记录（v0.1.2）

- **噪声隔离**：`batchText()` 仅聚合人类来源消息（`source.kind === 'user'`）；`humanText()` 剥离 `meow-memory` 首轮/每轮记忆注入与 `[advisor:*]` 提示行；`matchClause()` 豁免 `[meow-memory-reflect]` / `[meow-memory-dream]` 自动维护轮。
- **耐用锁存器 v2**：`latchProjection` 升至 `stateVersion: 2`（`{ injections, asked }`），在宿主 `assistant/message`（`data.message.content`）中检测到直调或 PTC `run_code` 的 `ask_user_question` 即立即锁存；上游报错中断允许重试，累计达 `MAX_GATE_INJECTIONS` 上限后自动封顶；旧宿主或无 `sessionProjections` 环境自动降级为进程内去重。
- **收窄 `a:path` 与依赖对齐**：盘符绝对路径无门槛命中，纯文件名（新增 `.pptx`/`.pdf`）需达到 `PATH_BASENAME_MIN_CHARS` 长度门限；`peerDependencies` 放宽至兼容 DSH `0.2.2-rc.x` / `schemastery 3.19+` / `cordis 4.1+`。

## 已知边界

- 只判人类输入；同一会话不重复拦截（防重复弹窗）
- subagent 会话永不拦截：harness 禁止子 agent 发起人类交互
- 基于文本启发式，不做语义理解
- 宁可多拦一次，不静默跳过——这是刻意的

## 许可

[MIT](./LICENSE)

---

## English

**Full documentation: [README.en.md](README.en.md)**

Turn your "ask before you build" rule from a prompt convention into harness-level
enforcement. Measured over 62 real sessions, the prompt-only rule fired on **1 of
24** tasks that should have triggered it — the model's own reasoning said *"skip
the elevation offer to avoid annoying"*.

This plugin patrols `agent/pre-step` and attaches a sourced instruction to the
entering message batch when a prompt matches a hard trigger, requiring the model's
first action to be `ask_user_question`. It uses `additionalContext` semantics,
never `reject`, because rejecting a pre-step drops the user's own message.

Measured on this machine's real corpus: 25 gate fires reproduced, 0 unexplained
misses, 2 false positives in 467 claimed batches (0.4%). See `docs/AUDIT.md`.

MIT licensed.
