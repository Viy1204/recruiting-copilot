import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { linkDir } from './helpers/symlink.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CANONICAL_LEDGER_STATUSES, LEDGER_COLUMNS, parseCSV } from '../skills/recruit-board/model.mjs';
import { MAX_FILE_BYTES } from '../skills/recruit-board/scripts/reader.mjs';
import {
  importCandidates,
  ledgerCLI,
  listStatuses,
  lookupCandidates,
  serializeCSV,
  upsertCandidate
} from '../skills/recruit-board/scripts/ledger.mjs';

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(new URL('../skills/recruit-board/scripts/ledger.mjs', import.meta.url));

const contextDoc = [
  '# 合成工作区',
  '',
  '## 在招岗位与优先级',
  '| role_id | 岗位 | 优先级 | 状态 |',
  '|---|---|---|---|',
  '| UE-TA | 技术美术TA（UE5） | P0 | 在招 |',
  '| CLIENT-DEV | 客户端程序 | P1 | 在招 |',
  '| ART-LEAD | 主美 | P2 | 暂停 |',
  ''
].join('\n');

const defaultConfig = {
  schemaVersion: 1,
  statusStages: {
    '已放弃-offer后未入职': 'ended',
    '已沟通-待答复': 'talking'
  },
  roleAliases: {
    '旧岗位名': '技术美术TA（UE5）',
    '旧客户端岗': '客户端程序'
  }
};

async function createWorkspace(t, { csvBytes = null, config = defaultConfig, context = contextDoc } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'recruit-ledger-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '02-sourcing'), { recursive: true });
  await writeFile(path.join(root, 'CONTEXT.md'), context, 'utf8');
  if (config !== null) {
    await mkdir(path.join(root, '_shared'), { recursive: true });
    await writeFile(path.join(root, '_shared/recruit-board.config.json'), JSON.stringify(config, null, 2) + '\n', 'utf8');
  }
  const initial = csvBytes ?? Buffer.from(serializeCSV(LEDGER_COLUMNS, [], { bom: true, eol: '\r\n' }), 'utf8');
  await writeFile(path.join(root, '02-sourcing/dedup-ledger.csv'), initial);
  return root;
}

async function runCli(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args], {
      encoding: 'utf8',
      windowsHide: true
    });
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    return {
      exitCode: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? ''
    };
  }
}

test('statuses 返回全部标准状态且无 unclassified 阶段，并合并本地终端映射判断', async t => {
  const root = await createWorkspace(t);
  const result = await listStatuses(root);
  assert.equal(result.statuses.length, CANONICAL_LEDGER_STATUSES.length);
  assert.deepEqual(
    result.statuses.map(item => item.status),
    [...CANONICAL_LEDGER_STATUSES]
  );
  assert.ok(result.statuses.every(item => item.stage !== 'unclassified'));
  assert.equal(result.statuses.find(item => item.status === '已排除').terminal, true);
  assert.equal(result.statuses.find(item => item.status === '已入职').terminal, true);
  assert.equal(result.statuses.find(item => item.status === '已回复').terminal, false);
});

