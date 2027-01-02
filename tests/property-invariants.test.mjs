import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  LEDGER_COLUMNS,
  parseCSV,
  readRoleTable,
} from '../skills/recruit-board/model.mjs';
import {
  inspectContextHygiene,
  validateWorkspace,
} from '../skills/recruit-board/scripts/workspace.mjs';
import {
  serializeCSV,
  upsertCandidate,
} from '../skills/recruit-board/scripts/ledger.mjs';
import { inspectRelativePath } from '../skills/recruit-board/scripts/workspace-io.mjs';
import {
  readRoleInfo,
  setRoleStatus,
} from '../skills/recruit-board/scripts/roles.mjs';
import { applyDecision } from '../skills/recruit-board/decisions-domain.mjs';

function picker(seed) {
  return (...items) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return items[Math.floor((seed / 2 ** 32) * items.length)];
  };
}

const roles = [
  '## 在招岗位与优先级',
  '| role_id | 岗位 | 优先级 | 状态 |',
  '|---|---|---|---|',
  '| AA | 样例甲 | P0 | 在招 |',
  '| BB | 样例乙 | P1 | 暂停 |',
];

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'rc-properties-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'CONTEXT.md'), roles.join('\n'));
  return root;
}

test('分节 UTF-8 字节严格按原文分割，围栏内标题和告警均无效', () => {
  const pick = picker(0x82d2a26);
  const eol = () => pick('\n', '\r\n');
  for (let i = 0; i < 80; i++) {
    const preface =
      i < 2 ? '' : pick('', '序🙂' + eol(), '# 引言' + eol() + eol());
    const count = i < 2 ? 0 : pick(1, 2, 3, 4);
    const warnings = [];
    let line = preface.split('\n').length;
    const chunks = Array.from({ length: count }, (_, j) => {
      const fence = pick('~~~', '```', '````');
      const content = [
        '## 节' + j,
        pick('', '🧪', '汉字', 'aé'),
        fence + 'md',
        '## 以本节为准',
        fence,
        '以本节为准',
      ];
      warnings.push(line + content.length - 1);
      line += content.length;
      return content
        .map(
          (s, k) =>
            s +
            (j < count - 1 || k < content.length - 1 ? eol() : pick('', eol())),
        )
        .join('');
    });
    const text = preface + chunks.join('');
    const result = inspectContextHygiene((i % 2 ? '\uFEFF' : '') + text);
    const total = Buffer.byteLength(text);
    assert.deepEqual(
      result.sections.map(({ title, bytes, sharePct }) => ({
        title,
        bytes,
        sharePct,
      })),
      chunks.map((chunk, j) => {
        const bytes = Buffer.byteLength(chunk);
        return {
          title: '节' + j,
          bytes,
          sharePct: Math.round((bytes / total) * 1000) / 10,
        };
      }),
      'sample ' + i,
    );
    assert.equal(
      result.sections.reduce(
        (sum, s) => sum + s.bytes,
        Buffer.byteLength(preface),
      ),
      total,
    );
    assert.deepEqual(result.overrideLines, warnings);
  }
});

test('validate 按磁盘字节计入 BOM，分节除去 BOM，并保持只读', async (t) => {
  const workspace = await fixture(t);
  const file = path.join(workspace, 'CONTEXT.md');
  const first = roles.join('\r\n') + '\r\n';
  const second = '## 规则\n以本节为准';
  const bytes = Buffer.from('\uFEFF' + first + second);
  await writeFile(file, bytes);
  const { stats, warnings } = await validateWorkspace(workspace);
  assert.equal(stats.contextBytes, bytes.length);
  assert.deepEqual(
    stats.contextSections.map((s) => s.bytes),
    [Buffer.byteLength(first), Buffer.byteLength(second)],
  );
  assert.deepEqual(
    warnings.find((w) => w.code === 'OVERRIDE_LAYER_STACK').lines,
    [7],
  );
  assert.deepEqual(await readFile(file), bytes);
  assert.deepEqual(await readdir(workspace), ['CONTEXT.md']);
});

