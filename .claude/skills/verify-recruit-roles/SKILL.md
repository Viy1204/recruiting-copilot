---
name: verify-recruit-roles
description: 修改招聘看板岗位别名、岗位状态、配置 revision 检查或共用写锁时，验证同版本旧保存请求不能覆盖新配置。
---

# 岗位配置旧写保护验证

性质：同一文件版本的两个有变化的岗位保存请求最多一个提交；较早读取的别名或状态请求不能覆盖已经保存的新值，另一份配置文件保持不变。

损害：旧页面保存会撤销刚完成的岗位归并或重新改写岗位状态，使候选归组和在招范围偏离用户的最新决定。

现行基线查 `verification/formal/coverage.json` → `subsystems.roles`，按片段的 `contract`、`sources` 和 `mutations` 复核。历史人工核验仅作记录。

源码入口为 `skills/recruit-board/scripts/roles.mjs#setRoleAlias`、`skills/recruit-board/scripts/roles.mjs#setRoleStatus`。

按[离线前提与判读规则](../../../docs/verification/state-machines.md#一条命令复跑)执行 `node scripts/verify-state-machines.mjs roles --mutations`。

分别核对首次版本检查和最后复核。只有 rename 才提交，备份、临时写和 sync 均不代表提交。别名归并与岗位状态分属两个文件，不承诺跨文件原子更新，也不规定业务转移顺序。

两次版本检查可互相兜底，因此变体同时移除同一入口的两道保护，不能据此断言任一道单独不可缺。

两次请求各尝试一次，假设协作写入者使用同一把锁且内容没有回退至旧版本。最后复核和替换之间仍可能有不遵守锁的外部编辑。身份、原文字节和备份靠公开入口合同补测。