test('upsert 通过 role_id 新增候选人，写入标准岗位名、递增序号、保留 BOM/CRLF、正确转义并创建备份', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [['3', '合成甲', '客户端程序', '5年UE', 'A', '已回复', '20261101boss', '', '初始备注']],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });

  const res = await upsertCandidate({
    workspace: root,
    role: 'UE-TA',
    name: '合成,乙"测试',
    status: '初筛通过',
    bg: '6年TA，擅长Shader,HLSL',
    rating: '⭐⭐⭐',
    round: '20261127boss推荐',
    note: '核心信号："渲染管线"\n待约面'
  });

  assert.equal(res.ok, true);
  assert.equal(res.action, 'insert');
  assert.equal(res.seq, '4');
  assert.equal(res.roleId, 'UE-TA');
  assert.equal(res.canonicalRole, '技术美术TA（UE5）');
  assert.equal(res.rawRole, '技术美术TA（UE5）');
  assert.equal(res.candidateId, JSON.stringify(['合成,乙"测试', '技术美术TA（UE5）']));
  assert.equal(res.totalRows, 2);
  assert.ok(res.backup && res.backup.startsWith('runtime/recruit-board/backups/dedup-ledger-'));

  const backupBytes = await readFile(path.join(root, res.backup));
  assert.deepEqual(backupBytes, Buffer.from(existing, 'utf8'));

  const savedBytes = await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'));
  assert.deepEqual(savedBytes.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  const savedText = savedBytes.toString('utf8');
  assert.ok(savedText.startsWith('\uFEFF序号,姓名,应聘岗位,现职/背景,评级,状态,来源轮次,简历路径,备注\r\n'));

  const parsed = parseCSV(savedText);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[1], [
    '4',
    '合成,乙"测试',
    '技术美术TA（UE5）',
    '6年TA，擅长Shader,HLSL',
    '⭐⭐⭐',
    '初筛通过',
    '20261127boss推荐',
    '',
    '核心信号："渲染管线"\n待约面'
  ]);
});

test('upsert 保留原始无 BOM 与 LF 行尾格式', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [['1', '合成甲', '客户端程序', '3年', 'A', '待初筛', 'test', '', '']],
    { bom: false, eol: '\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });

  await upsertCandidate({
    workspace: root,
    role: 'UE-TA',
    name: '合成乙',
    status: '已打招呼',
    bg: '4年TA'
  });

  const bytes = await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'));
  assert.equal(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false);
  const text = bytes.toString('utf8');
  assert.equal(text.includes('\r\n'), false);
  assert.equal(parseCSV(text).length, 2);
});

test('upsert 拒绝自由文本状态（如 已排除-学历不符）且不修改 CSV 或产生备份', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [['1', '合成甲', '技术美术TA（UE5）', '3年', 'A', '已回复', 'test', '', '原备注']],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });

  await assert.rejects(
    upsertCandidate({
      workspace: root,
      role: 'UE-TA',
      name: '合成甲',
      status: '已排除-学历不符'
    }),
    error => error.code === 'LEDGER_STATUS_INVALID' && error.status === 400
  );

  assert.equal(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'), existing);
  assert.equal((await readdir(root)).includes('runtime'), false);
});

test('跨别名去重：命中旧岗位名行时保留原 rawRole 维持 candidateId，非终态合并备注，终态阻断除非 forceUpdate', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [
      ['1', '合成甲', '旧岗位名', '5年UE', 'A', '已回复', '20261001boss', 'resumes/a.pdf', '初面不错'],
      ['2', '合成乙', '旧岗位名', '4年UE', 'B', '已排除', '20261001boss', '', '年龄不符'],
      ['3', '合成丙', '旧岗位名', '6年UE', 'A', '已放弃-offer后未入职', '20261001boss', '', '薪资未谈拢']
    ],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });

  const updated = await upsertCandidate({
    workspace: root,
    role: 'UE-TA',
    name: '合成甲',
    status: '已约谈',
    note: '约下周二二面'
  });

  assert.equal(updated.action, 'update');
  assert.equal(updated.rawRole, '旧岗位名');
  assert.equal(updated.canonicalRole, '技术美术TA（UE5）');
  assert.equal(updated.candidateId, JSON.stringify(['合成甲', '旧岗位名']));
  assert.equal(updated.row.bg, '5年UE');
  assert.equal(updated.row.rating, 'A');
  assert.equal(updated.row.resume, 'resumes/a.pdf');
  assert.equal(updated.row.note, '初面不错；约下周二二面');

  await assert.rejects(
    upsertCandidate({
      workspace: root,
      role: 'UE-TA',
      name: '合成乙',
      status: '待初筛',
      note: '误捞'
    }),
    error => error.code === 'LEDGER_TERMINAL_BLOCKED' && error.status === 409 && error.exitCode === 3
  );

  await assert.rejects(
    upsertCandidate({
      workspace: root,
      role: 'UE-TA',
      name: '合成丙',
      status: '已约谈'
    }),
    error => error.code === 'LEDGER_TERMINAL_BLOCKED' && error.status === 409 && error.exitCode === 3
  );

  const forced = await upsertCandidate({
    workspace: root,
    role: 'UE-TA',
    name: '合成丙',
    status: '已回复',
    note: '候选人重新联系',
    replaceNote: true,
    forceUpdate: true
  });
  assert.equal(forced.action, 'update');
  assert.equal(forced.rawRole, '旧岗位名');
  assert.equal(forced.status, '已回复');
  assert.equal(forced.row.note, '候选人重新联系');
});

