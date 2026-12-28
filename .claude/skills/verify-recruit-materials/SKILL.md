---
name: verify-recruit-materials
description: 修改招聘看板资料映射保存、本地原件导入、候选资料归属或内容校验时，验证旧 revision 不覆盖新清单并核对身份隔离与归档读取。
---

# 候选资料清单验证

主要性质：保存和携带 revision 的导入使用同一份旧清单版本时，最多一个有变化的请求能提交；旧请求必须拒绝，不能覆盖或复活用户后来更正、清空的资料关联。

损害：旧表单覆盖新清单会丢掉更正后的关联，或把已移除资料重新挂回人选。补充合同还防止同名跨原岗串档，以及篡改后的归档原件继续被当作可信资料读取。

现行基线查 `verification/formal/coverage.json` → `subsystems.materials`，按片段的 `contract`、`sources` 和 `mutations` 复核。历史人工核验仅作记录。

源码入口为 `skills/recruit-board/scripts/materials.mjs#setCandidateMaterials`、`skills/recruit-board/scripts/materials.mjs#importCandidateMaterial`。

按[离线前提与判读规则](../../../docs/verification/state-machines.md#一条命令复跑)执行 `node scripts/verify-state-machines.mjs materials --mutations`。

调用方提供的 revision 与实现内部捕获的版本用途不同，后者不能保护持有旧版本的用户。模型只覆盖同一把锁下、同一份清单的一次保存和一次带版本导入，不覆盖无版本导入、幂等保存或忽略锁的并发编辑。

原件归档和清单替换须分开建模。中途失败可留下未关联原件，不能推断跨文件原子性或崩溃恢复。复核身份和可读性时也要检查片段中的 `model.mjs` 与 `reader.mjs`。身份消歧、清空确认、文档隔离和内容篡改由公开入口合同补测。
