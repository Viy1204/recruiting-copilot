# 实证前置校验（Empirical Research）

> **定位**：当本仓收到新需求、新功能、流程改造或重构想法时，进入 `/sharpen` 写规格之前必须先完成以下实证校验（≤ 15 分钟），用真实证据决定“做、减、还是直接否决”。关联：[设计原则](design-principles.md) · [项目目标](project-goals.md) · [历史 Eval](principle-evals.md)。

## 进 `/sharpen` 前必跑的 3 类实证校验

1. **查历史先例与现有门禁（防重踩旧坑、防撞红线）**
   - 检视 `docs/adr/` 序列（最新至 [ADR 0007](../adr/0007-state-log-separation-and-deterministic-workspace-cli.md)）、近期 `git log` 与 [check-repo-guardrails.mjs](../../scripts/check-repo-guardrails.mjs)：该想法是否触碰已否决路线（双事实源 `_shared/roles.json`、原生双看板、默认无头/切换模式、宿主浏览器降级、私建锁文件），或改动了 `verification/formal/coverage.json` 覆盖的 8 个状态机子系统？
   - 对照 [设计原则](design-principles.md) 与 [项目目标](project-goals.md)，明确它提升哪一条子系统指标、是否新增维护面。

2. **查真实故障或使用证据（防凭感觉加功能）**
   - **面向工作区 / 招聘流程的想法**：先拿真实（脱敏）工作区的 `workspace.mjs validate` 报告、台账/寻源冷日志频率或真实失败日志说话（如 ADR 0007 先测出 `CONTEXT.md` 膨胀至 162 KB 与 52 条脏状态再立项），不靠“用户大概需要”立项。
   - **面向研发仓工程的想法**：先跑 `node .claude/skills/verify/scripts/verify-offline.mjs doctor` 并对照 [repo-guardrails.test.mjs](../../tests/repo-guardrails.test.mjs) 与 [property-invariants.test.mjs](../../tests/property-invariants.test.mjs)，证明问题属于**重复发生**（≥ 2 次）或**单次高危不可逆事故**，而非偶发噪声。

3. **跑最小探针或负例复现（先证伪再设计）**
   - **涉及外部 CLI / 平台边界**（`boss` / `liepin` / `lark-cli`）：先用单次只读或最小探针核实真实输出字段、弹层文案与风控阈值（参考 Issue #46、#66、#73），禁止拿旧文档印象或“权益页写着不限”当真值。
   - **涉及解析器、状态机、UI 或门禁改动**：先构造 1 个最小可复现负例，确认当前实现确实会出错、且修复爆破半径不破坏存量工作区格式。

## 直接否决立项（Kill Criteria）

满足以下任意一条，直接止步于 `/sharpen` 之外，不展开规格与实现：

- **触碰硬红线或重开已否决路线**：试图引入第二事实源、自动执行不可逆外发（如自动点「不合适」或绕过确认）、开启默认无头或静默降级至宿主浏览器、把真实招聘数据写进模板仓。
- **无指标、无负例，只有散文收益**：说不清改善 [项目目标](project-goals.md) 中哪项量化指标，也给不出最小失败反例（典型如“往 `AGENTS.md` / 注释里多写几段提醒”）。
- **新增维护面大于已证实痛点**：要引入数据库、常驻守护进程、新界面表面或破坏存量工作区迁移兼容性，但缺少真实频率或事故数据支撑。
- **可被减法替代**：删除过期分支、修掉现有脚本缺口或收紧现有门禁即可解决，无需新立模块或新开关。
