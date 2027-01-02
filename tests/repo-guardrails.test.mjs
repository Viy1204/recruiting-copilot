import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { linkDir } from './helpers/symlink.mjs';
import { checkRepoGuardrails } from '../scripts/check-repo-guardrails.mjs';
import { scanJsComments } from '../scripts/check-comments.mjs';
import { evaluateNodeCheckOutput } from '../.claude/skills/verify/scripts/verify-offline.mjs';

async function makeFixtureRepo(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'rc-guardrails-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'tests/helpers'), { recursive: true });
  await mkdir(path.join(root, 'skills/recruit-board/scripts'), {
    recursive: true,
  });
  await mkdir(path.join(root, 'docs/adr'), { recursive: true });
  await mkdir(path.join(root, 'verification/formal'), { recursive: true });
  await writeFile(
    path.join(root, 'README.md'),
    '# Repo\n\nSee [ADR](docs/adr/0001-init.md).\n',
    'utf8',
  );
  await writeFile(
    path.join(root, 'docs/adr/0001-init.md'),
    '# ADR 0001\n',
    'utf8',
  );
  return root;
}

test('当前仓库通过全部确定性防呆检查', () => {
  const result = checkRepoGuardrails();
  assert.equal(
    result.ok,
    true,
    `Expected zero guardrail violations, got:\n${result.violations.map((v) => `[${v.rule}] ${v.file}:${v.line}: ${v.message}`).join('\n')}`,
  );
});

test('反例 1（PR #81 #1）：测试文件直接调用 symlink 在 Windows 易 EPERM，防呆检查必须拦截并指明 helpers/symlink.mjs', async (t) => {
  const root = await makeFixtureRepo(t);
  await writeFile(
    path.join(root, 'tests/recruit-board-listings-cli.test.mjs'),
    "import { symlink } from 'node:fs/promises';\nawait symlink('/tmp/a', '/tmp/b');\n",
    'utf8',
  );
  const result = checkRepoGuardrails(root);
  assert.equal(result.ok, false);
  const hit = result.violations.find(
    (v) => v.rule === 'no-raw-symlink-in-tests',
  );
  assert.ok(hit);
  assert.match(hit.message, /helpers\/symlink\.mjs/);
});

test('反例 2（PR #81 #2/#3）：新脚本手写 lstat/readFile/TextDecoder 必须被拦截并指明 workspace-io.mjs', async (t) => {
  const root = await makeFixtureRepo(t);
  await writeFile(
    path.join(root, 'skills/recruit-board/scripts/listings.mjs'),
    "import { lstat, readFile } from 'node:fs/promises';\nconst text = new TextDecoder('utf-8').decode(await readFile('x'));\n",
    'utf8',
  );
  const result = checkRepoGuardrails(root);
  assert.equal(result.ok, false);
  const hits = result.violations.filter(
    (v) => v.rule === 'no-adhoc-workspace-io',
  );
  assert.equal(hits.length, 2);
  assert.match(hits[0].message, /workspace-io\.mjs/);
});

test('反例 3（PR #75/#77）：新建未登记锁文件（如 context-hygiene.lock）必须被拦截', async (t) => {
  const root = await makeFixtureRepo(t);
  await writeFile(
    path.join(root, 'skills/recruit-board/scripts/hygiene.mjs'),
    "const lockFile = path.join(dir, 'context-hygiene.lock');\n",
    'utf8',
  );
  const result = checkRepoGuardrails(root);
  assert.equal(result.ok, false);
  const hit = result.violations.find((v) => v.rule === 'no-rogue-lock-files');
  assert.ok(hit);
  assert.match(hit.message, /withWorkspaceLock/);
});

test('反例 4（PR #75/#79/#80）：重复手写岗位表解析器或引入已否决的 _shared/roles.json 必须被拦截', async (t) => {
  const root = await makeFixtureRepo(t);
  await writeFile(
    path.join(root, 'skills/recruit-board/scripts/screen-gate.mjs'),
    "const heading = '在招岗位与优先级';\nconst cols = ['岗位', '优先级', '状态'];\nconst p = '_shared/roles.json';\n",
    'utf8',
  );
  const result = checkRepoGuardrails(root);
  assert.equal(result.ok, false);
  assert.ok(
    result.violations.some(
      (v) =>
        v.rule === 'no-duplicate-role-table-parser' &&
        /model\.mjs/.test(v.message),
    ),
  );
  assert.ok(
    result.violations.some(
      (v) => v.rule === 'no-rejected-dual-source' && /ADR 0007/.test(v.message),
    ),
  );
});

