import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import * as model from '../skills/recruit-board/model.mjs';
import { createSnapshotController } from '../skills/recruit-board/public/live.mjs';
import * as uiSdkCore from '../skills/recruit-board/public/vendor/ui-sdk-core/index.js';
import { createBoardServer } from '../skills/recruit-board/scripts/server.mjs';
import { getWorkspaceHealth, repairWorkspace } from '../skills/recruit-board/scripts/workspace.mjs';

const [html, script] = await Promise.all([
  readFile(new URL('../skills/recruit-board/public/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../skills/recruit-board/public/app.js', import.meta.url), 'utf8')
]);

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

function createLegacyWorkspace(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'recruit-repair-ws-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '02-sourcing'), { recursive: true });
  mkdirSync(path.join(dir, '_shared'), { recursive: true });
  writeFileSync(path.join(dir, 'CONTEXT.md'), [
    '# 招聘上下文',
    '',
    '## 在招岗位与优先级',
    '',
    '| 岗位 | 优先级 | 状态 |',
    '|---|---|---|',
    '| 后端工程师 | P0 | 在招 |',
    ''
  ].join('\n'), 'utf8');
  writeFileSync(path.join(dir, '02-sourcing', 'dedup-ledger.csv'), [
    model.LEDGER_COLUMNS.join(','),
    '1,林测试,后端工程师,,A,自定义待定,测试,,'
  ].join('\n') + '\n', 'utf8');
  writeFileSync(path.join(dir, 'AGENTS.md'), '# Legacy AGENTS\n旧版说明，缺少核心边界章节。\n', 'utf8');
  return dir;
}

test('GET /api/workspace/health and POST /api/workspace/repair enforce CSRF, require AGENTS confirmation, create backups, and clear warnings', async t => {
  const ws = createLegacyWorkspace(t);
  const server = await createBoardServer({ workspace: ws, now: () => '2026-11-05T08:00:00.000Z' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;

  const sessionRes = await fetch(`${url}/api/session`);
  assert.equal(sessionRes.status, 200);
  const { csrfToken: csrf } = await sessionRes.json();
  assert.match(csrf, /^[a-f0-9]{64}$/);

  const healthRes = await fetch(`${url}/api/workspace/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.repairable, true);
  assert.equal(health.hasLegacyAgentsMd, true);
  assert.deepEqual(health.unmappedStatuses, [{ status: '自定义待定', count: 1 }]);
  assert.equal(health.migrationPreview.changed, true);
  const warningCodes = health.warnings.map(w => w.code);
  assert.equal(warningCodes.includes('LEGACY_ROLE_TABLE'), true);
  assert.equal(warningCodes.includes('UNMAPPED_LEDGER_STATUS'), true);
  assert.equal(warningCodes.includes('LEGACY_AGENTS_MD'), true);

  const rejectedNoCsrf = await fetch(`${url}/api/workspace/repair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ migrate: true })
  });
  assert.equal(rejectedNoCsrf.status, 403);
  assert.equal((await rejectedNoCsrf.json()).error.code, 'CSRF_REJECTED');

  const rejectedAgentsConfirm = await fetch(`${url}/api/workspace/repair`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrf,
      Origin: url
    },
    body: JSON.stringify({ migrate: false, statusMappings: {}, syncAgentsMd: true, confirmAgentsMd: false })
  });
  assert.equal(rejectedAgentsConfirm.status, 400);
  assert.equal((await rejectedAgentsConfirm.json()).error.code, 'AGENTS_CONFIRM_REQUIRED');

  const targetStage = health.stageOptions[0].id;
  const appliedRes = await fetch(`${url}/api/workspace/repair`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrf,
      Origin: url
    },
    body: JSON.stringify({
      migrate: true,
      statusMappings: { '自定义待定': targetStage },
      syncAgentsMd: true,
      confirmAgentsMd: true
    })
  });
  assert.equal(appliedRes.status, 200);
  const applied = await appliedRes.json();
  assert.equal(applied.changed, true);
  assert.equal(applied.backups.length >= 2, true);
  for (const backupPath of applied.backups) {
    assert.equal(existsSync(path.join(ws, backupPath)), true);
  }
  assert.equal(applied.health.repairable, false);
  assert.equal(applied.health.hasLegacyAgentsMd, false);
  assert.deepEqual(applied.health.unmappedStatuses, []);

  const config = JSON.parse(readFileSync(path.join(ws, '_shared', 'recruit-board.config.json'), 'utf8'));
  assert.equal(config.statusStages['自定义待定'], targetStage);

  const idempotentRes = await fetch(`${url}/api/workspace/repair`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrf,
      Origin: url
    },
    body: JSON.stringify({ migrate: true, statusMappings: { '自定义待定': targetStage }, syncAgentsMd: false, confirmAgentsMd: false })
  });
  assert.equal(idempotentRes.status, 200);
  const idempotent = await idempotentRes.json();
  assert.equal(idempotent.changed, false);
});