test('dry-run 返回完整预览但不写盘、不建锁、不产生备份', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [['1', '合成甲', '客户端程序', '5年', 'A', '已约谈', '20261001', '', '']],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });

  const preview = await upsertCandidate({
    workspace: root,
    role: 'UE-TA',
    name: '合成甲',
    status: '待初筛',
    bg: '5年TA/客户端',
    dryRun: true
  });

  assert.equal(preview.ok, true);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.action, 'insert');
  assert.equal(preview.seq, '2');
  assert.equal(preview.backup, null);
  assert.equal(preview.otherRoleMatches.length, 1);
  assert.equal(preview.otherRoleMatches[0].canonicalRole, '客户端程序');

  assert.equal(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'), existing);
  assert.equal((await readdir(root)).includes('runtime'), false);
});

test('lookup 支持跨别名、NFKC/大小写模糊查人以及跨岗历史返回', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [
      ['1', 'Alice  Wang', '旧岗位名', '5年TA', 'A', '已约谈', '20261001', '', ''],
      ['2', 'ＡＬＩＣＥ　Ｚｈａｎｇ', '技术美术TA（UE5）', '4年TA', 'B', '待初筛', '20261002', '', ''],
      ['3', 'Alice  Wang', '客户端程序', '5年客户端', 'A', '已排除', '20260901', '', '跨岗已淘汰']
    ],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });

  const byRoleAndName = await lookupCandidates({ workspace: root, role: 'UE-TA', name: ' ａｌｉｃｅ ' });
  assert.equal(byRoleAndName.count, 2);
  assert.equal(byRoleAndName.hasTerminalOrContacted, true);
  assert.deepEqual(
    byRoleAndName.matches.map(m => [m.name, m.rawRole, m.canonicalRole, m.roleId]),
    [
      ['Alice  Wang', '旧岗位名', '技术美术TA（UE5）', 'UE-TA'],
      ['ＡＬＩＣＥ　Ｚｈａｎｇ', '技术美术TA（UE5）', '技术美术TA（UE5）', 'UE-TA']
    ]
  );

  const byNameOnly = await lookupCandidates({ workspace: root, name: 'alice wang' });
  assert.equal(byNameOnly.count, 2);
  assert.equal(byNameOnly.hasTerminalOrContacted, true);

  const upsertPreview = await upsertCandidate({
    workspace: root,
    role: 'UE-TA',
    name: 'Alice  Wang',
    status: '面试中',
    dryRun: true
  });
  assert.equal(upsertPreview.action, 'update');
  assert.equal(upsertPreview.otherRoleMatches.length, 1);
  assert.equal(upsertPreview.otherRoleMatches[0].canonicalRole, '客户端程序');
  assert.equal(upsertPreview.otherRoleMatches[0].terminal, true);
});