test('反例 5（PR #75/#79）：ADR 重号或跳号必须被拦截', async (t) => {
  const root = await makeFixtureRepo(t);
  await writeFile(
    path.join(root, 'docs/adr/0001-duplicate.md'),
    '# dup\n',
    'utf8',
  );
  await writeFile(path.join(root, 'docs/adr/0003-gap.md'), '# gap\n', 'utf8');
  const result = checkRepoGuardrails(root);
  assert.equal(result.ok, false);
  const adrViolations = result.violations.filter(
    (v) => v.rule === 'adr-sequence-valid',
  );
  assert.ok(
    adrViolations.some((v) => /Duplicate ADR number 0001/.test(v.message)),
  );
  assert.ok(
    adrViolations.some((v) => /expected 0002 before 0003/.test(v.message)),
  );
});

test('反例 6（AGENTS.md 红线 #1）：用户工作区文件落入模板仓库根目录必须被拦截', async (t) => {
  const root = await makeFixtureRepo(t);
  await writeFile(
    path.join(root, 'CONTEXT.md'),
    '# leaked workspace\n',
    'utf8',
  );
  const result = checkRepoGuardrails(root);
  assert.equal(result.ok, false);
  assert.ok(
    result.violations.some(
      (v) => v.rule === 'template-repo-clean-root' && v.file === 'CONTEXT.md',
    ),
  );
});

test('反例 7（PR #64）：文档中失效的相对 Markdown 链接必须被拦截', async (t) => {
  const root = await makeFixtureRepo(t);
  await writeFile(
    path.join(root, 'README.md'),
    '# Repo\n\nSee [Broken](docs/missing-guide.md).\n',
    'utf8',
  );
  const result = checkRepoGuardrails(root);
  assert.equal(result.ok, false);
  assert.ok(
    result.violations.some(
      (v) =>
        v.rule === 'markdown-local-links-exist' &&
        v.message.includes('docs/missing-guide.md'),
    ),
  );
});

test('反例 8（PR #76/#80）：形式化验证受控源码改动但未同步验证基线时，无需 Java 即可提前报漂移', async (t) => {
  const root = await makeFixtureRepo(t);
  await writeFile(
    path.join(root, 'skills/recruit-board/model.mjs'),
    'export const v = 2;\n',
    'utf8',
  );
  const staleHash = createHash('sha256')
    .update('export const v = 1;\n')
    .digest('hex');
  await writeFile(
    path.join(root, 'verification/formal/coverage.json'),
    JSON.stringify({ subsystems: { roles: 'coverage-roles.json' } }),
    'utf8',
  );
  await writeFile(
    path.join(root, 'verification/formal/coverage-roles.json'),
    JSON.stringify({
      sources: [{ path: 'skills/recruit-board/model.mjs', sha256: staleHash }],
    }),
    'utf8',
  );
  const result = checkRepoGuardrails(root);
  assert.equal(result.ok, false);
  const hit = result.violations.find(
    (v) => v.rule === 'formal-coverage-sha256-sync',
  );
  assert.ok(hit);
  assert.match(hit.message, /verify-recruit-roles\/SKILL\.md/);
});

test('行内例外必须携带原因、未过期日期与人类审批人，过期或格式残缺时自动失败', async (t) => {
  const root = await makeFixtureRepo(t);
  const file = path.join(root, 'skills/recruit-board/scripts/temp.mjs');

  await writeFile(
    file,
    "const lockFile = 'temp.lock'; // guardrail-allow: no-rogue-lock-files | reason: migration bridge | expires: 2027-01-01 | approved: @Viy1204\n",
    'utf8',
  );
  assert.equal(checkRepoGuardrails(root, { today: '2026-11-27' }).ok, true);

  const expired = checkRepoGuardrails(root, { today: '2027-01-02' });
  assert.equal(expired.ok, false);
  assert.ok(
    expired.violations.some((v) => v.rule === 'guardrail-exception-expired'),
  );

  await writeFile(
    file,
    "const lockFile = 'temp.lock'; // guardrail-allow: no-rogue-lock-files\n",
    'utf8',
  );
  const malformed = checkRepoGuardrails(root, { today: '2026-11-27' });
  assert.equal(malformed.ok, false);
  assert.ok(
    malformed.violations.some(
      (v) => v.rule === 'guardrail-exception-malformed',
    ),
  );
});

async function put(root, file, text) {
  const full = path.join(root, file);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, text);
}

function assertRules(root, ...rules) {
  const { violations } = checkRepoGuardrails(root);
  assert.deepEqual(
    [...new Set(violations.map((v) => v.rule))].sort(),
    rules.sort(),
    JSON.stringify(violations),
  );
}

