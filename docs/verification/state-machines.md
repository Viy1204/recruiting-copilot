# 招聘状态机与形式化验证

这些验证用于维护 recruiting-copilot 源码，不执行招聘平台动作，也不读取真实招聘工作区。每个可执行核心子系统有一个项目级技能；另有两张跨子系统用户流程图。[浏览器熔断的异步反例](../../verification/formal/findings.md)已按用户要求修复，保留原始顺序测试和修复前证据。

## 技能与验证范围

| 子系统 | 技能入口 | 主要问题 | 模型与原始状态图 |
| --- | --- | --- | --- |
| 轮次与步骤 | [verify-recruit-runs](../../.claude/skills/verify-recruit-runs/SKILL.md) | 轮次什么时候能完成，结束后能否再写 | [Runs.tla](../../verification/formal/models/Runs.tla) · [Mermaid](../../verification/formal/charts/runs/chart.mmd) |
| 跨轮事项与后续动作 | [verify-recruit-decisions](../../.claude/skills/verify-recruit-decisions/SKILL.md) | 旧决定、重放与未核实动作能否破坏当前决定 | [Decisions.tla](../../verification/formal/models/Decisions.tla) · [Mermaid](../../verification/formal/charts/decisions/chart.mmd) |
| 档案进展与约面收尾 | [verify-recruit-events](../../.claude/skills/verify-recruit-events/SKILL.md) | 进展事件与约面完成条件是否一致 | [Events.tla](../../verification/formal/models/Events.tla) · [Mermaid](../../verification/formal/charts/events/chart.mmd) |
| 台账投影与最后可信快照 | [verify-recruit-snapshots](../../.claude/skills/verify-recruit-snapshots/SKILL.md) | 读取异常会不会被当作零人或新旧数据混算 | [Snapshots.tla](../../verification/formal/models/Snapshots.tla) · [Mermaid](../../verification/formal/charts/snapshots/chart.mmd) |
| 候选资料关联 | [verify-recruit-materials](../../.claude/skills/verify-recruit-materials/SKILL.md) | 资料关联能否被错误身份或旧版本覆盖 | [Materials.tla](../../verification/formal/models/Materials.tla) · [Mermaid](../../verification/formal/charts/materials/chart.mmd) |
| 岗位与别名配置 | [verify-recruit-roles](../../.claude/skills/verify-recruit-roles/SKILL.md) | 配置保存是否保留更新后的正式岗位与版本 | [Roles.tla](../../verification/formal/models/Roles.tla) · [Mermaid](../../verification/formal/charts/roles/chart.mmd) |
| 异步刷新 | [verify-recruit-live](../../.claude/skills/verify-recruit-live/SKILL.md) | 暂停、失效、超时响应是否被隔离，读取是否单飞 | [Live.tla](../../verification/formal/models/Live.tla) · [Mermaid](../../verification/formal/charts/live/chart.mmd) |
| 浏览器镜像熔断 | [verify-recruit-mirror](../../.claude/skills/verify-recruit-mirror/SKILL.md) | 熔断后异步还原能否继续派发新写入，首次风险是否保留 | [Mirror.tla](../../verification/formal/models/Mirror.tla) · [当前图](../../verification/formal/charts/mirror/chart.mmd) · [历史对照](../../verification/formal/history/before-mirror-fix/charts/mirror/chart.mmd) |

技能位于本仓库 `.claude/skills/`，服务于源码维护，不加入招聘工作区的业务技能注册清单。

## 一条命令复跑

离线运行需预置 Node 22+、Java 11+ 并把 `TLA2TOOLS` 指向校验通过的本地 TLC 1.7.4。缺少本地依赖时停止并报告，未指定该变量时入口可能自动下载。

从仓库根执行全部八个子系统：

```bash
node scripts/verify-state-machines.mjs
```

验证这些检查确实能发现错误，在临时源码副本中移除真实保护条件，再检查原始实现：

```bash
node scripts/verify-state-machines.mjs --mutations
```

只检查一个子系统：

```bash
node scripts/verify-state-machines.mjs decisions --mutations
```

普通改动只运行相关子系统；维护模型、合同、执行入口或突变时，直接使用 `--mutations`，它已经包含原始基线、TLC、全部选中变体及恢复后的基线，不必先重复运行不带参数的命令。

核对本轮证据目录中的 `summary.json`、`<子系统>-implementation.out`、`<子系统>-tlc.out` 和恢复后的基线。确认退出码、实际测试数、全部不变式与无死锁结果，跳过、取消或工具错误都不能算通过。突变必须唯一命中、能正常执行，并因片段 `expect` 指定的断言失败。语法错误、导入失败或丢弃临时副本后基线未恢复都不算抓错。

