---
name: recruit-daily
description: >
  每日招聘流水线：把"查 boss+猎聘未读 → 双通道主动寻源 → 硬规则初筛 → 打招呼 → 补台账 → 出日报"
  串成一条流水线。当用户说"处理今天的招聘"、"有没有未处理人选"、"帮我找找 X 岗的人"、
  "给合适的人打招呼"、"出今天的招聘日报"，或在招聘工作区做任何寻源/初筛/建档动作时使用。
---

# recruit-daily —— 每日招聘流水线

每日主力动作：把 Boss 直聘 + 猎聘两个渠道的「查未读 → 主动寻源 → 初筛 → 打招呼 → 建档 → 出日报」串成一条流水线。

网页开工（默认）：确认用户招聘工作区后，按 [`../recruit-board/references/hosts.md`](../recruit-board/references/hosts.md) 统一接入；脚本可用时为 `daily` 先 start、保存 run id 并进入真实步骤，在耗时寻源前确认服务并打开或复用网页，同时交付本轮链接。步骤、降级和记录命令遵循 [`共享进度协议`](../recruit-board/references/progress.md)，按下方完成判据结束各步，跳步写理由，整轮无法继续而等待授权时记 `wait`。

在 unread / screen / greet 等实际步骤中每处理完一人就及时写 `result`，初筛未通过、失败或跳过也写理由，未核实发送不记成功。按 [`跨轮事项与重点`](../recruit-board/references/decisions.md) 开工先读未解决事项和待执行动作；主动任务标 `manual`，定时巡检标 `scheduled`。需要用户拍板时登记独立事项并把返回的 `decisionId` 关联收据；只暂停依赖该决定的动作，其余已授权工作继续。有价值的核实进展立即记 `highlight`；新事项和重点按共享契约写已核实的 `context`，人选使用 `scope:candidate` 与 `candidateId=JSON.stringify([姓名,原岗位])`，岗位／工作区问题分别标 scope，不凭自由文本猜关联。重点的 `details` 只记适用的核实细节，最多 8 项短文本；旧格式仍可读。收尾在结束 run 前写 `summary`，没有变化也明确记录，不能把未记录当成无变化。

普通巡检的执行范围以调度任务原指令为准：只读巡检不会因发现待执行动作获得外发权限。本轮持续打招呼授权不跨轮继承；续办前核对具体授权是否仍有效、动作是否已经完成。用户拍板后更新独立事项，并分别记录标准／台账同步和实际动作结果；不需要重开已经结束的 run。当用户从招聘工作台复制「待执行交接提示词」并粘贴到对话时，按其中列出的工作区与 `decisionId` 读取对应已决定事项并核对授权后继续执行。

**这是编排文档**：CLI 命令细节见 [`references/channels.md`](references/channels.md)，
台账与日报格式见 [`references/ledger-and-report.md`](references/ledger-and-report.md)，
日报卡片推送见 [`references/daily-card.md`](references/daily-card.md)。
本文档只管「顺序、判断、跨渠道协同、安全」。

## 铁律：渐进加载热态事实源，别背冷日志

开工**先读**（都在工作区根下）：
- `CONTEXT.md` —— 热态快照（< 16 KB）：术语、**初筛硬规则**、**七列岗位表与优先级**。
- `AGENTS.md` —— 分工与「不可逆动作等确认」红线。

针对今天要跑的**每一个目标岗位**，单独提取单岗上下文包（不把无关岗位载入当前会话）：

```bash
node skills/recruit-board/scripts/role-context.mjs --workspace "<workspace>" --role "<role_id或岗位名>"
```

若手动读取，只按 `CONTEXT.md` 七列表中的 `对内档案` 路径读取目标岗位的 `01-jd/_internal/<slug>.md`（命脉技能 / 排除信号 / `## 当前搜索词卡片`）。
**日常跑批禁止读取** `docs/CHANGELOG.md`、无关岗位的对内档案，以及 `01-jd/_internal/logs/` 下的逐轮寻源冷日志。`role-context.mjs` 遇到未迁移的长版关键词表时，会自动截取最近 2 轮（`--max-rounds 2`）。

**本文档不写任何硬规则数字**——年龄线、学历线、地点要求全部以 `CONTEXT.md` 为准，避免两处打架。
如果 `CONTEXT.md` 硬规则区还是空的（没跑过岗位梳理），停下来先走 `skills/recruit-grill/SKILL.md`。

## 主流程（按需跳步）

Boss 与猎聘的寻源、查未读和读简历必须通过 `boss` / `liepin` CLI 执行，不得降级为宿主自带浏览器工具（如 Cindy `user-browser`），原因与后台运行规则见 [`references/channels.md`](references/channels.md)。

