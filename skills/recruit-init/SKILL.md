---
name: recruit-init
description: >
  初始化招聘工作区：检查 boss-cli / liepin-cli / lark-cli 前置依赖，创建标准目录骨架
  （CONTEXT.md 事实源 + AGENTS.md 协作约定 + 01-jd~05-onboarding 漏斗目录 + 台账），
  把工作流文档拷进工作区，为 Codex / Claude Code / Qoder 注册项目级 skill，
  然后逐个岗位启动 /recruit-grill 梳理真实岗位要求。
  当用户说"初始化招聘工作区"、"帮我搭招聘环境"、"第一次用这套招聘工具"时使用。
---

# recruit-init —— 初始化招聘工作区

首次使用时跑一次。目标：搭好一个「任何 AI 工具打开都能直接干活」的招聘工作区。

网页开工（默认）：目标工作区实际建立后，按 [`../recruit-board/references/hosts.md`](../recruit-board/references/hosts.md) 统一接入；脚本可用时为 `init` start、保存 run id，按 [`共享进度协议`](../recruit-board/references/progress.md) 补记依赖与建目录的已观测结果，再进入当前真实步骤，尽早确认服务并打开或复用网页，同时交付本轮链接。目录未建立前不 start，不向源码仓库写 runtime；缺脚本或接入失败按共享降级继续初始化，不为看板覆盖旧 skills。

工作区建立后按 [`跨轮事项与重点`](../recruit-board/references/decisions.md) 读取已有未决事项。需要用户决定且暂未处理的问题登记为工作区或岗位事项；普通安装动作不一律变成“待你确认”。初始化已核实的关键结果及时记 `highlight`；新事项和重点按共享契约填写 `context`，整个工作区用 `scope:workspace` 且不附人岗，已确认的单岗用 `scope:role` 和 `role`。`details` 只记适用的核实短文本，最多 8 项，不填虚构人选；旧格式继续可读。结束 run 前写 `summary`，未确认岗位要求保留待办而不宣称梳理完成。

## Step 1 统一前置检查、依赖安装与登录引导

先定位本 `SKILL.md` 所在的目录，优先运行统一 Node CLI `skills/recruit-init/scripts/setup.mjs`（或在仓库根目录运行 `npm run setup`）。它整合了前置检查、CLI 安装/升级、登录引导、工作区建立与 Skill 注册：

```bash
node skills/recruit-init/scripts/setup.mjs --workspace "<workspace>"
```

- 默认安装固定版本 `@viyzhu/boss-cli-fork@0.8.16` 与 `@viyzhu/liepin-cli`（可用 `BOSS_CLI_SOURCE` / `LIEPIN_CLI_SOURCE` 覆盖）；需要同步升级两个 CLI 时加 `--upgrade`。
- 仅诊断环境、不写文件也不安装包时加 `--check-only`（无全局安装权限时优先用 `--check-only --skip-install` 获取诊断）。
- 脚本会检查 Node.js ≥22、本机 Chrome / Edge、`boss-cli` 与 `liepin-cli` 版本及本地登录态，并引导执行 `boss login` / `liepin login`；在 macOS/Linux 上按需幂等修复 npm 全局 `PATH`。
- **可选**：若未检测到 `lark-cli`，明确告知用户"日报将输出本地 Markdown 到 runtime/reports/，约面试提供手动建会清单，邮箱简历需本地提供；寻源、本地简历 review 和台账功能不受影响"，**不要求必须安装**。
- **无论是权限、Node/npm/git 缺失、网络、包安装失败，还是用户此刻无法扫码登录，都不阻塞建工作区**：记下原始错误和待用户处理项，继续后续步骤，不要在同一失败路径上反复重试。
- 如需兼容旧 shell 入口，仍保留 `scripts/install-dependencies.sh` 与 `scripts/register-workspace-skills.sh`。

## Step 2 创建工作区骨架

**先探查，再动手**：问用户工作区放哪（推荐一个独立文件夹，如 `~/recruiting` 或桌面某目录），
看一眼目标位置——如果已存在 `CONTEXT.md` 或台账，说明是已有工作区，进入**修复模式**：
只补缺失的文件和目录，**绝不覆盖**已有的 CONTEXT/台账/JD，逐项报告补了什么。全新目录才走完整创建：

```
<workspace>/
├── AGENTS.md                 ← 从本 skill 的 templates/AGENTS.md 复制
├── CONTEXT.md                ← 从 templates/CONTEXT.md 复制（热态快照，< 16 KB）
├── docs/
│   └── CHANGELOG.md          ← 从 templates/CHANGELOG.md 复制（冷日志，日常不读）
├── skills/                   ← 把模板仓库 skills/ 全部拷入（含 recruit-init 与 references/），
│                                这是所有工具共用的唯一 skill 内容源，工作区从此自足
├── .agents/skills/           ← 指向 skills/ 的项目级链接（Codex / Agent Skills 约定）
├── .claude/skills/           ← 指向 skills/ 的项目级链接（Claude Code）
├── .qoder/skills/            ← 指向 skills/ 的项目级链接（Qoder）
├── 01-jd/
│   ├── _internal/            ← 对内档案（< 20 KB，不外发）
│   │   └── logs/             ← 各岗逐轮寻源冷日志（<slug>-sourcing-log.md）
│   └── _dist/                ← 生成物（PDF/HTML 等）
├── 02-sourcing/
│   ├── dedup-ledger.csv      ← 从 templates/dedup-ledger.csv 复制（只有表头）
│   └── candidate-pool.md     ← 从 templates/candidate-pool.md 复制
├── 03-interview/
├── 04-offer/
├── 05-onboarding/
├── _shared/templates/        ← 复制 jd-internal.md / interview-record.md /
│                                candidate-pool.md / dedup-ledger.csv 四个模板
└── runtime/
    ├── reports/              ← 本地日报与 review 汇总
    ├── resumes/              ← 邮件简历附件与导入去重索引
    └── recruit-board/        ← 看板脚本按需建立；轮次与跨轮事项需要保留和备份
```