修改共享入口时另在隔离 HOME 和临时目录中运行 `node --test verification/formal/runner.test.mjs`。

## 历史记录

[当时的人工核验与测试计数](../../verification/formal/checks.md)、[机器结果](../../verification/formal/results.json)和[图集](../../verification/formal/charts/index.md)只代表各自生成时的版本。修复前镜像反例留在 `verification/formal/history/before-mirror-fix/`，不能当成本轮证据。

## 如何读结论

模型检查适合检查并发、重试和事件顺序。本项目的 JavaScript 没有由 TLC 直接验证：TLC 验证的是各文件明确给出的有限模型；真实实现检查把模型关注的保护条件绑定到公开函数，再用真实源码突变证明能抓错。通过不代表整个招聘系统已被证明正确。

现行定位从 `verification/formal/coverage.json` 的 `syncCommit` 和 `subsystems` 开始，按各片段的 `contract`、`sources`、`mutations` 及技能页的 `文件#导出符号` 核对源码。遇到 `COVERAGE DRIFT` 先人工复核保护条件、原子边界、合同和突变，再据实更新摘要。完整突变验证通过并解读 TLC 输出后，才可确认并推进同步提交。禁止机械刷新摘要。真实反例保留最短路径与失败断言，不得削弱性质或擅改产品。

每次均解读本轮 TLC 原始输出、invariant、无死锁及实现检查结果，可参照对应中文 view 说明状态流转；模型和视图未变时无需重复生成图。需要重绘时，由用户在输入框直接调用 `/pstack:statechart`，说明目标模型或流程。按当次加载的技能接口，在仓库外新建临时输出目录，复制模型、配置与 view 后运行；核对报告再更新图集。不固化插件版本路径或旧命令参数，不绕过仅用户可发起的调用限制。现存修复后镜像图由此前用户显式调用生成；本轮维护未重绘，历史图不作为本轮重新生成的证据。

图中的合并和隐藏不会减少模型检查范围。下面两个用户流程图分别隐藏结束自环，以及三处本地写入在“同步中”内部的先后次序；约面模型把档案排期、台账、事件分别写入，允许任意顺序及部分成功，不假设三份文件原子提交。各子系统图的隐藏步数见同目录 `report.md`。

## 主流程：从筛选到约面进展可见

这是一张**业务执行约定图**，依据每日招聘、约面技能及 ADR 0001、0005。它说明执行者应如何做；用户批准、授权仍有效、日程确已创建、总览回读结果可信，都是需要外部核实的输入，不能用本地事项 `decided` 或动作 `done` 反推。

[模型](../../verification/formal/models/RecruitingFlow.tla) · [配置](../../verification/formal/models/RecruitingFlow.cfg) · [view](../../verification/formal/models/RecruitingFlow.view.mjs) · [原始 Mermaid](../../verification/formal/charts/recruiting-flow/chart.mmd) · [报告](../../verification/formal/charts/recruiting-flow/report.md)

## 约面：日程成功之后仍需核实同步

这同样是业务执行约定图。默认将候选人邀约话术交给用户；只有获得发送授权才代发并核实。创建结果不明先回查；本地同步失败只补缺项，避免为补写档案重复建会。图不覆盖无飞书时的手动操作包、改期与取消的全部分支，也不验证日历服务本身。

[模型](../../verification/formal/models/InterviewFlow.tla) · [配置](../../verification/formal/models/InterviewFlow.cfg) · [view](../../verification/formal/models/InterviewFlow.view.mjs) · [原始 Mermaid](../../verification/formal/charts/interview-flow/chart.mmd) · [报告](../../verification/formal/charts/interview-flow/report.md)

## 不能从这些验证推出什么

- 候选阶段是 CSV 台账的读取投影；本仓库没有统一的候选推进写入器，不能声称已证明所有人选永不降级。
- 岗位可写状态没有业务转移图；模型应验证配置保存约束，不能臆造“只许从在招进入暂停”的规则。
- 本地 `authority`、`expiresAt` 或完成依据字段只存记录；模型不证明用户实际授权、授权是否仍有效、消息是否发出或日程是否真实创建。
- 浏览器镜像除入口守卫外，还检查无贴合需求还原分支的 await 边界；已修复首条返回后继续写入的反例，原始测试保留。不要求撤回已派发命令，也不代表风险态禁止所有输入。其他异步分支、HTTP 边界及实际浏览器行为不在该证明范围。
- 所有模型只检查写明的安全性质及无死锁；没有证明用户最终答复、网络最终返回或后续动作最终成功。

已有改动未重新核对时，使用 `/pstack:maintain-formal-verification-skill` 对齐模型与实现。任何当前实现反例都保留为发现，未经用户要求不修改产品代码。
