---
name: verify-recruit-runs
description: 修改招聘任务创建、步骤转换、轮次完成或终态写入防护时，验证结束结果可信，防止假完成或结束后被改写。
---

# 招聘任务结束规则验证

性质：所有步骤完成或有理由跳过后才能完成本轮，已结束轮次不能被新的进度动作改写。破坏后，用户会看到尚未做完的招聘任务被报为完成，或已经交付的结果事后变化。

现行基线查 `verification/formal/coverage.json` → `subsystems.runs`，按片段的 `contract`、`sources` 和 `mutations` 复核。历史人工核验仅作记录。

源码入口为 `skills/recruit-board/model.mjs#transitionRun`、`skills/recruit-board/scripts/progress.mjs#recordProgress`。

按[离线前提与判读规则](../../../docs/verification/state-machines.md#一条命令复跑)执行 `node scripts/verify-state-machines.mjs runs --mutations`。

核对逆序跳过、等待续办、无需先写摘要即可正常完成，以及终态历史请求原样回放。`sealed` 记录首次结束时的观察值，不能当作文件锁。模型只覆盖一轮两项步骤的同步转换，不证明跨文件事务、崩溃恢复或最终完成。