test('CLI 进程调用覆盖退出码 0 / 1 / 2 / 3，且 stderr 绝不泄漏工作区绝对路径', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [
      ['1', '合成重复', '旧岗位名', '5年', 'A', '已回复', 'r1', '', ''],
      ['2', '合成重复', '技术美术TA（UE5）', '5年', 'A', '待初筛', 'r2', '', ''],
      ['3', '合成终态', '旧岗位名', '5年', 'A', '已排除', 'r3', '', '硬条件不符']
    ],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });

  const okStatuses = await runCli(['statuses', '--workspace', root]);
  assert.equal(okStatuses.exitCode, 0);
  assert.equal(JSON.parse(okStatuses.stdout).statuses.length, CANONICAL_LEDGER_STATUSES.length);

  const okInsert = await runCli([
    'upsert', '--workspace', root, '--role-id', 'CLIENT-DEV',
    '--name', '合成新客', '--status', '待初筛', '--bg', '4年C++', '--dry-run'
  ]);
  assert.equal(okInsert.exitCode, 0);
  assert.equal(JSON.parse(okInsert.stdout).canonicalRole, '客户端程序');

  const badRole = await runCli([
    'upsert', '--workspace', root, '--role', 'NO-SUCH-ROLE',
    '--name', '合成新客', '--status', '待初筛', '--bg', '4年'
  ]);
  assert.equal(badRole.exitCode, 1);
  const badRoleErr = JSON.parse(badRole.stderr);
  assert.equal(badRoleErr.error.code, 'LEDGER_ROLE_UNKNOWN');
  assert.equal(badRole.stderr.includes(root), false);

  const missingWs = await runCli(['statuses', '--workspace', path.join(root, 'does-not-exist')]);
  assert.equal(missingWs.exitCode, 1);
  assert.equal(missingWs.stderr.includes(root), false);

  const dupErr = await runCli([
    'upsert', '--workspace', root, '--role-id', 'UE-TA',
    '--name', '合成重复', '--status', '已约谈'
  ]);
  assert.equal(dupErr.exitCode, 2);
  assert.equal(JSON.parse(dupErr.stderr).error.code, 'LEDGER_DUPLICATE_EXISTS');
  assert.equal(dupErr.stderr.includes(root), false);

  const termErr = await runCli([
    'upsert', '--workspace', root, '--role-id', 'UE-TA',
    '--name', '合成终态', '--status', '已约谈'
  ]);
  assert.equal(termErr.exitCode, 3);
  assert.equal(JSON.parse(termErr.stderr).error.code, 'LEDGER_TERMINAL_BLOCKED');
  assert.equal(termErr.stderr.includes(root), false);
});

test('存在写入锁时返回 LEDGER_LOCKED (409) 且不破坏台账', async t => {
  const root = await createWorkspace(t);
  const rolesDir = path.join(root, 'runtime/recruit-board/roles');
  await mkdir(rolesDir, { recursive: true });
  const lockHandle = await open(path.join(rolesDir, 'ledger.lock'), 'wx');
  await lockHandle.close();

  await assert.rejects(
    ledgerCLI(['upsert', '--workspace', root, '--role', 'UE-TA', '--name', '合成甲', '--status', '待初筛', '--bg', '3年']),
    error => error.code === 'LEDGER_LOCKED' && error.status === 409
  );
});