要点：
- `AGENTS.md` / `CONTEXT.md` / `docs/CHANGELOG.md` 原样复制模板，**不要现场即兴改写结构**——分区与七列表是后续工作流与校验脚本的接口。
- `skills/` 是唯一内容源；不要向工具目录重复复制 skill，避免后续版本不一致。
- 新建工作区时同时创建 `docs/`、`01-jd/_internal/logs/`、`runtime/reports/` 和 `runtime/resumes/`；修复模式只补缺失文件与目录，不动已有附件或索引。

### 老工作区平滑升级

遇到已有工作区需要补齐 `role_id`、七列表、热态卡片、`docs/CHANGELOG.md` 或解决 `UNMAPPED_LEDGER_STATUS` / `LEGACY_AGENTS_MD` 告警时，**严禁让 AI 手工改写或摘要压缩长版 `CONTEXT.md`**。

- **推荐方式**：在招聘工作台打开引导修复抽屉，直接预览迁移结果、通过下拉框映射未归类台账状态、显式确认后备份并同步 `AGENTS.md`，并在界面内重新校验。
- **命令行方式**（或自动化场景）：
  1. 先预览迁移方案，不改任何文件：`node skills/recruit-board/scripts/workspace.mjs migrate --workspace "<workspace>" --dry-run`
  2. 确认后执行幂等迁移并校验结果：
     `node skills/recruit-board/scripts/workspace.mjs migrate --workspace "<workspace>"`
     `node skills/recruit-board/scripts/workspace.mjs validate --workspace "<workspace>"`
  3. 若需补齐目录与项目级 Skill 入口，运行 `node skills/recruit-init/scripts/setup.mjs --workspace "<workspace>" --skip-install --skip-login`（兼容脚本 `sh skills/recruit-init/scripts/register-workspace-skills.sh <workspace>` 同样可用，均保留已有文件、目录和自定义链接，**绝不覆盖**）。

兼容边界：
- Codex 自动扫描 `.agents/skills/`；Qoder 自动扫描 `.qoder/skills/`；Claude Code 使用 `.claude/skills/`。
- ZCode 直接读取工作区根目录 `AGENTS.md`；如果用户还想在 ZCode 的 Skills 面板看到这些流程，提示其在
  Settings → Skills 中从 Codex 或 Claude Code 来源导入，选择 Symlink 与当前 Project。
- WorkBuddy、MiniMax Code 或其他未提供稳定项目级 skill 目录的工具，统一依靠根目录 `AGENTS.md`
  路由到 `skills/`。不要猜测或创建未经该工具官方文档确认的隐藏目录。
- 新增或修改 skill 后，如当前工具没有立刻显示，刷新技能列表或新开任务；必要时重启工具。

## Step 3 逐岗梳理

问用户当前在招几个岗位、分别叫什么，为其分配稳定的 `role_id`（仅限大写字母、数字与连字符，如 `UE-TA`、`AD-MGR`），并通过 `node skills/recruit-board/scripts/roles.mjs upsert --workspace "<workspace>" --role-id "<ID>" --name "<岗位名>" --priority "常规" --status "待梳理" --reason "初始化登记岗位"` 写入 `CONTEXT.md` 七列表（待梳理阶段先不填 `--jd` / `--internal`，等下面梳理产出落盘后再回填指针），再跑 `node skills/recruit-board/scripts/workspace.mjs validate --workspace "<workspace>"`。

然后**逐个岗位**走 `skills/recruit-grill/SKILL.md` 的流程（一次只梳理一个岗位，梳理完一个再下一个）。
用户如果说"今天先梳理一个，其他改天"，尊重——CONTEXT 里留着"待梳理"状态即可。

## Step 4 收尾

**假设用户不懂技术术语**：解释文件用途时说人话——CONTEXT.md 是"你的招聘标准手册，AI 每次干活前必读"，
台账是"所有候选人的总名单，防止重复联系"，不要说"事实源""幂等"这类词。

汇报三件事：
1. 建了什么（目录树 + 两个核心文件的作用一句话 + 已注册的工具入口）；
2. 还欠什么（未装的 CLI、未登录的账号、未梳理的岗位）；
3. 怎么用：**以后每天打开这个工作区，说"处理今天的招聘"即可**（工作流见 `skills/recruit-daily/SKILL.md`）。