1. **查未处理**：
   - `boss list --unread`（首屏 40 条，角标 > 0 才有）；若平台未读或新招呼积压超过 40 条，改用 `boss list --all --unread`、`boss list --limit <N> --unread` 或 `boss list --tab 新招呼 --all --unread`（需 `boss-cli` `0.8.12+`）避免漏掉窗口外候选人。
   - `liepin chatlist --json`，过滤 `unread_count` 非 "0"。
   - **有未读**：逐个按 CONTEXT 硬规则判 → 该回复的回复、该要简历的要、
     该排除的**先通过 `ledger.mjs upsert` 记台账等用户确认**（绝不自动点"不合适"）。
   - **没未读**：转主动寻源。

2. **定寻源岗位与优先级**：读 CONTEXT「在招岗位与优先级」（或 `node skills/recruit-board/scripts/roles.mjs list --workspace "<workspace>"`），只对状态为 `在招` 的岗位按优先级分配今天的额度。

3. **双通道 × 双入口寻源**（每个目标岗都跑），命令与坑见 channels.md：
   - **boss**：人才库 `boss search <词> --job <岗> [--exclude-viewed] [--exclude-colleague-exchange]` + 推荐 `boss recommend <岗>`。
     日常主动寻源若本机 `boss-cli` 支持排除参数（`boss help` 含 `--exclude-viewed` / `--exclude-colleague-exchange`），默认加 `--exclude-viewed --exclude-colleague-exchange` 勾选「过滤近14天查看」与「近30天未和同事交换简历」，减少重复触达与同岗多 HR 抢人；若需复查近14天看过的特定人选则按需去掉。
     （`boss positions` 当前读不出职位，别拿它拿岗位槽位——岗位名直接用 CONTEXT 里的。）
   - **猎聘**：`liepin joblist --json` 拿 ejobId → `liepin search "<词>" --city <城市> --json` + `liepin recommend --json`。
   - 搜索词取自 `role-context.mjs` 输出或 `_internal/<slug>.md` 的 `## 当前搜索词卡片` 有效词（旧表自动取最近 2 轮）。
   - **完成判据**：每个目标岗，boss 与猎聘各自的 search + recommend 两入口都跑过——漏一个渠道或入口 = 没做完。
     渠道效果查目标岗热卡「当前搜索词卡片」和寻源冷日志，详见[渠道规则](references/channels.md)。某岗已有明确授权的渠道例外时，按例外执行并在日报注明依据。

4. **硬规则初筛**：严格套 CONTEXT「初筛硬规则」+ 目标岗 `_internal` 的**命脉技能**与**排除信号**。
   判定顺序：硬门槛（年龄/学历/地点）→ 命脉对口 → 排除信号 → 评级（⭐~⭐⭐⭐，命脉强 = ⭐⭐⭐）。

5. **打招呼**（对外不可逆——先读下方安全规则）。打招呼前先运行 `node skills/recruit-board/scripts/ledger.mjs lookup --workspace "<workspace>" --name "<姓名>" [--role "<role_id或岗位名>"]` 查重（自动识别岗位别名、既往状态与备注中的未确认/失败记录），确认未重复触达或未进终态后，再按渠道打。
   - **完成判据**：每个过筛人选都有明确去向：已核实打招呼成功、平台明确失败、结果未确认，或记录了跳过原因（硬规则/已核实联系过/用户未授权）。三种执行结果都要通过 `ledger.mjs upsert` 写进台账备注并逐一回报；没有成功证据的尝试不能计入成功数。

6. **补台账** `02-sourcing/dedup-ledger.csv`（去重键 = 姓名+应聘岗位）。格式与命令见 `references/ledger-and-report.md`。台账是**唯一事实源**。
   - **严禁手拼或手改 CSV 行**，也**严禁在状态列写自由文本原因**。先用 `ledger.mjs lookup` 确认既往记录，再调用确定性 CLI 写入（可用 `ledger.mjs statuses --workspace "<workspace>"` 查看全部标准状态）：
     ```bash
     node skills/recruit-board/scripts/ledger.mjs upsert --workspace "<workspace>" --role "<role_id或岗位名>" --name "<姓名>" --status "<标准状态>" --bg "<现职/背景>" --rating "<评级>" --round "<轮次>" [--resume "<路径>"] [--note "<事实与原因>"] [--dry-run]
     ```
   - `ledger.mjs upsert` 会自动跨别名去重、保留原 `rawRole` 以维持 `candidateId` 稳定，并在命中 `ended`/`joined` 等终态阶段时默认拦截（退出码 `3`，除非显式加 `--force-update`）。
   - **完成判据**：本轮接触过的每个候选人在台账里有且仅有一行；无重复序号；按岗位计数与本轮处理人数对得上。

7. **出日报**：
   - 本机有 `lark-cli` 且已配置 → 飞书云文档；
   - 没有 → 写本地 `runtime/reports/YYYY-MM-DD.md`。
   - 两种载体结构相同，见 ledger-and-report.md。内容**从台账同步**，不另立事实源。
   - **完成判据**：日报含今日概况数字、按岗人选表、待用户确认清单三块，且文档链接/文件路径已回给用户。