test('跨行导入、命名空间调用及嵌套脚本不能绕过共享 I/O，注释和其他对象不误伤', async (t) => {
  const root = await makeFixtureRepo(t);
  const file = 'skills/recruit-board/scripts/nested/actions.mjs';
  await put(
    root,
    file,
    "import { open } from 'node:fs/promises';\n// new TextDecoder()\nother.readFile();",
  );
  assertRules(root);
  for (const bad of [
    "import{readFile}from 'node:fs/promises';",
    "const { readFile: read } = require('node:fs');",
    "import file, * as disk from 'node:fs';\nawait disk.promises.readFile(file);",
    "import {\n readFile as read\n} from 'node:fs/promises';",
    "import * as disk from 'node:fs';\nawait disk.promises.realpath(file);",
    "import disk from 'fs/promises';\nawait disk['lstat'](file);",
    "import { promises as disk } from 'node:fs';\nawait disk.readFile(file);",
    "import fs from 'node:fs';\nfs.readFileSync(file);",
    "const disk = await import('node:fs/promises');\nawait disk.readFile(file);",
  ]) {
    await put(root, file, bad);
    assertRules(root, 'no-adhoc-workspace-io');
  }
  await put(root, file, '');
  await put(
    root,
    'tests/nested.mjs',
    "import {\n symlink as makeLink\n} from 'node:fs/promises';",
  );
  assertRules(root, 'no-raw-symlink-in-tests');
});

test('拒绝动态私锁与工作区路径逃逸，保留已注册锁', async (t) => {
  const root = await makeFixtureRepo(t);
  const file = 'skills/recruit-board/scripts/sample.mjs';
  await put(
    root,
    file,
    "const name = WORKSPACE_LOCK_FILES.ledger; const path = 'ledger.lock';",
  );
  assertRules(root);
  for (const bad of [
    "const name = id + '.lock';",
    'const file = `locks/${id}.lock`;',
    "const name = '私有.lock';",
  ]) {
    await put(root, file, bad);
    assertRules(root, 'no-rogue-lock-files');
  }
  await put(
    root,
    file,
    "const escaped = path.resolve(\n root,\n '../secret');",
  );
  assertRules(root, 'workspace-path-isolation');
  await put(root, file, "const escaped = path.join(root, '..', 'secret');");
  assertRules(root, 'workspace-path-isolation');
  await put(root, file, "const ok = path.join(root, 'runtime', 'test');");
  await put(root, 'README.md', '[escape](../outside.md)');
  assertRules(root, 'repo-path-isolation');
  const outside = await makeFixtureRepo(t);
  await linkDir(outside, path.join(root, 'linked'));
  await put(root, 'README.md', '[escape](linked/README.md)');
  assertRules(root, 'repo-path-isolation');
  await put(root, 'README.md', '[ok](docs/adr/0001-init.md)');
  await put(
    root,
    'verification/formal/coverage.json',
    JSON.stringify({ subsystems: { demo: '../../outside.json' } }),
  );
  assertRules(root, 'repo-path-isolation');
});

test('宿主入口只接受精确相对链接，检查 Git 索引、命令别名、未知项与实体副本', async (t) => {
  const root = await makeFixtureRepo(t);
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  git('init', '-q');
  const skill = 'market-talent-mapping';
  const command = 'commands/recruit-mapping.md';
  const text =
    '读取 `$' + '{CLAUDE_PLUGIN_ROOT}/skills/' + skill + '/SKILL.md`';
  await put(root, 'skills/' + skill + '/SKILL.md', '# test');
  await put(root, command, text);
  const target = '../../skills/' + skill;
  const id = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: root,
    input: target,
    encoding: 'utf8',
  }).trim();
  const index = (file, mode, hash = id) =>
    git('update-index', '--add', '--cacheinfo', mode + ',' + hash + ',' + file);
  for (const host of ['.agents', '.claude', '.qoder']) {
    const file = host + '/skills/' + skill;
    await put(root, file, target);
    index(file, '120000');
  }
  assertRules(root);
  const thinEntry = '.agents/skills/verify/SKILL.md';
  await put(root, thinEntry, '# duplicate');
  assertRules(root, 'host-skill-parity');
  await put(
    root,
    thinEntry,
    '[verify](../../../.claude/skills/verify/SKILL.md)',
  );
  assertRules(root);
  const file = '.agents/skills/' + skill;
  index(file, '100644');
  assertRules(root, 'host-skill-parity');
  index(file, '120000', git('hash-object', '-w', 'README.md'));
  assertRules(root, 'host-skill-parity');
  index(file, '120000');
  await put(root, 'commands/' + skill + '.md', text);
  assertRules(root, 'host-skill-parity');
  await rm(path.join(root, 'commands/' + skill + '.md'));
  await put(root, command, text.replace(skill, 'other'));
  assertRules(root, 'host-skill-parity');
  await put(root, command, text);
  await put(root, '.claude/skills/unlisted', target);
  assertRules(root, 'host-skill-parity');
  await rm(path.join(root, '.claude/skills/unlisted'));
  await put(root, file, '../../skills/other');
  assertRules(root, 'host-skill-parity');
  await rm(path.join(root, file));
  await put(root, file + '/SKILL.md', '# test');
  assertRules(root, 'host-skill-parity');
});

