---
name: verify-recruit-decisions
description: 修改招聘事项 expectedRevision、requestId、依据登记或事项写入入口时，验证旧版本写入隔离和请求重放，防止最新事项或修订历史被覆盖。
---

# 招聘事项版本与重放验证

性质：旧版本请求不能覆盖已更新的事项，同一请求重放只返回回执，不能重复登记依据或回滚当前记录。破坏后，用户的新核实依据可能丢失，重试也可能被误当作一次新处理或无故报冲突。

现行基线查 `verification/formal/coverage.json` → `subsystems.decisions`，按片段的 `contract`、`sources` 和 `mutations` 复核。历史人工核验仅作记录。

源码入口为 `skills/recruit-board/decisions-domain.mjs#applyDecision`、`skills/recruit-board/scripts/decisions.mjs#applyDecisionCommand`。

按[离线前提与判读规则](../../../docs/verification/state-machines.md#一条命令复跑)执行 `node scripts/verify-state-machines.mjs decisions --mutations`。

复核请求哈希及回放先于版本检查的顺序。后续修订后重放应取到原回执和当前记录，不能以版本冲突代替。旧写和回放都应保持文件字节不变。

Web 写入口须经同源、CSRF 和操作白名单检查并委托给同一命令。模型仅枚举注册后两位客户端各追加一次依据，不证明所有业务分支、跨文件事务或锁恢复。