test('符号链接跨工作区保护：拒绝 symlink/junction 读写', async t => {
  const outside = await mkdtemp(path.join(tmpdir(), 'recruit-ledger-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, 'dedup-ledger.csv'), serializeCSV(LEDGER_COLUMNS, []), 'utf8');
  await writeFile(path.join(outside, 'CONTEXT.md'), contextDoc, 'utf8');

  const root = await createWorkspace(t);
  await rm(path.join(root, '02-sourcing'), { recursive: true });
  await linkDir(outside, path.join(root, '02-sourcing'));

  await assert.rejects(
    lookupCandidates({ workspace: root, name: '甲' }),
    error => error.code === 'WORKSPACE_PATH_UNSAFE'
  );
  await assert.rejects(
    upsertCandidate({ workspace: root, role: 'UE-TA', name: '甲', status: '待初筛', bg: '3年' }),
    error => error.code === 'WORKSPACE_PATH_UNSAFE'
  );

  const root2 = await createWorkspace(t);
  await mkdir(path.join(root2, 'runtime/recruit-board'), { recursive: true });
  await linkDir(outside, path.join(root2, 'runtime/recruit-board/backups'));
  await assert.rejects(
    upsertCandidate({ workspace: root2, role: 'UE-TA', name: '甲', status: '待初筛', bg: '3年' }),
    error => error.code === 'WORKSPACE_PATH_UNSAFE'
  );
});

test('未映射的历史自由文本终态（如 已排除-学院硬卡、初筛不合适-异地）仍触发终态兜底拦截', async t => {
  const csvBytes = Buffer.from(
    serializeCSV(LEDGER_COLUMNS, [
      ['1', '合成旧排', '技术美术TA（UE5）', '某厂', '⭐', '已排除-学院硬卡', 'R1', '', '旧记录'],
      ['2', '合成旧拒', '技术美术TA（UE5）', '某厂', '⭐', '初筛不合适-异地', 'R2', '', '旧记录']
    ]),
    'utf8'
  );
  const root = await createWorkspace(t, { csvBytes });

  const found = await lookupCandidates({ workspace: root, name: '合成旧' });
  assert.equal(found.count, 2);
  assert.equal(found.hasTerminalOrContacted, true);
  assert.ok(found.matches.every(m => m.stage === 'unclassified' && m.terminal === true));

  for (const name of ['合成旧排', '合成旧拒']) {
    await assert.rejects(
      upsertCandidate({ workspace: root, role: 'UE-TA', name, status: '已打招呼' }),
      error => error.code === 'LEDGER_TERMINAL_BLOCKED' && error.exitCode === 3
    );
  }

  const forced = await upsertCandidate({
    workspace: root,
    role: 'UE-TA',
    name: '合成旧排',
    status: '观望',
    forceUpdate: true
  });
  assert.equal(forced.action, 'update');
  assert.equal(forced.status, '观望');
  assert.equal(forced.previousStatus, '已排除-学院硬卡');
});

test('import 自动识别英文表头并在 dry-run 模式下预览且零写盘', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [['2', '合成已有', '客户端程序', '5年C++', 'A', '已回复', '20261001', '', '原备注']],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });
  const extDir = await mkdtemp(path.join(tmpdir(), 'recruit-import-csv-'));
  t.after(() => rm(extDir, { recursive: true, force: true }));
  const csvPath = path.join(extDir, 'ats-export.csv');
  await writeFile(
    csvPath,
    '\uFEFFName,Role,Status,Background,Rating,Source,Notes,ExtraCol\r\n'
    + 'Alice Wang,UE-TA,初筛通过,"6年UE5, Shader",⭐⭐⭐,ats-2026,"擅长渲染\r\n待约面",ignored\r\n'
    + 'Bob Li,旧客户端岗,已沟通-待答复,4年Unity,A,ats-2026,可转UE,ignored\r\n',
    'utf8'
  );

  const preview = await importCandidates({ workspace: root, file: csvPath, dryRun: true });
  assert.equal(preview.ok, true);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.committed, false);
  assert.equal(preview.backup, null);
  assert.deepEqual(preview.totals, { total: 2, inserted: 2, updated: 0, skipped: 0, blocked: 0, errors: 0 });
  assert.equal(preview.columnMapping.name, 'Name');
  assert.equal(preview.columnMapping.role, 'Role');
  assert.equal(preview.columnMapping.status, 'Status');
  assert.equal(preview.columnMapping.bg, 'Background');
  assert.equal(preview.columnMapping.rating, 'Rating');
  assert.equal(preview.columnMapping.round, 'Source');
  assert.equal(preview.columnMapping.note, 'Notes');
  assert.deepEqual(preview.unmappedHeaders, ['ExtraCol']);
  assert.deepEqual(preview.rows.map(r => [r.line, r.action, r.seq, r.canonicalRole, r.status]), [
    [2, 'insert', '3', '技术美术TA（UE5）', '初筛通过'],
    [4, 'insert', '4', '客户端程序', '已沟通-待答复']
  ]);

  assert.equal(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'), existing);
  assert.equal((await readdir(root)).includes('runtime'), false);
});