test('形式化入口必须绑定真实子系统、合同与导出符号，不手抄行号或提交', async (t) => {
  const root = await makeFixtureRepo(t);
  const src = 'skills/recruit-board/model.mjs';
  const code =
    'export async function load() {}\n// export function phantom() {}';
  await put(root, src, code);
  const area = {
    contract: 'demo.test.mjs',
    sources: [
      { path: src, sha256: createHash('sha256').update(code).digest('hex') },
    ],
  };
  await put(
    root,
    'verification/formal/coverage.json',
    JSON.stringify({ subsystems: { demo: area } }),
  );
  await put(root, 'verification/formal/demo.test.mjs', 'export {};');
  const page = '.claude/skills/verify-recruit-demo/SKILL.md';
  const valid =
    '`verification/formal/coverage.json` → `subsystems.demo` → `contract`\n入口 `' +
    src +
    '#load`\nnode scripts/verify-state-machines.mjs demo --mutations';
  await put(root, page, valid);
  assertRules(root);
  for (const bad of [
    valid.replace('subsystems.demo', 'subsystems.other'),
    valid.replace('#load', '#phantom'),
    valid.replace('demo --', 'other --'),
    valid + '\n同步基线 `' + 'a'.repeat(40) + '`',
    valid + '\n`model.mjs` 第 42 行',
    valid + '\n`model.mjs:42`',
    valid + '\n`load`（123）',
    valid.replace('`contract`', '`noContract`'),
  ]) {
    await put(root, page, bad);
    assertRules(root, 'formal-skill-contract');
  }
  await put(root, page, valid);
  await put(
    root,
    'docs/verification/state-machines.md',
    'syncCommit: abcdef123456',
  );
  assertRules(root, 'formal-skill-contract');
  await put(root, 'docs/verification/state-machines.md', '历史记录请查归档');
  await put(root, 'verification/formal/other.test.mjs', 'export {};');
  await put(
    root,
    'verification/formal/coverage.json',
    JSON.stringify({
      subsystems: { demo: { ...area, contract: 'other.test.mjs' } },
    }),
  );
  assertRules(root, 'formal-skill-contract');
  await put(
    root,
    'verification/formal/coverage.json',
    JSON.stringify({ subsystems: { demo: area } }),
  );
  await rm(path.join(root, 'verification/formal/demo.test.mjs'));
  assertRules(root, 'formal-skill-contract');
});

test('搜寻指引必须绑定快照和岗位，保留猎聘限额与渠道结论落点', async (t) => {
  const root = await makeFixtureRepo(t);
  const safe =
    '`boss greet --index <序号> --snapshot-ref <引用> --job <岗位>`\n`boss preview --index <序号> --snapshot-ref <引用>`\n猎聘简历达到每日简历浏览上限立即停手';
  for (const skill of ['recruit-daily', 'market-talent-mapping']) {
    const file = 'skills/' + skill + '/SKILL.md';
    await put(root, file, safe);
    assertRules(root);
    for (const bad of [
      safe.replace('--snapshot-ref <引用> ', ''),
      safe.replace(' --job <岗位>', ''),
      safe.replace(
        'preview --index <序号> --snapshot-ref <引用>',
        'preview --index <序号>',
      ),
      safe.replace('--snapshot-ref <引用>', '--snapshot-ref'),
      '猎聘简历无明确限次',
      '`liepin resume <rid>`（无查看限）',
      '猎聘简历不限次',
      '猎聘无查看上限',
      '猎聘简历查看不限',
      '猎聘可无限查看简历',
      '`boss preview <姓名>`（须先重载该岗搜索）',
      '`boss preview <姓名>`（须先在搜索/推荐页加载列表）',
      '搜索池 `boss greet --snapshot-ref ref --job role`',
      '搜索池 `boss preview <姓名>`',
      '`boss greet --job x --index 1`，另见 `--snapshot-ref`',
    ]) {
      await put(root, file, bad);
      assertRules(root, 'search-safety-contract');
    }
    await put(root, file, safe);
  }
  const file = 'skills/recruit-daily/references/channels.md';
  await put(
    root,
    file,
    '每轮进冷日志，有效结论进目标岗热卡，明确授权才改生效标准。',
  );
  assertRules(root);
  await put(root, file, '渠道结论沉淀在已对齐决策或岗位表备注');
  assertRules(root, 'channel-history-destination');
  await put(root, file, '热卡、冷日志、明确授权');
  await put(
    root,
    'skills/recruit-daily/SKILL.md',
    'CONTEXT 里若已沉淀"某岗某渠道无效"的结论，可按结论跳过。',
  );
  assertRules(root, 'channel-history-destination');
});