8. **推日报卡片（可选补充）**：用户要在 IM 收到提醒时，往飞书推一张互动卡片，正文只放
   「四个数字 + 重点人选 + 待你拍板清单」，长尾折叠，按钮跳第 7 步的文档。骨架、字段坑与发送命令见
   [`references/daily-card.md`](references/daily-card.md)。没 IM 通道 → 跳过，别伪造推送。
   - **完成判据**：卡片过 schema 校验**且**过美观度自查（校验通过≠可发），五层结构齐，
     数字与台账一致，`message_id` 与收件人已回给用户。

9. **回填寻源冷日志与搜索词热卡**：从本轮「初筛通过/强匹配」的真实简历反向提取搜索词。
   - 每次必做：向冷日志 `01-jd/_internal/logs/<slug>-sourcing-log.md` 追加本轮一行记录（日期、轮次、渠道、有效词、无效词、积极信号、拒绝模式）。
   - 按需更新：只有当有效词、已证无效词、积极信号或拒绝模式发生实质变化时，才原地更新 `01-jd/_internal/<slug>.md` 中的 `## 当前搜索词卡片`（保持 `_internal` 文件 < 20 KB）。
   - **完成判据**：今天每个出过「初筛通过」人选的岗位，冷日志都新增了一行；搜索词有变化时热卡已原地更新。

## 打招呼安全规则（对外不可逆，最重要）

- **默认逐个/批量打招呼前必须用户确认**（不群发）。用户在本轮**明确授权**"合适的直接打招呼"
  即视为本轮的持续授权，可直接打，但**逐一回报**打了谁与核验结果；跨轮不自动延续，明天要重新授权。沿用本轮已确认的消耗授权，未覆盖的换卡或重试先问用户。
- **boss 搜索池打招呼没有自动模式**（`--greet auto` 不存在）：只能 `boss search` 之后
  `boss greet --index <序号> --snapshot-ref <引用> --job "<拟联系岗位的唯一关键词>"`（支持快照引用的版本必须原样沿用结果行末尾的 `--snapshot-ref`；`0.8.13` 及以下不带 `--snapshot-ref`）一个一个点，**消耗开聊权益或畅聊卡且不可撤回**。
  `--dry-run` 在 `0.8.13+` 会先检查单在线职位、默认职位记忆或已在沟通按钮等直发风险并零点击阻断，无风险时沿用当前开聊模式并点击联系入口，仍不承诺绝对零消耗；预演同样绑定岗位并核对弹层实际选中职位。
  「联系Ta」只代表开聊入口，不是权益耗尽证明；若点后出现 VIP 推广层、未识别弹层或无确认弹层（`none`，`0.8.13+`），CLI 会停止并输出脱敏诊断，不自动切卡、不自动重试。
  **命脉判断在打之前做完**，用命脉关键词 + `--degree/--exp-range/--status/--exclude-viewed/--exclude-colleague-exchange` 这些筛选参数把池子收窄，再逐个确认。
- **结果核验按 [`references/channels.md`](references/channels.md#boss-开聊结果核验) 执行**。只有找到本次发送的会话或消息证据，且身份、岗位、时间对得上，才能记为「已打招呼」。CLI 提交回执、弹层关闭、`boss list` 暂未查到或总数增加，都不能单独证明成功或失败。
- **未确认与失败也必须落台账并回报**：保持原业务状态，把时间、岗位、脱敏诊断和核验结果写进 `--note`。暂停该目标发送，可继续只读核验；不自动补发，也不改用 `send`、`action` 或切卡绕过。
- **搜索结果要核对岗位**：传 `--job` 核对指定岗位，不传核对「不限职位」；输出头不对就重跑。打招呼前再核对 `目标：#N <姓名>` 与履历上下文。细节见 [`references/channels.md`](references/channels.md)。
- **遇每日沟通额度上限**（付费弹层或 VIP 推广层）：停下问用户，别自己决定花付费权益或重试。
- **遇风控 / 账号异常 / 验证码**：立即停，不硬闯，报告用户。
- **商业敏感信息**（CONTEXT 里标注敏感的内容）**不写进对外话术和日报**；
  对外提及公司/产品名前跟用户核对口径。
- 打招呼是**按职位**的：同一人换岗可重复打；打前用 chatlist 与 `ledger.mjs lookup` 去重，
  别重复骚扰（尤其猎聘对已建会话会重发消息）。台账备注里已有「结果未确认」或「平台明确失败」的，先核实再决定是否重发，不能因状态仍是「初筛通过」就再打。

## 什么时候不用本流程

- 新开岗位 / 改标准 → `skills/recruit-grill/SKILL.md`。
- 本地收到的简历（猎头/内推/直投），或飞书邮箱猎聘/BOSS 简历收取与评估 → `skills/resume-review/SKILL.md`。
- 某岗深度市场盘点 → `skills/market-talent-mapping/SKILL.md`。
- 约面试 / 改期 → `skills/interview-schedule/SKILL.md`（建日程前必经用户确认）。
- 发 offer、谈薪 → 完全等用户明确指令，逐案处理。
