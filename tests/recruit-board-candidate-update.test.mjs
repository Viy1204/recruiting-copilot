import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import * as model from '../skills/recruit-board/model.mjs';
import { createSnapshotController } from '../skills/recruit-board/public/live.mjs';
import * as uiSdkCore from '../skills/recruit-board/public/vendor/ui-sdk-core/index.js';
import { createBoardServer } from '../skills/recruit-board/scripts/server.mjs';
import { ledgerRevision, upsertCandidate } from '../skills/recruit-board/scripts/ledger.mjs';
import { readCandidateDetail } from '../skills/recruit-board/scripts/records.mjs';

const [html, script] = await Promise.all([
  readFile(new URL('../skills/recruit-board/public/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../skills/recruit-board/public/app.js', import.meta.url), 'utf8')
]);

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

async function createSyntheticWorkspace(t, rows = [
  '1,合成甲,正式岗位,某大厂后端,B,已回复,2026-11-01,,初始备注',
  '2,合成乙,正式岗位,某厂前端,A,初筛不合适,2026-11-01,,终态备注',
  '3,合成丙,正式岗位,重复一,B,待初筛,2026-11-01,,',
  '4,合成丙,正式岗位,重复二,B,待初筛,2026-11-01,,'
]) {
  const root = await mkdtemp(path.join(tmpdir(), 'candidate-update-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '02-sourcing'), { recursive: true });
  await writeFile(
    path.join(root, 'CONTEXT.md'),
    '## 在招岗位与优先级\n| 岗位 | 优先级 | 状态 |\n|---|---|---|\n| 正式岗位 | P0 | 在招 |\n'
  );
  await writeFile(
    path.join(root, '02-sourcing/dedup-ledger.csv'),
    `\uFEFF${model.LEDGER_COLUMNS.join(',')}\r\n${rows.join('\r\n')}\r\n`
  );
  return root;
}

test('upsertCandidate enforces expectedRevision inside workspace lock and updateOnly rejects unknown candidates', async t => {
  const root = await createSyntheticWorkspace(t);
  const detail = await readCandidateDetail(root, JSON.stringify(['合成甲', '正式岗位']));
  assert.match(detail.ledgerRevision, /^[a-f0-9]{64}$/);
  const bytes = await readFile(path.join(root, '02-sourcing/dedup-ledger.csv'));
  assert.equal(detail.ledgerRevision, ledgerRevision(bytes));

  await assert.rejects(
    upsertCandidate({
      workspace: root,
      name: '合成甲',
      role: '正式岗位',
      status: '面试中',
      expectedRevision: '0'.repeat(64),
      updateOnly: true
    }),
    error => error.code === 'LEDGER_CONFLICT' && error.status === 409
  );

  await assert.rejects(
    upsertCandidate({
      workspace: root,
      name: '不存在的人选',
      role: '正式岗位',
      status: '面试中',
      expectedRevision: detail.ledgerRevision,
      updateOnly: true
    }),
    error => error.code === 'CANDIDATE_NOT_FOUND' && error.status === 404
  );

  const updated = await upsertCandidate({
    workspace: root,
    name: '合成甲',
    role: '正式岗位',
    status: '面试中',
    rating: 'A',
    note: '一面通过',
    expectedRevision: detail.ledgerRevision,
    updateOnly: true
  });
  assert.equal(updated.action, 'update');
  assert.equal(updated.status, '面试中');
  assert.equal(updated.row.rating, 'A');
  assert.equal(updated.row.note, '初始备注；一面通过');
  assert.match(updated.ledgerRevision, /^[a-f0-9]{64}$/);
  assert.notEqual(updated.ledgerRevision, detail.ledgerRevision);
});

test('POST /api/candidates/update validates CSRF, workspace key, JSON fields, status, terminal stage, duplicate rows, and revision concurrency', async t => {
  const root = await createSyntheticWorkspace(t);
  const server = await createBoardServer({ workspace: root });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const origin = `http://127.0.0.1:${server.address().port}`;
  const get = async resource => {
    const response = await fetch(origin + resource);
    assert.equal(response.status, 200);
    return response.json();
  };
  const { csrfToken } = await get('/api/session');
  const { workspaceKey } = await get('/api/health');
  const baseHeaders = {
    Origin: origin,
    'Content-Type': 'application/json',
    'X-CSRF-Token': csrfToken,
    'X-Workspace-Key': workspaceKey
  };
  const post = (body, extraHeaders = {}) =>
    fetch(origin + '/api/candidates/update', {
      method: 'POST',
      headers: { ...baseHeaders, ...extraHeaders },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });

  const candidateId = JSON.stringify(['合成甲', '正式岗位']);
  const terminalId = JSON.stringify(['合成乙', '正式岗位']);
  const duplicateId = JSON.stringify(['合成丙', '正式岗位']);
  const detail = await get('/api/candidates/detail?' + new URLSearchParams({ candidate: candidateId }));
  assert.match(detail.ledgerRevision, /^[a-f0-9]{64}$/);

  assert.equal((await post({ candidateId, status: '面试中', revision: detail.ledgerRevision }, { 'X-CSRF-Token': '0'.repeat(64) })).status, 403);
  assert.equal((await post({ candidateId, status: '面试中', revision: detail.ledgerRevision }, { 'X-Workspace-Key': 'f'.repeat(64) })).status, 409);
  assert.equal((await post('{not-json')).status, 400);
  assert.equal((await post({ candidateId, status: '面试中', revision: detail.ledgerRevision, extra: 1 })).status, 400);
  assert.equal((await post({ candidateId, status: '面试中', revision: 'bad-rev' })).status, 400);
  assert.equal((await post({ candidateId, status: '面试中', revision: detail.ledgerRevision, forceUpdate: 'yes' })).status, 400);
  const badStatus = await post({ candidateId, status: '自定义非法状态', revision: detail.ledgerRevision });
  assert.equal(badStatus.status, 400);
  assert.equal((await badStatus.json()).error.code, 'LEDGER_STATUS_INVALID');
  const missing = await post({ candidateId: JSON.stringify(['不存在', '正式岗位']), status: '面试中', revision: detail.ledgerRevision });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'CANDIDATE_NOT_FOUND');
  const duplicate = await post({ candidateId: duplicateId, status: '面试中', revision: detail.ledgerRevision });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, 'LEDGER_DUPLICATE_EXISTS');

  const savedRes = await post({
    candidateId,
    status: '面试中',
    rating: 'A+',
    note: '进入一面',
    replaceNote: false,
    forceUpdate: false,
    revision: detail.ledgerRevision
  });
  assert.equal(savedRes.status, 200);
  const saved = await savedRes.json();
  assert.equal(saved.ok, true);
  assert.equal(saved.status, '面试中');
  assert.equal(saved.row.rating, 'A+');
  assert.equal(saved.row.note, '初始备注；进入一面');
  assert.equal(saved.backup, undefined);
  assert.match(saved.ledgerRevision, /^[a-f0-9]{64}$/);
  assert.notEqual(saved.ledgerRevision, detail.ledgerRevision);

  const backups = await readdir(path.join(root, 'runtime/recruit-board/backups'));
  assert.ok(backups.some(name => name.startsWith('dedup-ledger-') && name.endsWith('.csv')));

  const staleRes = await post({
    candidateId,
    status: '已约谈',
    revision: detail.ledgerRevision
  });
  assert.equal(staleRes.status, 409);
  assert.equal((await staleRes.json()).error.code, 'LEDGER_CONFLICT');

  const replaceRes = await post({
    candidateId,
    status: '已约谈',
    rating: 'A',
    note: '已约二面',
    replaceNote: true,
    revision: saved.ledgerRevision
  });
  assert.equal(replaceRes.status, 200);
  const replaced = await replaceRes.json();
  assert.equal(replaced.row.note, '已约二面');

  const blockedRes = await post({
    candidateId: terminalId,
    status: '已回复',
    rating: 'B+',
    note: '重新激活',
    revision: replaced.ledgerRevision
  });
  assert.equal(blockedRes.status, 409);
  assert.equal((await blockedRes.json()).error.code, 'LEDGER_TERMINAL_BLOCKED');

  const forcedRes = await post({
    candidateId: terminalId,
    status: '已回复',
    rating: 'B+',
    note: '重新激活',
    forceUpdate: true,
    revision: replaced.ledgerRevision
  });
  assert.equal(forcedRes.status, 200);
  const forced = await forcedRes.json();
  assert.equal(forced.status, '已回复');
  assert.equal(forced.row.note, '终态备注；重新激活');
});