test('离线计划由执行器生成，指令只引用入口，不能列旧步骤或裸跑', async (t) => {
  const root = await makeFixtureRepo(t);
  const guide = '.claude/skills/verify/SKILL.md';
  const runner = '.claude/skills/verify/scripts/verify-offline.mjs';
  const valid =
    'node ' +
    runner +
    ' --list-steps\nnode ' +
    runner +
    ' check\nnode-check 子集不可报全量';
  await put(root, guide, valid);
  await put(root, 'AGENTS.md', 'node ' + runner + ' check');
  assertRules(root);
  for (const bad of [
    valid + '\n04a-neg-invalid-status',
    valid + '\n9 fault-injection negatives',
    valid.replace('--list-steps', '--steps'),
    valid.replace('node-check 子集不可报全量', 'node-check 通过即为全量通过'),
    valid + '\nnpm run check',
  ]) {
    await put(root, guide, bad);
    assertRules(root, 'offline-verification-guide');
  }
  await put(root, guide, valid);
  await put(root, 'AGENTS.md', 'node scripts/check-all.mjs --skip-shell');
  assertRules(root, 'offline-verification-guide');
  const list = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [runner, '--list-steps', ...args], {
        encoding: 'utf8',
      }),
    );
  const plan = list();
  assert.ok(plan.includes('04j-neg-wsl-evaluator-guards'));
  assert.equal(plan.length, new Set(plan).size);
  assert.ok(!plan.includes('06-wsl-shell-tests'));
  assert.deepEqual(list('--with-wsl'), [
    ...plan,
    '06-wsl-shell-tests',
    '06b-wsl-working-tree-fault-proof',
  ]);
  assert.ok(
    list('--cycle-guard-fixture', 'synthetic.py').includes(
      '05-cycle-guard-fixture',
    ),
  );
});

test('看板验收说明强制步骤顺序、前置条件与索引双向覆盖', async (t) => {
  const root = await makeFixtureRepo(t);
  const dir = '.claude/skills/verify-recruit-board/features/';
  const page = dir + 'sample.md';
  const valid =
    '# Title\n\nIntro\n## Sub-features\n- A\n## How to get to it (user POV)\nOpen\n## Driving it with control-board.mjs\nPreconditions:\n- Ready\n- **Read.** result\n## Gotchas\nStop';
  await put(root, dir + 'README.md', '[sample](./sample.md)');
  await put(root, page, valid);
  assertRules(root);
  for (const bad of [
    valid.replace('Preconditions:', ''),
    valid.replace('## Gotchas', '## Other'),
    valid.replace('**Read.**', ''),
  ]) {
    await put(root, page, bad);
    assertRules(root, 'board-verification-map');
  }
  await put(root, page, valid);
  await put(root, dir + 'README.md', '# Unlisted');
  assertRules(root, 'board-verification-map');
});

