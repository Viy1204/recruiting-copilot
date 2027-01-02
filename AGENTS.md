# AGENTS.md —— recruiting-copilot 源码/模板仓库

> 你（AI agent，无论是 Claude Code、Codex、workbuddy、qoderwork、MiniMax Code、Z code 还是其他工具）
> 现在打开的是 **recruiting-copilot 源码/模板仓库**，不是用户的招聘工作区。
> 它同时是 Claude Code 插件源、跨 Agent Skill 内容源和工作区脚手架；用户的岗位和候选人数据不得写入本仓库。

## 先判断是使用还是维护

用户说"帮我初始化"、"开始"、"怎么用"、"帮我搭招聘环境"，或任何表达开始意图的话 →
**读取并严格执行 [`skills/recruit-init/SKILL.md`](skills/recruit-init/SKILL.md)**：
检查前置依赖 → 在用户指定的位置创建招聘工作区 → 注册项目级 Skill 入口 → 逐岗梳理要求。

用户要求修改 Skill、修脚本、更新文档、测试或发布本项目 → 这是**仓库维护**，直接在功能分支工作；不要误跑 `recruit-init`，不要创建用户工作区。

初始化完成后，用户的日常招聘工作在**他自己的工作区目录**里进行（那里有自己的 AGENTS.md 做路由），
不再需要回到本仓库。

## 红线（对所有 agent 生效）

- 本仓库是**模板**：不要把用户的岗位数据、候选人信息写进本仓库，全部写进用户自己的工作区。
- 对外不可逆动作（在招聘平台打招呼、点"不合适"、通知候选人、发 offer）默认先经用户确认。
  打招呼的安全规则见 `skills/recruit-daily/SKILL.md`，约面试的确认规则见
  `skills/interview-schedule/SKILL.md`。

## 仓库维护

从仓库根使用[离线验证入口](.claude/skills/verify/SKILL.md)，让测试只在独立 HOME、USERPROFILE 和临时目录中操作合成工作区，禁止探测用户锁、读取真实招聘数据或联网。

```sh
node .claude/skills/verify/scripts/verify-offline.mjs check
```

代码检查与格式化使用 Biome（已在 `lefthook.yml` 的 `pre-commit` 钩子中联动 `scripts/check-repo-guardrails.mjs` 与 `scripts/check-comments.mjs` 自动校验；`verification/formal/coverage.json` 跟踪的文件已排除自动格式化以防触发哈希漂移）：

- `npm run lint`：运行 Biome 静态检查。
- `npm run format`：使用 Biome 自动格式化代码（2 空格缩进）。
- `npm run format:check`：校验格式漂移（不写入文件）。

提交前检查全套结果。只有 Node 和 shell 两部分都通过才可报全量通过，`node-check` 仅是子集。临时例外必须有人工批准、原因和到期日。

改动形式化覆盖的源码时，按[对应子系统](docs/verification/state-machines.md)复核模型、合同和突变，禁止只刷新摘要来消除漂移。

立项、重构或架构分岔前按需读取：[设计原则](docs/engineering/design-principles.md) · [项目目标](docs/engineering/project-goals.md) · [实证前置](docs/engineering/empirical-research.md) · [历史 Eval](docs/engineering/principle-evals.md)。