test('Drawer inline editor saves updates, disables controls in flight, handles terminal confirmation and stale conflict, and updates footer labels', async t => {
  const key = 'a'.repeat(64);
  const now = '2026-11-05T04:00:00.000Z';
  let ledgerRev = '1'.repeat(64);
  let rows = [
    ['1', '合成甲', '正式岗位', '背景一', 'B', '已回复', '2026-11-01', '', '初始备注'],
    ['2', '合成乙', '正式岗位', '背景二', 'A', '初筛不合适', '2026-11-01', '', '终态备注']
  ];
  const makeSnapshot = () => {
    const csv = [model.LEDGER_COLUMNS.join(','), ...rows.map(r => r.join(','))].join('\n') + '\n';
    const snap = model.buildSnapshot({
      workspace: '测试工作区',
      generatedAt: now,
      ledger: { status: 'ok', text: csv, updatedAt: now },
      context: { status: 'ok', text: '## 在招岗位与优先级\n| 岗位 | 优先级 | 状态 |\n|---|---|---|\n| 正式岗位 | P0 | 在招 |\n', updatedAt: now },
      runFiles: { status: 'ok', files: [] }
    });
    snap.workspaceKey = key;
    snap.runs = [];
    return snap;
  };

  let releaseUpdate = null;
  let holdNextUpdate = false;
  const updateCalls = [];
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error));
  const dom = new JSDOM(html, { url: `http://localhost:4401/?workspace=${key}`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
  const w = dom.window;
  const prevHtmlElement = globalThis.HTMLElement;
  globalThis.HTMLElement = w.HTMLElement;
  w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLElement.prototype.getClientRects = function () { return this.closest('[hidden]') ? [] : [{}]; };
  w.AbortController = AbortController;
  w.AbortSignal = AbortSignal;
  w.__model = model;
  w.__uiSdkCore = uiSdkCore;
  w.__controller = settings => createSnapshotController({ ...settings, setTimer: () => 1, clearTimer() {} });

  w.fetch = async (resource, init = {}) => {
    const url = new URL(resource, w.location.href);
    if (url.pathname === '/api/snapshot') return Response.json(makeSnapshot());
    if (url.pathname === '/api/workspace/overview') return Response.json({ status: 'ok', updatedAt: now, revision: '1', decisions: [], highlights: [], candidateActivity: [], counts: { open: 0, snoozed: 0, history: 0, followUp: 0 }, diagnostics: [] });
    if (url.pathname === '/api/session') return Response.json({ csrfToken: 'c'.repeat(64) });
    if (url.pathname === '/api/candidates/detail') {
      const id = url.searchParams.get('candidate');
      const snap = makeSnapshot();
      const candidate = snap.candidates.find(c => c.id === id);
      const row = rows.find(r => JSON.stringify([r[1], r[2]]) === id);
      return Response.json({ candidate, background: row[3], notes: row[8], sourceRound: row[6], documents: [], warnings: [], progress: { status: 'missing', records: [], message: null }, ledgerRevision: ledgerRev });
    }
    if (url.pathname === '/api/candidates/update' && init.method === 'POST') {
      const payload = JSON.parse(init.body);
      updateCalls.push(payload);
      if (holdNextUpdate) {
        holdNextUpdate = false;
        await new Promise(resolve => { releaseUpdate = resolve; });
      }
      if (payload.revision !== ledgerRev) {
        return Response.json({ error: { code: 'LEDGER_CONFLICT', message: '台账在读取后已被修改，请重新加载候选详情后再保存' } }, { status: 409 });
      }
      const row = rows.find(r => JSON.stringify([r[1], r[2]]) === payload.candidateId);
      if (row[5] === '初筛不合适' && !payload.forceUpdate) {
        return Response.json({ error: { code: 'LEDGER_TERMINAL_BLOCKED', message: '候选人处于终态，请确认后再修改' } }, { status: 409 });
      }
      row[5] = payload.status;
      if (payload.rating !== undefined) row[4] = payload.rating;
      if (payload.note !== undefined) {
        if (payload.replaceNote || !row[8]) row[8] = payload.note;
        else if (payload.note) row[8] = `${row[8]}；${payload.note}`;
      }
      ledgerRev = String(Number(ledgerRev[0]) + 1).repeat(64);
      return Response.json({ ok: true, status: row[5], ledgerRevision: ledgerRev, message: '候选人信息已保存，原台账已备份' });
    }
    throw new Error(`Unexpected fetch: ${url.pathname}`);
  };

  const executable = script
    .replace(/^import .* from '\/model\.mjs';\r?\n/, 'const { candidateStatus, candidateSubject, validateContext, ROLE_SCOPES, RUN_LABELS, searchCandidates, selectRoles, selectTask, STAGES, STEP_LABELS } = window.__model;\n')
    .replace(/^import .* from '\/live\.mjs';\r?\n/m, 'const createSnapshotController = window.__controller;\n')
    .replace(/^import \{([^}]+)\} from '\/vendor\/ui-sdk-core\/index\.js';\r?\n/m, 'const {$1} = window.__uiSdkCore;\n');
  w.eval(`(() => {${executable}\n})();`);
  t.after(() => { globalThis.HTMLElement = prevHtmlElement; w.dispatchEvent(new w.Event('pagehide')); w.close(); assert.deepEqual(errors, []); });
  await settle();

  assert.doesNotMatch(html, /台账只读/);
  assert.doesNotMatch(w.document.querySelector('#source-status').textContent, /只读/);

  w.document.querySelector('[data-nav-target="roles"]').click();
  await settle();
  const openByName = name => {
    const button = [...w.document.querySelectorAll('#candidate-list .candidate-link')].find(el => el.textContent.includes(name));
    assert.ok(button, `Candidate ${name} button should exist`);
    button.click();
  };
  openByName('合成甲');
  await settle();

  const statusSelect = w.document.querySelector('#candidate-edit-status');
  const ratingInput = w.document.querySelector('#candidate-edit-rating');
  const noteInput = w.document.querySelector('#candidate-edit-note');
  const saveButton = w.document.querySelector('#candidate-editor button[type="submit"]');
  assert.equal(statusSelect.value, '已回复');
  assert.equal(ratingInput.value, 'B');
  assert.ok(statusSelect.querySelectorAll('optgroup').length >= 7);

  statusSelect.value = '面试中';
  ratingInput.value = 'A';
  noteInput.value = '一面通过';
  holdNextUpdate = true;
  saveButton.click();
  await settle();
  assert.equal(statusSelect.disabled, true);
  assert.equal(saveButton.disabled, true);

  releaseUpdate();
  await settle();
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].status, '面试中');
  assert.equal(updateCalls[0].rating, 'A');
  assert.equal(updateCalls[0].note, '一面通过');
  assert.equal(updateCalls[0].replaceNote, false);
  assert.match(w.document.querySelector('.candidate-editor-status').textContent, /已保存/);
  assert.equal(w.document.querySelector('#candidate-edit-status').value, '面试中');
  assert.match(w.document.querySelector('.candidate-editor-current-note').textContent, /初始备注；一面通过/);

  ledgerRev = '9'.repeat(64);
  w.document.querySelector('#candidate-edit-status').value = '已约谈';
  w.document.querySelector('#candidate-editor button[type="submit"]').click();
  await settle();
  assert.equal(w.document.querySelector('.candidate-editor-reload').hidden, false);
  assert.match(w.document.querySelector('.candidate-editor-status').textContent, /已被修改/);

  w.document.querySelector('#workspace-drawer-close').click();
  await settle();
  openByName('合成乙');
  await settle();
  w.document.querySelector('#candidate-edit-status').value = '已回复';
  w.document.querySelector('#candidate-editor button[type="submit"]').click();
  await settle();
  assert.equal(w.document.querySelector('.candidate-editor-confirm').hidden, false);
  assert.equal(updateCalls.at(-1).forceUpdate, false);

  w.document.querySelector('.candidate-editor-confirm .primary-button').click();
  await settle();
  assert.equal(updateCalls.at(-1).forceUpdate, true);
  assert.equal(w.document.querySelector('#candidate-edit-status').value, '已回复');
});