test('隔离验证不探测调用者的锁，且拒绝未隔离的主目录和缺少隔离证据的子集', async (t) => {
  const root = await makeFixtureRepo(t);
  const headers = [
    '2/5 unit, CLI, UI, and sync tests',
    '3/5 rounds web behavior tests',
    '4/5 deploy UI tests',
  ];
  const log =
    'PASS: repo guardrails (0 violations)\nPASS: comment ratchet (62/62 comments, 142 lines, 115 files)\n' +
    headers
      .map(
        (name) =>
          '==> ' +
          name +
          '\n# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0\n',
      )
      .join('');
  const missing = evaluateNodeCheckOutput({
    exitCode: 0,
    stdout: log.replace(/^PASS: comment ratchet.*$/m, ''),
  });
  assert.equal(missing.commentRatchetOk, false);
  assert.equal(missing.ok, false);
  const probe = `
    import { promises } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import os from 'node:os';
    import path from 'node:path';
    const caller = path.join(os.homedir(), '.recruit-browser');
    const original = promises.lstat;
    let probes = 0;
    promises.lstat = (...args) => {
      if (String(args[0]).startsWith(caller)) probes++;
      return original(...args);
    };
    syncBuiltinESMExports();
    const { runIsolatedNodeCheck } = await import('./.claude/skills/verify/scripts/verify-offline.mjs');
    const result = await runIsolatedNodeCheck(process.argv[1]);
    console.log(JSON.stringify({ probes, result }));
  `;
  const child = `
    import assert from 'node:assert/strict';
    import os from 'node:os';
    import { mkdirSync } from 'node:fs';
    import path from 'node:path';
    assert.equal(process.env.HOME, process.env.USERPROFILE);
    assert.equal(os.homedir(), process.env.HOME);
    assert.equal(path.dirname(os.homedir()), path.dirname(os.tmpdir()));
    console.log(${JSON.stringify(log)});
  `;
  for (const createLockDir of [true, false]) {
    await put(
      root,
      'scripts/check-all.mjs',
      child +
        (createLockDir
          ? "mkdirSync(path.join(os.homedir(), '.recruit-browser'));"
          : ''),
    );
    const { probes, result } = JSON.parse(
      execFileSync(
        process.execPath,
        ['--input-type=module', '-e', probe, root],
        { encoding: 'utf8', windowsHide: true },
      ),
    );
    assert.equal(probes, 0);
    assert.equal(result.ok, createLockDir);
    assert.equal(result.allChecksPassed, false);
    assert.equal(
      result.isolationProof.fakeBusyDirCreatedInSandbox,
      createLockDir,
    );
  }
});

test('健康检查示例与台账序号口径拒绝旧版本', async (t) => {
  const root = await makeFixtureRepo(t);
  const hosts = 'skills/recruit-board/references/hosts.md';
  const ledger = 'skills/recruit-daily/references/ledger-and-report.md';
  const sample =
    '```json\n{"event":"ready","service":"recruiting-board"}\n```\n```json\n{"service":"recruiting-board","capabilities":["snapshot","web-decisions"]}\n```';
  await put(root, hosts, sample);
  await put(root, ledger, '- **序号**：取有效序号的最大值加 1。');
  assertRules(root);
  await put(root, hosts, sample.replace(',"web-decisions"', ''));
  assertRules(root, 'board-health-example');
  await put(root, hosts, sample);
  await put(root, ledger, '- **序号**：自动接末行递增。');
  assertRules(root, 'ledger-sequence-guide');
});

const scanComments = (root) =>
  spawnSync(process.execPath, ['scripts/check-comments.mjs', root], {
    encoding: 'utf8',
    windowsHide: true,
  });

test('注释棘轮放行机器指令、URL、正则、嵌套模板和 shell 文本', async (t) => {
  const root = await makeFixtureRepo(t);
  await put(
    root,
    'cli.mjs',
    [
      '#!/usr/bin/env node',
      '// SPDX-License-Identifier: MIT',
      '/* c8 ignore next */',
      'const endpoint = "https://example.invalid/a/*b*/";',
      "const escaped = 'it\\'s // still a string';",
      'const url = /https?:\\/\\/[^/]+[/*]/g;',
      'const result = `// ${`/* ${url.test(endpoint)} */`}`;',
      'if (result) /[/*]/.test(result);',
    ].join('\n'),
  );
  await put(
    root,
    'sample.ts',
    '// @ts-check\ntype URLString = "https://a.invalid";',
  );
  await put(
    root,
    'sample.sh',
    '#!/bin/sh\necho "# ok"\ncat <<\'EOF\'\n# example\nEOF\n',
  );
  await put(
    root,
    'sample.css',
    'a { content: "/*text*/"; background: url(https://example.invalid/x); }',
  );
  await put(root, '.audit/out.js', '// ignored');
  await put(root, 'node_modules/out.js', '// ignored');
  const result = scanComments(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PASS: comment ratchet/);
});