test('repairWorkspace rejects unknown target status mapping', async t => {
  const ws = createLegacyWorkspace(t);
  await assert.rejects(
    () => repairWorkspace(ws, { statusMappings: { '待跟进': '不存在的阶段' } }),
    err => err.code === 'REPAIR_INPUT_INVALID'
  );
  const health = await getWorkspaceHealth(ws);
  assert.equal(health.repairable, true);
});

test('Recruit Board UI renders pending action handoff bar with deterministic resume prompt and guided repair drawer', async t => {
  const key = 'b'.repeat(64);
  const now = '2026-11-05T08:00:00.000Z';
  const earlier = '2026-11-04T08:00:00.000Z';
  const candidateId = JSON.stringify(['林测试', '后端工程师']);
  const run = model.createRun({ id: 'run-1', workflow: 'daily', now: earlier });
  const snapshot = model.buildSnapshot({
    workspace: '修复测试工作区',
    generatedAt: now,
    ledger: {
      status: 'ok',
      text: [model.LEDGER_COLUMNS.join(','), '1,林测试,后端工程师,,A,已回复,测试,,'].join('\n') + '\n',
      updatedAt: now
    },
    context: {
      status: 'ok',
      text: '## 在招岗位与优先级\n\n| 岗位 | 优先级 | 状态 |\n|---|---|---|\n| 后端工程师 | P0 | 在招 |\n',
      updatedAt: now
    },
    runFiles: { status: 'ok', files: [] }
  });
  snapshot.workspaceKey = key;
  snapshot.runs = [model.runSummary(run)];

  const overview = {
    status: 'ok',
    updatedAt: now,
    revision: '1',
    decisions: [
      {
        id: 'dec-handoff-1',
        title: '确认是否约面林测试',
        state: 'decided',
        effectiveState: 'decided',
        revision: 2,
        identity: { subjectKey: candidateId, questionKey: 'invite-interview', scope: '后端工程师' },
        context: { scope: 'candidate', candidateId },
        createdAt: earlier,
        updatedAt: now,
        deadline: null,
        blocking: false,
        snoozedUntil: null,
        reason: '一面匹配度高',
        sources: [{ runId: 'run-1', recordedAt: earlier }],
        actions: [{ id: 'act-1', kind: 'external', label: '在 BOSS 发送一面邀约', status: 'pending', updatedAt: now }],
        history: [],
        decision: { text: '推进一面，约周四下午', scope: '后端工程师', recordedAt: now },
        followUp: { status: 'pending' }
      }
    ],
    highlights: [],
    candidateActivity: [],
    counts: { open: 0, snoozed: 0, history: 0, followUp: 1 },
    diagnostics: []
  };

  let workspaceHealth = {
    ok: true,
    repairable: true,
    warnings: [
      { code: 'LEGACY_ROLE_TABLE', message: '旧版 4 列岗位表需要迁移' },
      { code: 'UNMAPPED_LEDGER_STATUS', message: '台账状态未映射：待跟进', statuses: [{ status: '待跟进', count: 1 }] },
      { code: 'LEGACY_AGENTS_MD', message: 'AGENTS.md 缺少新版核心边界' }
    ],
    errors: [],
    stats: { totalRoles: 1, activeRoles: 1, activeCandidates: 1 },
    unmappedStatuses: [{ status: '待跟进', count: 1 }],
    stageOptions: [
      { id: 'screening', label: '待初筛' },
      { id: 'replied', label: '已回复' },
      { id: 'interview', label: '面试中' }
    ],
    hasLegacyAgentsMd: true,
    hasLegacyRoleTable: true,
    migrationPreview: {
      dryRun: true,
      changed: true,
      contextChanged: true,
      addedRoleIds: [{ role: '后端工程师', roleId: 'ROLE-001' }],
      normalizedStatuses: [],
      createChangelog: false,
      createLogsDir: false
    }
  };

  const csrfToken = 'c'.repeat(64);
  const requests = [];
  const copied = [];
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', err => errors.push(err));

  const dom = new JSDOM(
    html,
    { url: `http://localhost:4401/?workspace=${key}`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole }
  );
  const w = dom.window;
  const prevHtmlElement = globalThis.HTMLElement;
  globalThis.HTMLElement = w.HTMLElement;
  t.after(() => { globalThis.HTMLElement = prevHtmlElement; dom.window.close(); });

  w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLElement.prototype.getClientRects = () => [{}];
  w.Element.prototype.checkVisibility ??= () => true;
  Object.defineProperty(w.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async text => { copied.push(text); } }
  });
  w.AbortController = AbortController;
  w.AbortSignal = AbortSignal;
  w.__model = model;
  w.__uiSdkCore = uiSdkCore;
  w.__controller = settings => createSnapshotController({ ...settings, setTimer: () => 1, clearTimer() {} });
  w.fetch = async (resource, init = {}) => {
    const url = new URL(resource, w.location.href);
    requests.push({ pathname: url.pathname, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : null });
    if (url.pathname === '/api/snapshot') return Response.json(snapshot);
    if (url.pathname === '/api/workspace/overview') return Response.json(overview);
    if (url.pathname === '/api/workspace/health') return Response.json(workspaceHealth);
    if (url.pathname === '/api/session') return Response.json({ csrfToken });
    if (url.pathname === '/api/roles') return Response.json({ roles: snapshot.roles.filter(role => role.configured), allowedStatuses: ['在招', '已关闭', '暂停'], unconfiguredRoles: [], roleAliases: {}, contextRevision: 'b'.repeat(64), configRevision: 'c'.repeat(64) });
    if (url.pathname === '/api/workspace/repair' && init.method === 'POST') {
      workspaceHealth = {
        ...workspaceHealth,
        repairable: false,
        warnings: [],
        unmappedStatuses: [],
        hasLegacyAgentsMd: false,
        hasLegacyRoleTable: false,
        migrationPreview: { dryRun: true, changed: false, contextChanged: false, addedRoleIds: [], normalizedStatuses: [], createChangelog: false, createLogsDir: false }
      };
      return Response.json({
        changed: true,
        backups: ['_shared/.backups/CONTEXT.md.bak'],
        health: workspaceHealth,
        message: '工作区已完成修复并重新校验，原文件已备份'
      });
    }
    return new Response('not found', { status: 404 });
  };

  const executable = script
    .replace(/^import .* from '\/model\.mjs';\r?\n/, 'const { candidateStatus, candidateSubject, validateContext, ROLE_SCOPES, RUN_LABELS, searchCandidates, selectRoles, selectTask, STAGES, STEP_LABELS } = window.__model;\n')
    .replace(/^import .* from '\/live\.mjs';\r?\n/m, 'const createSnapshotController = window.__controller;\n')
    .replace(/^import \{([^}]+)\} from '\/vendor\/ui-sdk-core\/index\.js';\r?\n/m, 'const {$1} = window.__uiSdkCore;\n');
  w.eval(`(() => {${executable}\n})();`);
  await settle();

  const handoffBar = w.document.getElementById('handoff-bar');
  assert.equal(handoffBar.hidden, false);
  assert.equal(w.document.getElementById('handoff-bar-title').textContent.includes('1 项已拍板决定'), true);
  const promptText = w.document.getElementById('handoff-prompt-preview').textContent;
  assert.equal(promptText.includes('recruit-daily'), true);
  assert.equal(promptText.includes('dec-handoff-1'), true);
  assert.equal(promptText.includes('修复测试工作区'), true);

  w.document.getElementById('copy-handoff-prompt').click();
  await settle();
  assert.equal(copied.length, 1);
  assert.equal(copied[0], promptText);

  const repairBanner = w.document.getElementById('workspace-repair-banner');
  assert.equal(repairBanner.hidden, false);
  w.document.getElementById('open-workspace-repair').click();
  await settle();

  const drawer = w.document.getElementById('workspace-drawer');
  assert.equal(drawer.hidden, false);
  const statusSelect = w.document.querySelector('[data-unmapped-status="待跟进"]');
  assert.ok(statusSelect, 'Unmapped status select should be rendered');
  statusSelect.value = 'replied';
  statusSelect.dispatchEvent(new w.Event('change', { bubbles: true }));

  const syncCheckbox = w.document.getElementById('repair-agents-sync');
  assert.ok(syncCheckbox, 'AGENTS.md sync checkbox should be rendered');
  syncCheckbox.checked = true;
  syncCheckbox.dispatchEvent(new w.Event('change', { bubbles: true }));

  const confirmCheckbox = w.document.getElementById('repair-agents-confirm');
  assert.ok(confirmCheckbox, 'AGENTS.md confirmation checkbox should be rendered');
  assert.equal(confirmCheckbox.disabled, false);
  confirmCheckbox.checked = true;
  confirmCheckbox.dispatchEvent(new w.Event('change', { bubbles: true }));

  w.document.getElementById('submit-workspace-repair').click();
  await settle();

  const repairCall = requests.find(r => r.pathname === '/api/workspace/repair' && r.method === 'POST');
  assert.ok(repairCall, 'POST /api/workspace/repair should have been called');
  assert.equal(repairCall.headers['X-CSRF-Token'], csrfToken);
  assert.equal(repairCall.body.migrate, true);
  assert.equal(repairCall.body.statusMappings['待跟进'], 'replied');
  assert.equal(repairCall.body.syncAgentsMd, true);
  assert.equal(repairCall.body.confirmAgentsMd, true);
  assert.equal(w.document.getElementById('workspace-repair-banner').hidden, true);
  assert.equal(errors.length, 0);
});
