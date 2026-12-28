---
name: verify-recruit-events
description: 修改约面任务收尾、档案事件关联、事件读取诊断或重点导入时，验证 calendar 收据对应候选人的档案事件必须在收尾前被回读核实。
---

# 约面收尾的档案事件验证

性质：有 calendar 收据的约面任务，只有在收尾检查读到每位对应候选人来源本轮的有效档案事件，且该候选人没有坏事件或读取失败诊断时，才能完成。破坏后，用户会收到已完成的预约任务，却没有可核实、可追溯的候选人进展依据。

现行基线查 `verification/formal/coverage.json` → `subsystems.events`，按片段的 `contract`、`sources` 和 `mutations` 复核。历史人工核验仅作记录。

源码入口为 `skills/recruit-board/scripts/events.mjs#readArchiveEvents`、`skills/recruit-board/scripts/progress.mjs#recordProgress`。

按[离线前提与判读规则](../../../docs/verification/state-machines.md#一条命令复跑)执行 `node scripts/verify-state-machines.mjs events --mutations`。

甲的事件不能替代乙。即使已有一条正确关联的事件，同一档案的坏记录或读取诊断仍必须阻断收尾。另核对重点导入的稳定 ID、重放和冲突拒绝。

模型只覆盖一人一档、身份固定时的收尾观察，真实合同补测两人。回读后档案仍可能改变，任务与档案不原子提交。通过不证明时段一致、日历真实创建或邀约已发出。