test('注释棘轮在总量未满时也拒绝一条新废话和模板插值中的真实注释', async (t) => {
  const root = await makeFixtureRepo(t);
  await put(root, 'nested/sample.mjs', 'const a = 1; // 设置 a 为 1\n');
  const single = scanComments(root);
  assert.equal(single.status, 1);
  assert.match(
    single.stderr,
    /\[comment-ratchet\] nested\/sample\.mjs:1: unapproved comment/,
  );
  await put(
    root,
    'nested/sample.mjs',
    'const n = 4 / 2;\nconst s = `https://x/${n /* real */}`;',
  );
  await put(root, 'sheet.css', 'a { color: red; } /* new */');
  await put(root, 'run.sh', 'echo "$#" # new');
  await put(root, 'example.ts', 'const s: string = "https://x"; // new');
  const multiple = scanComments(root);
  assert.equal(multiple.status, 1);
  for (const location of [
    'sample.mjs:2',
    'sheet.css:1',
    'run.sh:1',
    'example.ts:1',
  ]) {
    assert.ok(multiple.stderr.includes(location), multiple.stderr);
  }
});

test('机器指令也受总量上限约束，版权头除外', async (t) => {
  const root = await makeFixtureRepo(t);
  const header = '/**\n * Copyright 2026 Example\n */\n';
  const line = 'const unused = /* @__PURE__ */ f();\n';
  const sample = (n) =>
    header +
    Array.from({ length: n }, (_, i) => line.replace('unused', 'v' + i)).join(
      '',
    );
  await put(root, 'generated.js', sample(62));
  assert.equal(scanComments(root).status, 0);
  await put(root, 'generated.js', sample(63));
  const over = scanComments(root);
  assert.equal(over.status, 1);
  assert.match(over.stderr, /63 comments exceed limit 62/);
});

test('JS 词法扫描精确定位 shebang、嵌套插值和除法后的注释', () => {
  const text = [
    '#!/usr/bin/env node',
    "const s = 'a\\\n//b';",
    'const r = /[/][/*]\\\\\\//g;',
    'if (a(b)) /[/*]/.test(s); while (n) /[//]/.test(s);',
    'for (; n;) /[/*]/.test(s); with (o) /[//]/.test(s);',
    'const t = `// ${`/* ${({n: 1}).n /* real */} */`}`;',
    'const d = a! / 2 / 3; // divide',
    'x = x++ / 2; a.if(x) / 2; /* end */',
  ].join('\r\n');
  const expected = [
    '#!/usr/bin/env node',
    '/* real */',
    '// divide',
    '/* end */',
  ];
  assert.deepEqual(
    scanJsComments(text),
    expected.map((raw) => {
      const start = text.indexOf(raw);
      return { start, end: start + raw.length };
    }),
  );
});