test('九列 CSV 在引号、换行、逗号和 Unicode 混排时逐格往返', () => {
  const pick = picker(0xb1537d8);
  for (let i = 0; i < 64; i++) {
    const row = Array.from(
      { length: 9 },
      (_, j) => j + pick('', '"', ',中', '🧪\r\n', 'x\n"y",'),
    );
    const options = { bom: !!(i & 1), eol: i & 2 ? '\n' : '\r\n' };
    const text = serializeCSV(LEDGER_COLUMNS, [row], options);
    assert.equal(text.startsWith('\uFEFF'), options.bom);
    assert.ok(text.endsWith(options.eol));
    assert.deepEqual(parseCSV(text), [row]);
  }
});

test('只按有效最大序号分配，原人岗与其他同名记录不变，终态拒写', async (t) => {
  const workspace = await fixture(t);
  await mkdir(path.join(workspace, '02-sourcing'));
  const file = path.join(workspace, '02-sourcing/dedup-ledger.csv');
  const pick = picker(0x281eb89);
  for (let i = 0; i < 12; i++) {
    const max = pick(7, 37, 123, 800);
    const seq = pick('999x', '1250.4', '9007199254740992', '1e9', '-25');
    const rows = [
      [String(max), '同名', '样例乙', '保持', '', '待初筛', '', '', '原行'],
      [seq, '合成', '样例甲', 'x', '', '待初筛', '', '', ''],
      [
        '2',
        '同名',
        'AA',
        '旧背景',
        '',
        pick('已入职', '已拒', '已归档-测试'),
        '',
        '',
        '原注',
      ],
    ];
    const options = { bom: !!(i & 1), eol: i & 2 ? '\n' : '\r\n' };
    const initial = serializeCSV(LEDGER_COLUMNS, rows, options);
    await writeFile(file, initial);
    const input = {
      workspace,
      role: '样例甲',
      name: '同名',
      status: '初筛通过',
    };
    await assert.rejects(upsertCandidate(input), {
      code: 'LEDGER_TERMINAL_BLOCKED',
    });
    assert.equal(await readFile(file, 'utf8'), initial);
    const insert = { ...input, name: '新增', bg: '合成,"\n🧪' };
    const preview = await upsertCandidate({ ...insert, dryRun: true });
    assert.equal(preview.seq, String(max + 1), 'invalid sequence ' + seq);
    assert.equal(await readFile(file, 'utf8'), initial);
    const added = await upsertCandidate(insert);
    assert.equal(added.seq, preview.seq);
    await upsertCandidate({ ...input, forceUpdate: true });
    rows[2][5] = input.status;
    rows.push([
      String(max + 1),
      insert.name,
      input.role,
      insert.bg,
      '',
      input.status,
      '',
      '',
      '',
    ]);
    assert.equal(
      await readFile(file, 'utf8'),
      serializeCSV(LEDGER_COLUMNS, rows, options),
    );
  }
  const exhausted = serializeCSV(LEDGER_COLUMNS, [
    [
      String(Number.MAX_SAFE_INTEGER),
      '合成',
      'AA',
      '',
      '',
      '待初筛',
      '',
      '',
      '',
    ],
  ]);
  await writeFile(file, exhausted);
  await assert.rejects(
    upsertCandidate({
      workspace,
      role: 'AA',
      name: '新增',
      bg: '测试',
      status: '待初筛',
    }),
    { code: 'LEDGER_SEQUENCE_EXHAUSTED' },
  );
  assert.equal(await readFile(file, 'utf8'), exhausted);
});

test('越界与跨平台绝对路径在读取前被拒绝', async (t) => {
  const workspace = await fixture(t);
  const pick = picker(0x181f983);
  for (let i = 0; i < 40; i++) {
    const prefix = pick(
      '../',
      'x/../../',
      'C:/',
      'C:',
      '/',
      '\\\\server\\share\\',
    );
    const result = await inspectRelativePath(
      workspace,
      prefix + 'fixture-' + i,
    );
    assert.equal(result.status, 'unsafe');
    assert.equal(result.code, 'PATH_TRAVERSAL');
  }
});

