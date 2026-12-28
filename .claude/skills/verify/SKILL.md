---
name: verify
description: "Verify recruiting-copilot offline with isolated tests, synthetic fault injections and redacted evidence."
---

# 离线验证

只用本地依赖和合成工作区。禁止联网、下载、读取凭据或真实招聘数据、探测用户锁、访问 OneDrive、启动常驻浏览器或改全局环境。测试会在用户目录创建锁，必须由执行器隔离 HOME、USERPROFILE 和临时目录。不要裸跑测试或复用工作区。

从仓库根执行。证据目录必须是仓库、沙箱及敏感路径外的全新目录，不经软链或 junction。

```sh
node .claude/skills/verify/scripts/verify-offline.mjs check --evidence-dir <new-outside-dir>
node .claude/skills/verify/scripts/verify-offline.mjs --list-steps
```

- `check` 仅在退出码为 0 且 `allChecksPassed: true` 时算全量通过。核对 Node 计数、隔离证据及 WSL 临时目录清理。缺 WSL 要报告阻塞，`node-check` 只代表 Node 子集。只读诊断用 `doctor`。
- `--list-steps` 展示 `run` 的合成流程。按需为两者传相同的 `--with-wsl` 或 `--cycle-guard-fixture <external-file>`。从独立证据目录的 `summary.json` 核对失败、跳过和清理状态。对 dry-run 还要确认 CSV 未变且未创建 runtime 目录。
- 未附带生产扩展。只允许合成 Python 夹具，静态 AST 通过不能证明预算生效。报告实际执行范围、失败和未测项，保留脱敏证据，清理本轮临时进程与目录。

看板交互和形式化验证分别见[看板验收](../verify-recruit-board/SKILL.md)及[状态机](../../../docs/verification/state-machines.md)。
