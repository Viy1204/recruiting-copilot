# 项目目标（Project Goals）

> **定位**：按需加载的北极星目标与子系统量化红线，用于在立项、评审与发版前对齐“什么算变好、什么算退化”。关联：[设计原则](design-principles.md) · [实证前置](empirical-research.md) · [历史 Eval](principle-evals.md)。

## 北极星目标

让非技术背景的 HR 与猎头在任意主流 AI 工具中，以**零误触达、零数据串染**为前提完成高信噪比日常招聘闭环；同时让研发仓在跨模型与跨平台（Windows / Linux）演进中保持**低常驻上下文、零规则漂移、可离线全量回归**。

## 核心子系统指标、红线与当前基线

### 1. 平台寻源与执行安全（`recruit-daily` / `market-talent-mapping` / `resume-review` / `interview-schedule` / `lib/index.js`）

| 指标 | 目标 | 红线（触即停/拒合） | 当前基线 |
| --- | --- | --- | --- |
| 搜索安全与限流契约漂移数 | `0` | `> 0`（`search-safety-contract` 报错） | `0` 违规（`check-repo-guardrails.mjs`） |
| 浏览器镜像熔断异步不变量 | `4/4` 突变抓错、`0` 反例 | 任一突变漏抓或发现新反例 | `60` 状态、`4/4` 突变抓错（[results.json](../../verification/formal/results.json)） |
| 真实轮次误打招呼 / 未授权外发 / 风控硬拦 | `0` 次 / 月 | `≥ 1` 次即停机复盘并补门禁 | **待测基线**（最小测量：连续 14 天脱敏统计真实工作区 `runtime/recruit-board/runs/*.json` 与台账备注中的失败/未确认/风控事件，不入仓） |

### 2. 工作区事实源与确定性 CLI（`CONTEXT.md` / `dedup-ledger.csv` / `roles` / `ledger` / `role-context` / `workspace` CLI）

| 指标 | 目标 | 红线（触即停/拒合） | 当前基线 |
| --- | --- | --- | --- |
| 热态体积与卫生预算 | `CONTEXT.md` ≤ `16 KB` 且 ≤ `260` 行；在招 `_internal/*.md` ≤ `20 KB`；卫生告警 `0` | 超预算，或出现 `ROLES_TABLE_TRUNCATED` / `DANGLING_POINTER` | 模板与合成夹具 `0` 告警；真实活跃工作区健康率 **待测基线**（最小测量：只读跑 `workspace.mjs validate --workspace "<ws>"` 汇总字节、行数与告警码） |
| 终态保护、序号与 CSV 往返不变量 | 属性测试与 CLI 测试 `100%` 通过 | 终态静默覆写、非整数前缀干扰序号或跨别名漏重 | `6/6` 固定种子属性测试全绿（[property-invariants.test.mjs](../../tests/property-invariants.test.mjs)） |
| 跨模型手改导致的脏状态/断表率 | `0` 次 / 周 | `≥ 1` 次即排查提示词是否绕过 CLI | **待测基线**（最小测量：每周对活跃工作区跑 `workspace.mjs validate`，记录 `UNMAPPED_LEDGER_STATUS` 与断表增量） |

### 3. 单网页招聘看板与跨轮状态机（`skills/recruit-board/` / `verification/formal/`）

| 指标 | 目标 | 红线（触即停/拒合） | 当前基线 |
| --- | --- | --- | --- |
| 形式化子系统覆盖与源码摘要同步 | `8/8` 子系统 SHA-256 同步、`19/19` 突变抓错 | `COVERAGE DRIFT` 未复核即机械刷摘要，或任一突变逃逸 | `8/8` 子系统 `0` 漂移；最近全量 TLC+突变 `19/19` 抓错、`24/24` 合同通过（[state-machines.md](../verification/state-machines.md)） |
| 两阶段本地决策与跨轮网页行为回归 | `rounds` + `deploy-ui` + HTTP 守卫 `100%` 通过 | 放行 `action`/`close`、绕过 `expectedRevision` 或吞掉读取失败 | `24/24` 跨轮网页测试 + `3/3` 部署 UI 测试全绿 |
| 实机多视口（`1280px` / `390px`）交互通过率 | 每次 UI 改版 `100%` 实测通过 | 仅凭静态读代码或 Node 测试声明 UI 验收通过 | **待测基线**（最小测量：UI 改动 PR 按 `.claude/skills/verify-recruit-board/SKILL.md` 跑 4 个 feature 剧本并记录首轮通过率） |

### 4. 多宿主分发与研发仓工程卫生（`AGENTS.md` / 三宿主入口 / `scripts/` / `.claude/skills/verify/`）

| 指标 | 目标 | 红线（触即停/拒合） | 当前基线 |
| --- | --- | --- | --- |
| 常驻入口体积（`AGENTS.md`） | ≤ `50` 行 / ≤ `3 KB` | `> 60` 行，或复制步骤清单/流程细则 | `37` 行 / `~2.5 KB`（仅含路由、红线与按需指针） |
| 注释棘轮、仓库防呆与三宿主一致性 | 注释数只减不增（≤ `62`）、防呆 `0` 违规、`8/8` 业务 Skill 三宿主 + `commands/` 一致 | 新增未批准注释、无到期/审批人的例外或跨宿主漂移 | 注释 `62/62`（142 行 / 115 文件）、防呆 `0` 违规、`8/8` Skill 一致 |
| 离线全量门禁（Node + WSL ext4 Shell） | `verify-offline.mjs check` 全绿（`allChecksPassed: true`），耗时 ≤ `90s` | 以 `node-check` 子集冒充全量，或探测调用者真实目录 | Node `357/357` + WSL ext4 `2/2` 全绿，总耗时 ~`78s` |
| 原则 Eval 命中率（[principle-evals.md](principle-evals.md)） | 挂载原则后跨模型正确决策率 `≥ 90%` | 新增原则无法提升历史争议案例的决策准确率 | **待测基线**（最小测量：隔离会话先裸跑再挂载 `design-principles.md` 跑完 7 个 Eval 案例，对比前后命中率） |
