---
name: verify-recruit-snapshots
description: 修改招聘看板候选台账读取、兼容配置回退、整套陈旧快照或原人岗投影时，验证坏源不冒充零人且不混入新旧视图。
---

# 候选快照可信性验证

性质：坏或缺台账没有可信前态时，人数必须未知；已有兼容配置失效，或该映射下台账读取失败时，候选、岗位、未知状态、版本与时间必须整套沿用最后可信视图，并明确标陈旧。

损害：把读取失败显示为零人会误导招聘决策；只保留旧候选、却套用新岗位或新映射，会把同一批人按另一套口径重新计算。

现行基线查 `verification/formal/coverage.json` → `subsystems.snapshots`，按片段的 `contract`、`sources` 和 `mutations` 复核。历史人工核验仅作记录。

源码入口为 `skills/recruit-board/model.mjs#buildSnapshot`、`skills/recruit-board/model.mjs#readCandidates`、`skills/recruit-board/scripts/reader.mjs#readSnapshot`。

按[离线前提与判读规则](../../../docs/verification/state-machines.md#一条命令复跑)执行 `node scripts/verify-state-machines.mjs snapshots --mutations`。

核对冷启动、最后可信视图与已有陈旧视图三种前态，区分可信空表和读取失败。只验证一次刷新，冷启动假设岗位表有效且无兼容配置。配置带岗位别名时，岗位表失效也会使配置不可用。

台账、岗位表、配置分别读取。只有同步投影是一个步骤，不能把并行读取当成多文件一致快照。别名身份由公开合同补测。模型不穷举 CSV 文本、所有合法配置、实际时钟或后续刷新。