test('标准 Node 直接扫描 TS 和 CJS，跳过指定 vendor 目录且仍检查同名目录', async (t) => {
  const root = await makeFixtureRepo(t);
  await put(
    root,
    'sample.ts',
    '@sealed class Box { value!: number }\nconst half = a! / 2;',
  );
  await put(root, 'sample.cjs', 'with (o) /[/*]/.test(value);');
  await put(
    root,
    'skills/recruit-board/public/vendor/nested/lib.js',
    '// third party',
  );
  const result = scanComments(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^PASS: comment ratchet \(0\//);
  await put(root, 'vendor/ours.js', '// unapproved');
  assert.match(
    scanComments(root).stderr,
    /vendor\/ours\.js:1: unapproved comment/,
  );
});

test('shell 区分算术、here-string、两类 heredoc 与命令分隔后的注释', async (t) => {
  const root = await makeFixtureRepo(t);
  const valid = [
    'echo $((1 << 2))',
    '((n = (n + 1) << 2))',
    'cat <<< hello',
    'cat <<-EOF',
    '\t# fixture',
    '\tEOF',
    'cat <<MY-EOF',
    '# fixture',
    'MY-EOF',
    'echo "$#" foo#bar ${arg#prefix} \\#escaped',
  ];
  await put(root, 'shell.sh', valid.join('\n'));
  const result = scanComments(root);
  assert.equal(result.status, 0, result.stderr);
  const bad = ['echo ok;', '(echo ok)', 'echo ok|', 'echo ok&', '('].map(
    (s) => s + '# unapproved',
  );
  await put(root, 'shell.sh', [...valid, ...bad].join('\n'));
  const resultBad = scanComments(root);
  assert.equal(resultBad.status, 1);
  for (const i of bad.keys())
    assert.ok(
      resultBad.stderr.includes('shell.sh:' + (valid.length + i + 1) + ':'),
      resultBad.stderr,
    );
});

test('YAML 在块标量内保留标题，未加引号的撇号不吞掉注释', async (t) => {
  const root = await makeFixtureRepo(t);
  const lines = [
    "name: user's guide",
    'literal: |',
    '  # 标题',
    'folded: >-',
    '',
    '  # 标题',
    "list: [\"a # b\", 'it''s # ok']",
    "nested: {key: 'quoted # hash'}",
    '- "# item"',
  ];
  await put(root, 'config.yml', lines.join('\n'));
  const result = scanComments(root);
  assert.equal(result.status, 0, result.stderr);
  await put(
    root,
    'config.yml',
    "name: user's guide # bad\ntext: |\n  # literal\n# bad\nlist:\n  - note: >2-\n      # literal\n    # bad",
  );
  const bad = scanComments(root);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /config\.yml:1:/);
  assert.match(bad.stderr, /config\.yml:4:/);
  assert.match(bad.stderr, /config\.yml:8:/);
  assert.doesNotMatch(bad.stderr, /config\.yml:3:/);
  assert.doesNotMatch(bad.stderr, /config\.yml:7:/);
});

test('HTML 属性、正文和内联脚本与样式各自识别引号和注释', async (t) => {
  const root = await makeFixtureRepo(t);
  const html = [
    '<div title="> <!-- text -->">ok</div>',
    '<script>const u = "https://a/*b*/";</script>',
    '<style>a{content:"/* text */";background:url("x)y")}</style>',
  ];
  await put(root, 'index.html', html.join('\n'));
  await put(root, 'sheet.css', "a{background:url(foo'bar)}");
  const result = scanComments(root);
  assert.equal(result.status, 0, result.stderr);
  await put(
    root,
    'index.html',
    [
      ...html,
      '<p>He said "hi</p><!-- bad -->',
      '<script type="module">let a; // bad\n</script>',
      '<STYLE>/* bad */</STYLE>',
    ].join('\n'),
  );
  await put(root, 'sheet.css', "a{background:url(foo'bar)} /* bad */");
  const bad = scanComments(root);
  assert.equal(bad.status, 1);
  for (const location of [
    'index.html:4',
    'index.html:5',
    'index.html:7',
    'sheet.css:1',
  ]) {
    assert.ok(bad.stderr.includes(location + ':'), bad.stderr);
  }
});

test('版权只在文件头豁免，类型块拒绝自由散文，批准格式与仓库规则一致', async (t) => {
  const root = await makeFixtureRepo(t);
  const file = 'types.mjs';
  const header = [
    '#!/usr/bin/env node',
    '// Copyright: Example',
    '/* SPDX-License-Identifier: MIT */',
    '/** @license MIT */',
    '/**',
    ' * @template T',
    ' * @param {T} input',
    ' *   continuation',
    ' * @returns {T}',
    ' */',
    '// guardrail-allow: test-2|reason: fixture |expires: 2099-12-31| approved: @test',
    'const example = input => input;',
  ];
  await put(root, file, header.join('\n'));
  const result = scanComments(root);
  assert.equal(result.status, 0, result.stderr);
  const invalid = [
    '// Copyright: unapproved',
    '/* @license MIT */',
    '// SPDX-License-Identifier: MIT',
    '/** prose\n * @param {string} name\n */',
    '/** @param {string} name\n * prose\n * @return {number}\n */',
    '/**\n  @param {string} name\n  prose\n */',
    '/** @ts-check\n * prose\n */',
    '// guardrail-allow: test-2|reason: fixture |expires: 2099-12-31',
  ];
  await put(root, file, [...header, ...invalid].join('\n'));
  const bad = scanComments(root);
  assert.equal(bad.status, 1);
  assert.equal(
    bad.stderr.match(/unapproved comment/g)?.length,
    invalid.length,
    bad.stderr,
  );
});

test('验收服务拒绝终止或超时时保留清理凭据', async (t) => {
  const root = await makeFixtureRepo(t);
  const file = path.join(root, 'state.json');
  const logFile = path.join(root, 'server.log');
  const state = JSON.stringify({ pid: 123, logFile });
  await writeFile(file, state);
  await writeFile(logFile, 'preserve');
  for (const denied of [true, false]) {
    const probe = `
      let now = 0;
      Date.now = () => now += 4000;
      process.kill = (pid, signal) => {
        if (signal !== 0 && ${denied}) throw Object.assign(new Error('denied'), { code: 'EPERM' });
        return true;
      };
      process.argv = ['node', 'control-board', 'cleanup', '--state', process.argv[1]];
      await import('./.claude/skills/verify-recruit-board/scripts/control-board.mjs');
    `;
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', probe, file],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, denied ? /denied/ : /server did not stop/);
    assert.equal(await readFile(file, 'utf8'), state);
    assert.equal(await readFile(logFile, 'utf8'), 'preserve');
  }
});