test('import 支持 JSON 与 source=target 的 --map、部分映射混合自动识别、默认岗位与默认状态', async t => {
  const root = await createWorkspace(t);
  const extDir = await mkdtemp(path.join(tmpdir(), 'recruit-import-map-'));
  t.after(() => rm(extDir, { recursive: true, force: true }));

  const csv1 = path.join(extDir, 'custom-json.csv');
  await writeFile(
    csv1,
    '候选人名,目标职位,备注信息\n合成甲,UE-TA,来自猎头\n合成乙,,使用默认岗\n',
    'utf8'
  );
  const res1 = await importCandidates({
    workspace: root,
    file: csv1,
    map: '{"候选人名":"name","目标职位":"role","备注信息":"备注"}',
    defaultRole: 'CLIENT-DEV',
    defaultStatus: '待初筛'
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.committed, true);
  assert.deepEqual(res1.totals, { total: 2, inserted: 2, updated: 0, skipped: 0, blocked: 0, errors: 0 });

  const csv2 = path.join(extDir, 'custom-pairs.csv');
  await writeFile(
    csv2,
    'Full_Candidate,Stage_Col,Background\n合成丙,已约谈,7年TA\n',
    'utf8'
  );
  const res2 = await ledgerCLI([
    'import', '--workspace', root, '--file', csv2,
    '--map', 'Full_Candidate=name,Stage_Col=status',
    '--default-role-id', 'UE-TA'
  ]);
  assert.equal(res2.ok, true);
  assert.equal(res2.columnMapping.bg, 'Background');
  assert.deepEqual(res2.totals, { total: 1, inserted: 1, updated: 0, skipped: 0, blocked: 0, errors: 0 });

  const parsed = parseCSV(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'));
  assert.deepEqual(parsed.map(r => [r[0], r[1], r[2], r[3], r[5], r[8]]), [
    ['1', '合成甲', '技术美术TA（UE5）', '', '待初筛', '来自猎头'],
    ['2', '合成乙', '客户端程序', '', '待初筛', '使用默认岗'],
    ['3', '合成丙', '技术美术TA（UE5）', '7年TA', '已约谈', '']
  ]);
});

test('import 终态保护默认阻止覆盖（含自定义终态与历史终态），--force-update 可覆盖并保留原 rawRole', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [
      ['1', '合成拒', '旧岗位名', '5年UE', 'B', '已排除', 'R1', '', '原淘汰'],
      ['2', '合成入职', '客户端程序', '6年C++', 'A', '已入职', 'R1', '', '已入职'],
      ['3', '合成弃', '旧岗位名', '4年UE', 'B', '已放弃-offer后未入职', 'R1', '', '薪资'],
      ['4', '合成活', '旧岗位名', '5年UE', 'A', '已回复', 'R1', '', '活跃中']
    ],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });
  const extDir = await mkdtemp(path.join(tmpdir(), 'recruit-import-term-'));
  t.after(() => rm(extDir, { recursive: true, force: true }));
  const csvPath = path.join(extDir, 'reimport.csv');
  await writeFile(
    csvPath,
    'Name,Role,Status,Notes\n'
    + '合成拒,UE-TA,待初筛,再次导入\n'
    + '合成入职,CLIENT-DEV,待初筛,再次导入\n'
    + '合成弃,UE-TA,待初筛,再次导入\n'
    + '合成活,UE-TA,已约谈,推进一面\n',
    'utf8'
  );

  const blockedRes = await importCandidates({
    workspace: root,
    file: csvPath,
    onDuplicate: 'update'
  });
  assert.equal(blockedRes.ok, true);
  assert.equal(blockedRes.committed, true);
  assert.deepEqual(blockedRes.totals, { total: 4, inserted: 0, updated: 1, skipped: 0, blocked: 3, errors: 0 });
  assert.deepEqual(
    blockedRes.rows.filter(r => r.action === 'blocked').map(r => [r.line, r.name, r.code]),
    [
      [2, '合成拒', 'LEDGER_TERMINAL_BLOCKED'],
      [3, '合成入职', 'LEDGER_TERMINAL_BLOCKED'],
      [4, '合成弃', 'LEDGER_TERMINAL_BLOCKED']
    ]
  );

  const afterBlocked = parseCSV(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'));
  assert.equal(afterBlocked[0][5], '已排除');
  assert.equal(afterBlocked[1][5], '已入职');
  assert.equal(afterBlocked[2][5], '已放弃-offer后未入职');
  assert.equal(afterBlocked[3][2], '旧岗位名');
  assert.equal(afterBlocked[3][5], '已约谈');
  assert.equal(afterBlocked[3][8], '活跃中；推进一面');

  const forcedRes = await importCandidates({
    workspace: root,
    file: csvPath,
    onDuplicate: 'update',
    forceUpdate: true
  });
  assert.equal(forcedRes.ok, true);
  assert.deepEqual(forcedRes.totals, { total: 4, inserted: 0, updated: 4, skipped: 0, blocked: 0, errors: 0 });
  const afterForced = parseCSV(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'));
  assert.equal(afterForced[0][2], '旧岗位名');
  assert.equal(afterForced[0][5], '待初筛');
  assert.equal(afterForced[1][5], '待初筛');
  assert.equal(afterForced[2][5], '待初筛');
});

test('import 重复策略 skip / update / error 覆盖文件内重复与台账重复，error 模式零写盘', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [['1', '合成旧人', '客户端程序', '5年', 'A', '已回复', 'R1', '', '旧备注']],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });
  const extDir = await mkdtemp(path.join(tmpdir(), 'recruit-import-dup-'));
  t.after(() => rm(extDir, { recursive: true, force: true }));
  const csvPath = path.join(extDir, 'dups.csv');
  await writeFile(
    csvPath,
    'Name,Role,Status,Background,Notes\n'
    + '合成旧人,CLIENT-DEV,已约谈,5年更新,新备注\n'
    + '合成新人,UE-TA,待初筛,3年UE,第一条\n'
    + '合成新人,技术美术TA（UE5）,已回复,,第二条\n',
    'utf8'
  );

  const errRes = await importCandidates({ workspace: root, file: csvPath, onDuplicate: 'error' });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.committed, false);
  assert.equal(errRes.backup, null);
  assert.deepEqual(errRes.totals, { total: 3, inserted: 1, updated: 0, skipped: 0, blocked: 0, errors: 2 });
  assert.equal(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'), existing);

  const skipRes = await importCandidates({ workspace: root, file: csvPath, onDuplicate: 'skip' });
  assert.equal(skipRes.ok, true);
  assert.equal(skipRes.committed, true);
  assert.deepEqual(skipRes.totals, { total: 3, inserted: 1, updated: 0, skipped: 2, blocked: 0, errors: 0 });
  const afterSkip = parseCSV(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'));
  assert.equal(afterSkip.length, 2);
  assert.equal(afterSkip[0][5], '已回复');
  assert.equal(afterSkip[1][5], '待初筛');

  const root2 = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });
  const updRes = await importCandidates({ workspace: root2, file: csvPath, onDuplicate: 'update' });
  assert.equal(updRes.ok, true);
  assert.equal(updRes.committed, true);
  assert.deepEqual(updRes.totals, { total: 3, inserted: 1, updated: 2, skipped: 0, blocked: 0, errors: 0 });
  const afterUpd = parseCSV(await readFile(path.join(root2, '02-sourcing/dedup-ledger.csv'), 'utf8'));
  assert.equal(afterUpd.length, 2);
  assert.equal(afterUpd[0][5], '已约谈');
  assert.equal(afterUpd[0][8], '旧备注；新备注');
  assert.equal(afterUpd[1][3], '3年UE');
  assert.equal(afterUpd[1][5], '已回复');
  assert.equal(afterUpd[1][8], '第一条；第二条');
});

