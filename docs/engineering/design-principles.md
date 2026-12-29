# 设计原则（Design Principles）

> **定位**：按需加载的研发决策标尺，只在需求未写明、架构遇到分岔口时用于拍板。不收“代码整洁/写好测试”类空话；新原则必须源自真实事故或架构争议，配套案例记入 [历史 Eval](principle-evals.md)。关联：[项目目标](project-goals.md) · [实证前置](empirical-research.md)。

1. **不可逆外发先锁定目标与人工确认，宁可停手也不猜着推进**
   - **选 A 不选 B**：选「快照绑定 + 明确授权 + 平台回读核实 + 遇异常/风控即停」，不选「为减少打扰或凑吞吐而自动重试、静默降级或采信 CLI 表面成功」。
   - **本仓史例**：Issue #46 / PR #84（`fde32d8`）与 BOSS CLI 0.8.14–0.8.16 修复搜索池按序号打错人及 VIP 推广层误导自动切卡，强制 `--index` + `--snapshot-ref` + `--job` 三元组绑定并回读对账；Issue #73 / PR #74（`6974c82`）禁止 CLI 报错时静默降级到宿主浏览器；Issue #66 / PR #68（`6449b61`）确立猎聘软限流即停。

2. **人类意图落盘与外部执行核实硬拆两阶段，本地记录不等于外部生效**
   - **选 A 不选 B**：选「看板或聊天只落盘用户意图（`decided` + `action: pending`），真实外发留待授权轮次并在核实回执后才标 `done`」，不选「点击同意即标记外部动作完成，或为补记事实伪造不存在的任务轮次」。
   - **本仓史例**：[ADR 0006](../adr/0006-responsive-triage-and-staged-decisions.md)（PR #63，`8c73002`）在 `POST /api/decisions` 白名单拦截 `action`/`close`（返回 `DECISION_OP_FORBIDDEN`）；[ADR 0005](../adr/0005-progress-from-candidate-records.md)（`d802c52`）修「当日约面首页缺失」时改为直接读取档案事件，拒绝伪造 run 或拿文件修改时间冒充事件时间。

3. **单一人类可读文本为唯一事实源，零迁移破坏兼容旧工作区**
   - **选 A 不选 B**：选「以 `CONTEXT.md` 与九列 `dedup-ledger.csv` 为唯一事实源，靠宽容读取与脚本映射平滑演进」，不选「新建 JSON/数据库双事实源，或改动 CSV 列数与 `candidateId` 主键倒逼存量工作区全量迁移」。
   - **本仓史例**：[ADR 0007](../adr/0007-state-log-separation-and-deterministic-workspace-cli.md)（PR #76，`b1537d8`）与 PR #80（`82d2a26`）否决引入 `_shared/roles.json`（已写入 `no-rejected-dual-source` 机检）和新增第 10 列，保留 `candidateId=JSON.stringify([姓名,原岗位])`，用 `parseRoleStatus` 剥离括号附注与空行断表恢复保证旧工作区零中断可读。

4. **热态状态与冷态日志物理分离，结构化写入收口到确定性 CLI**
   - **选 A 不选 B**：选「热入口严守体积预算且原地覆写生效条款，历史变更全追加至冷日志，表格与台账由确定性脚本加锁原子写入」，不选「在 `CONTEXT.md` / 单岗笔记里堆叠日期补丁，或由弱模型手拼 Markdown 表格与 CSV」。
   - **本仓史例**：v0.9.0 审计发现真实工作区 `CONTEXT.md` 膨胀至 162 KB（259 处日期标签、168 段覆写块）、对内档案达 73 KB（70%–91% 为寻源流水）、台账出现 52 条脏状态与终态覆写；PR #76（`b1537d8`）拆分 `docs/CHANGELOG.md` + `_internal/logs/` 并落地 `roles.mjs` / `ledger.mjs` / `role-context.mjs` / `workspace.mjs`（终态覆写默认退出码 `3` 拦截）。

5. **重复踩坑沉淀为离线门禁、棘轮或属性测试，不往常驻文档堆散文叮嘱**
   - **选 A 不选 B**：选「把规则编码进确定性机检（guardrail）、只减不增词法棘轮（ratchet）、固定种子属性测试或 TLA+ 突变验证，同时精简重复说明」，不选「在 `AGENTS.md`、SKILL 或代码注释里不断追加『务必注意』式散文」。
   - **本仓史例**：PR #93（`32b5d9c`）与 PR #94（`069afd3`）将搜索快照、猎聘限额、三宿主一致、台账最大有效序号与 UTF-8 分节统计全部固化到 [仓库防呆](../../scripts/check-repo-guardrails.mjs)、[注释棘轮](../../scripts/check-comments.mjs)（62 条上限）和 [属性测试](../../tests/property-invariants.test.mjs)，同时将 `AGENTS.md` 净删 44 行、离线验证说明净删 99 行。

6. **宁可删减双维护面与死路径，也不保留高风险的兜底开关**
   - **选 A 不选 B**：选「收敛到单一主界面、单一安全默认模式并彻底删除退役代码」，不选「并行维护双 UI 表面，或保留无头/模式切换按钮以迎合少数偏好」。
   - **本仓史例**：[ADR 0003](../adr/0003-web-only-board.md) 彻底退役 Claude 原生面板、只维护单一网页看板（[版本同步测试](../../tests/version-sync.test.mjs)防回流）；DSH 浏览器面板历经 PR #18→#31→#35→`49693fb` 多次无头风控事故后，在 PR #64（`eb79051`）彻底删除 `set-mode` 与无头切换死代码，双平台一律默认有头。

7. **状态故障显式暴露且保留最后可信态，不把读取失败或未知伪装成零值**
   - **选 A 不选 B**：选「遇到读取异常、未知状态、权限缺失或风控熔断时保留最后可信快照并明确告警/停止」，不选「静默吞错、将读取失败渲染成『0 人/无变化』，或在异步返回后继续派发未复查的新写入」。
   - **本仓史例**：形式化验证在 `lib/index.js`（`BrowserMirror._applyFit()`）捕获真实异步反例（见 [findings.md](../../verification/formal/findings.md)）：首条视口命令返回期间已进风控页，旧代码未复查风险便派发 `clearDeviceMetricsOverride`；修复后由 `clear-after-risk-await` 突变永久锁定。同类还有 `Snapshots.tla` 与 [ADR 0002](../adr/0002-board-progressive-disclosure.md)：读取失败绝不伪装成零人或全部在招。