test('岗位表断行不丢行，状态写入只改目标，旧版本与非法状态零脏写', async (t) => {
  const workspace = await fixture(t);
  const file = path.join(workspace, 'CONTEXT.md');
  const pick = picker(0x82d2a26);
  for (let i = 0; i < 10; i++) {
    const eol = pick('\r\n', '\n');
    const lines = [...roles];
    lines.splice(4, 0, pick('', '   '));
    const text = pick('', '\uFEFF') + lines.join(eol);
    await writeFile(file, text);
    assert.deepEqual(
      readRoleTable(text).rows.map((row) => row.roleId),
      ['AA', 'BB'],
    );
    const { contextRevision: revision } = await readRoleInfo(workspace);
    const status = pick('已关闭', '待核', '已下架', '在招');
    const input = { workspace, revision, role: pick('BB', '样例乙'), status };
    const saved = await setRoleStatus(input);
    const expected = text.replace('暂停', status);
    assert.equal(await readFile(file, 'utf8'), expected);
    assert.equal(
      (await setRoleStatus({ ...input, revision: saved.contextRevision }))
        .changed,
      false,
    );
    await assert.rejects(setRoleStatus({ ...input, status: '暂停' }), {
      code: 'CONTEXT_CONFLICT',
    });
    await assert.rejects(
      setRoleStatus({
        ...input,
        revision: saved.contextRevision,
        status: '非法',
      }),
      { code: 'ROLE_INPUT_INVALID' },
    );
    assert.equal(await readFile(file, 'utf8'), expected);
  }
});

test('事项重放只返回回执，旧版本、请求冲突及未核实动作不可覆盖当前决定', () => {
  const pick = picker(0xada520e);
  const now = '2026-01-01T00:00:00.000Z';
  for (let i = 0; i < 48; i++) {
    const scope = 'scope-' + i;
    const register = {
      requestId: 'r',
      expectedRevision: 0,
      title: '合成',
      source: { runId: 'test' },
      identity: { subjectKey: 'fixture-' + i, questionKey: 'q', scope },
    };
    const { item: open } = applyDecision(null, 'register', register, now);
    const id = open.id;
    const decide = {
      id,
      requestId: 'd',
      expectedRevision: 1,
      decision: { text: '合成决定', scope },
      actions: [
        { id: 'a', label: '合成动作', kind: pick('external', 'other', 'sync') },
      ],
    };
    const { item: decided } = applyDecision(open, 'decide', decide, now);
    const status = pick('running', 'uncertain');
    const action = {
      id,
      requestId: 'a',
      expectedRevision: 2,
      actionId: 'a',
      status,
      reason: '待核实',
    };
    const { item } = applyDecision(decided, 'action', action, now);
    const snapshot = structuredClone(item);
    assert.equal(item.revision, 3);
    assert.equal(item.state, 'decided');
    assert.equal(item.actions[0].status, status);
    assert.deepEqual(applyDecision(item, 'decide', decide, now), {
      item: snapshot,
      replayed: true,
      appliedRevision: 2,
    });
    assert.throws(
      () => applyDecision(item, 'decide', { ...decide, reason: '冲突' }, now),
      { code: 'DECISION_REQUEST_CONFLICT' },
    );
    const change = {
      id,
      requestId: 'change',
      expectedRevision: 3,
      reason: '撤销',
    };
    assert.throws(
      () =>
        applyDecision(
          item,
          'cancel',
          { ...change, expectedRevision: pick(0, 1, 2) },
          now,
        ),
      { code: 'DECISION_REVISION_CONFLICT' },
    );
    assert.throws(
      () => applyDecision(item, pick('reopen', 'close', 'cancel'), change, now),
      { code: 'DECISION_STATE_INVALID' },
    );
    assert.deepEqual(item, snapshot);
    const finish = {
      ...change,
      actionId: 'a',
      status: 'done',
      evidence: '合成结果',
    };
    if (status === 'uncertain')
      assert.throws(() => applyDecision(item, 'action', finish, now), {
        code: 'DECISION_INPUT_INVALID',
      });
    const done = applyDecision(
      item,
      'action',
      { ...finish, verification: '合成回读' },
      now,
    ).item;
    assert.equal(
      applyDecision(
        done,
        'close',
        { ...change, requestId: 'end', expectedRevision: 4 },
        now,
      ).item.state,
      'closed',
    );
    assert.deepEqual(item, snapshot);
  }
});