test('import 批量 200 行单次原子写入且仅产生一份备份，并记录非法行源行号诊断', async t => {
  const existing = serializeCSV(
    LEDGER_COLUMNS,
    [['10', '合成基线', '客户端程序', '5年', 'A', '已回复', 'R0', '', '']],
    { bom: true, eol: '\r\n' }
  );
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });
  const extDir = await mkdtemp(path.join(tmpdir(), 'recruit-import-bulk-'));
  t.after(() => rm(extDir, { recursive: true, force: true }));
  const csvPath = path.join(extDir, 'bulk-200.csv');

  const lines = ['Name,Role,Status,Background'];
  for (let i = 1; i <= 200; i++) {
    lines.push(`候选人${i},UE-TA,待初筛,背景${i}`);
  }
  lines.push(',UE-TA,待初筛,缺姓名');
  lines.push('未知岗人选,NO-ROLE,待初筛,背景');
  lines.push('未知状态人选,UE-TA,非法自由状态,背景');
  await writeFile(csvPath, `${lines.join('\n')}\n`, 'utf8');

  const res = await importCandidates({ workspace: root, file: csvPath });
  assert.equal(res.ok, true);
  assert.equal(res.committed, true);
  assert.deepEqual(res.totals, { total: 203, inserted: 200, updated: 0, skipped: 0, blocked: 0, errors: 3 });
  assert.deepEqual(
    res.rows.filter(r => r.action === 'error').map(r => [r.line, r.code]),
    [
      [202, 'ROW_NAME_MISSING'],
      [203, 'LEDGER_ROLE_UNKNOWN'],
      [204, 'LEDGER_STATUS_INVALID']
    ]
  );

  const backups = await readdir(path.join(root, 'runtime/recruit-board/backups'));
  assert.equal(backups.length, 1);
  const parsed = parseCSV(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'));
  assert.equal(parsed.length, 201);
  assert.equal(parsed[1][0], '11');
  assert.equal(parsed[200][0], '210');
});

