---
name: verify-recruit-live
description: 修改招聘看板异步刷新、暂停恢复、失效排队或读取超时时，验证单飞及过期响应隔离。
---

# 验证看板异步刷新

性质：上一轮读取真正结束之前不能开始第二轮；暂停、保存后失效或超时的响应不能再交付。
损害：违反后会并发读取、把旧数据覆盖到用户刚保存或切换后的视图。

现行基线查 `verification/formal/coverage.json` → `subsystems.live`，按片段的 `contract`、`sources` 和 `mutations` 复核。历史人工核验仅作记录。

源码入口为 `skills/recruit-board/public/live.mjs#createSnapshotController`。

按[离线前提与判读规则](../../../docs/verification/state-machines.md#一条命令复跑)执行 `node scripts/verify-state-machines.mjs live --mutations`。

分别核对启动时的代数及超时判断、刷新时的单飞保护和暂停恢复。同步调用与 Promise 续体分开建模，超时或 abort 不代表请求结束。排队的读取应等到旧请求的 finally。

模型只区分无请求、当前和过期。用可控时钟及忽略 abort 的加载器复核，不外推到网络最终响应、任意微任务交错、退避、DOM 或工作区键校验。
