---
name: verify-recruit-mirror
description: 修改浏览器镜像熔断、自愈、视口还原的异步边界或人工解除时，验证风险后不再发起新的视口写入并保留首次依据。
---

# 验证浏览器镜像熔断

性质：风险置位后不能派发新的自动视口写入；入口已熔断时不发起自愈／贴合；首次风险依据保留到人工解除。
损害：异步等待后继续写入会违背停止自动动作的承诺，并可能干扰人工处理验证页。

现行基线查 `verification/formal/coverage.json` → `subsystems.mirror`，按片段的 `contract`、`sources` 和 `mutations` 复核。历史人工核验仅作记录。

源码入口为 `lib/index.js#BrowserMirror`。

按[离线前提与判读规则](../../../docs/verification/state-machines.md#一条命令复跑)执行 `node scripts/verify-state-machines.mjs mirror --mutations`。

历史记录见[修复前反例](../../../verification/formal/findings.md)。曾在首条还原命令等待期间熔断，返回后却继续发送清除命令。保留原顺序测试和 `FORMAL_MIRROR_ASYNC_RISK`，不得豁免。出现反例要在真实 `BrowserMirror` 和替身传输上逐步重放，排除模型错误。

核对首次返回后缓存失效、风险复核及未完成状态，人工解除后允许续办，清除成功后才标完成。模型只考虑一个在途还原，两个 await 分开建模，已经派发的命令无需撤回。用替身补测缓存、重试和成功后不重发，不外推到真实浏览器、HTTP 输入、其他异步路径或所有风险 URL。