test('import 拒绝超大文件、二进制文件与无效编码，且 CLI 子进程脱敏路径并遵守退出码', async t => {
  const existing = serializeCSV(LEDGER_COLUMNS, [], { bom: true, eol: '\r\n' });
  const root = await createWorkspace(t, { csvBytes: Buffer.from(existing, 'utf8') });
  const extDir = await mkdtemp(path.join(tmpdir(), 'recruit-import-guard-'));
  t.after(() => rm(extDir, { recursive: true, force: true }));

  const binaryPath = path.join(extDir, 'binary.csv');
  await writeFile(binaryPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]));
  await assert.rejects(
    importCandidates({ workspace: root, file: binaryPath }),
    error => error.code === 'LEDGER_ENCODING_INVALID' && error.status === 422
  );

  const bigPath = path.join(extDir, 'too-large.csv');
  await writeFile(bigPath, Buffer.alloc(MAX_FILE_BYTES + 16, 0x61));
  await assert.rejects(
    importCandidates({ workspace: root, file: bigPath }),
    error => error.code === 'LEDGER_FILE_TOO_LARGE' && error.status === 422
  );

  const cliBin = await runCli(['import', '--workspace', root, '--file', binaryPath]);
  assert.equal(cliBin.exitCode, 1);
  assert.equal(JSON.parse(cliBin.stderr).error.code, 'LEDGER_ENCODING_INVALID');
  assert.equal(cliBin.stderr.includes(root), false);
  assert.equal(cliBin.stderr.includes(binaryPath), false);

  const dupCsv = path.join(extDir, 'cli-dup.csv');
  await writeFile(dupCsv, 'Name,Role,Status\n甲,UE-TA,待初筛\n甲,UE-TA,已回复\n', 'utf8');

  const cliDry = await runCli(['import', '--workspace', root, '--file', dupCsv, '--on-duplicate', 'error', '--dry-run']);
  assert.equal(cliDry.exitCode, 0);
  assert.equal(JSON.parse(cliDry.stdout).totals.errors, 1);
  assert.equal((await readdir(root)).includes('runtime'), false);

  const cliErr = await runCli(['import', '--workspace', root, '--file', dupCsv, '--on-duplicate', 'error']);
  assert.equal(cliErr.exitCode, 2);
  assert.equal(JSON.parse(cliErr.stdout).ok, false);
  assert.equal(JSON.parse(cliErr.stdout).committed, false);
  assert.equal(JSON.parse(cliErr.stdout).backup, null);

  assert.equal(await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'), 'utf8'), existing);
  const rbEntries = await readdir(path.join(root, 'runtime/recruit-board'));
  assert.equal(rbEntries.includes('backups'), false);
});
