import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import * as model from '../skills/recruit-board/model.mjs';
import {
  buildSnapshot, candidateFacets, escapeCsvCell, filterCandidates, LEDGER_COLUMNS,
  readCandidates, searchCandidates, UNRATED_FILTER
} from '../skills/recruit-board/model.mjs';
import { createBoardServer } from '../skills/recruit-board/scripts/server.mjs';
import { createSnapshotController } from '../skills/recruit-board/public/live.mjs';
import * as uiSdkCore from '../skills/recruit-board/public/vendor/ui-sdk-core/index.js';

const header = `${LEDGER_COLUMNS.join(',')}\n`;
const now = '2026-04-16T09:00:00.000Z';
const html = await readFile(new URL('../skills/recruit-board/public/index.html', import.meta.url), 'utf8');
const script = await readFile(new URL('../skills/recruit-board/public/app.js', import.meta.url), 'utf8');
const contextMd = '# CONTEXT\n\n## 一、在招岗位与优先级\n\n| 岗位 | 优先级 | 状态 |\n|---|---|---|\n| 后端研发 | P0 | 在招 |\n| 算法工程 | P1 | 在招 |\n| 历史架构 | P2 | 已关闭 |\n';

function httpRequest(port, reqPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        buffer: Buffer.concat(chunks),
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function createTempWorkspace(t, ledgerCsv, config = null) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'recruit-board-export-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '02-sourcing'), { recursive: true });
  await mkdir(path.join(root, '_shared'), { recursive: true });
  await writeFile(path.join(root, 'CONTEXT.md'), contextMd);
  if (ledgerCsv !== null) await writeFile(path.join(root, '02-sourcing/dedup-ledger.csv'), ledgerCsv);
  if (config !== null) await writeFile(path.join(root, '_shared/recruit-board.config.json'), JSON.stringify(config));
  return root;
}

test('readCandidates outputs merged background, sourceRound, and notes for duplicate rows while preserving diagnostics', () => {
  const csv = header + [
    '1,林清,后端研发,字节跳动 5年,A,已约谈,2026-04-01 BOSS,runtime/resumes/linqing.pdf,系统设计扎实',
    '2,林清,后端研发,字节跳动 5年,A,已约谈,2026-04-02 猎聘,runtime/resumes/linqing.pdf,并发经验丰富',
    '3,林清,后端研发,腾讯云 2年,A,已约谈,,runtime/resumes/linqing.pdf,系统设计扎实',
    '4,周宁,后端研发,美团,B,待初筛,2026-04-01 BOSS,,',
    '5,周宁,后端研发,美团,A,已回复,2026-04-03 BOSS,,冲突备注'
  ].join('\n');
  const parsed = readCandidates(csv);
  assert.equal(parsed.candidates.length, 2);
  const lin = parsed.candidates.find(c => c.name === '林清');
  assert.equal(lin.background, '字节跳动 5年\n\n腾讯云 2年');
  assert.equal(lin.sourceRound, '2026-04-01 BOSS\n\n2026-04-02 猎聘');
  assert.equal(lin.notes, '系统设计扎实\n\n并发经验丰富');
  assert.equal(lin.conflict, false);
  const zhou = parsed.candidates.find(c => c.name === '周宁');
  assert.equal(zhou.conflict, true);
  assert.equal(zhou.rating, null);
  assert.equal(zhou.notes, '冲突备注');
  assert.ok(parsed.diagnostics.some(d => d.code === 'DUPLICATE_KEY'));
  assert.ok(parsed.diagnostics.some(d => d.code === 'DUPLICATE_CONFLICT'));
});

test('searchCandidates matches multi-field text, ranks name matches first, and applies rating/sourceRound facets', () => {
  const ledger = header + [
    '1,陈星,后端研发,美团,A,已约谈,R1,,熟悉分布式缓存',
    '2,陈星宇,算法工程,字节跳动,A+,面试中,R2,,有大模型经验',
    '3,王陈星,后端研发,阿里,,待初筛,R1,,待补充简历',
    '4,赵敏,旧后端岗,陈星科技有限公司,B,已回复,R2,,重点推荐陈星团队',
    '5,李雷,历史架构,京东,A,已排除,R3,,分布式存储专家'
  ].join('\n');
  const snapshot = buildSnapshot({
    workspace: 'synthetic',
    generatedAt: now,
    ledger: { status: 'ok', text: ledger, updatedAt: now },
    context: { status: 'ok', text: contextMd, updatedAt: now },
    runFiles: { status: 'missing' },
    config: { status: 'ok', text: JSON.stringify({ schemaVersion: 1, statusStages: {}, roleAliases: { 旧后端岗: '后端研发' } }) }
  });
  assert.deepEqual(searchCandidates(snapshot, '陈星').map(c => c.name), ['陈星', '陈星宇', '王陈星', '赵敏']);
  assert.deepEqual(searchCandidates(snapshot, '字节跳动').map(c => c.name), ['陈星宇']);
  assert.deepEqual(searchCandidates(snapshot, '旧后端岗').map(c => c.name), ['赵敏']);
  assert.deepEqual(searchCandidates(snapshot, '分布式').map(c => c.name), ['陈星', '李雷']);
  assert.deepEqual(searchCandidates(snapshot, 'r3').map(c => c.name), ['李雷']);
  assert.deepEqual(searchCandidates(snapshot, '陈星', { rating: 'A' }).map(c => c.name), ['陈星']);
  assert.deepEqual(searchCandidates(snapshot, '陈星', { rating: UNRATED_FILTER }).map(c => c.name), ['王陈星']);
  assert.deepEqual(searchCandidates(snapshot, '陈星', { sourceRound: 'R2' }).map(c => c.name), ['陈星宇', '赵敏']);
  assert.deepEqual(filterCandidates(snapshot.candidates, { rating: UNRATED_FILTER }).map(c => c.name), ['王陈星']);
  assert.deepEqual(candidateFacets(snapshot.candidates), { ratings: ['A', 'A+', 'B'], sourceRounds: ['R1', 'R2', 'R3'] });
});

test('escapeCsvCell neutralizes spreadsheet formula injection and quotes special characters', () => {
  assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell('+1+2'), "'+1+2");
  assert.equal(escapeCsvCell('-cmd'), "'-cmd");
  assert.equal(escapeCsvCell('@IMPORT'), "'@IMPORT");
  assert.equal(escapeCsvCell('\tcell'), "'\tcell");
  assert.equal(escapeCsvCell('\rcell'), "\"'\rcell\"");
  assert.equal(escapeCsvCell('=HYPERLINK("a","b")'), "\"'=HYPERLINK(\"\"a\"\",\"\"b\"\")\"");
  assert.equal(escapeCsvCell('plain,text'), '"plain,text"');
  assert.equal(escapeCsvCell('normal'), 'normal');
});

test('GET /api/candidates/export.csv serves UTF-8 BOM formula-safe CSV with filter parity and strict validation', async t => {
  const ledger = header + [
    '1,=Alice,旧后端岗,+BigCorp,A,已约谈,R1,runtime/resumes/alice.pdf,"@note, with ""quotes"""',
    '2,Bob,后端研发,TechCo,,待初筛,R2,/etc/passwd,-leading-dash',
    '3,Cara,算法工程,AICo,A+,面试中,R1,../outside.pdf,好候选人',
    '4,Dave,历史架构,OldCo,B,已排除,R3,file:///etc/shadow,归档'
  ].join('\n');
  const root = await createTempWorkspace(t, ledger, { schemaVersion: 1, statusStages: {}, roleAliases: { 旧后端岗: '后端研发' } });
  const server = await createBoardServer({ workspace: root, now: () => now });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const workspaceKey = JSON.parse((await httpRequest(port, '/api/health')).body).workspaceKey;

  const allRes = await httpRequest(port, `/api/candidates/export.csv?workspace=${workspaceKey}`);
  assert.equal(allRes.status, 200);
  assert.equal(allRes.headers['content-type'], 'text/csv; charset=utf-8');
  assert.match(allRes.headers['content-disposition'], /^attachment; filename="candidates\.csv"/);
  assert.deepEqual([...allRes.buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const lines = allRes.body.slice(1).trimEnd().split('\r\n');
  assert.equal(lines.length, 5);
  assert.equal(lines[0], '序号,姓名,应聘岗位,现职/背景,评级,状态,来源轮次,简历路径,备注,归并岗位,阶段');
  assert.ok(lines[1].includes("'=Alice"));
  assert.ok(lines[1].includes("'+BigCorp"));
  assert.ok(lines[1].includes('"\'@note, with ""quotes"""'));
  assert.ok(lines[1].includes('runtime/resumes/alice.pdf'));
  assert.ok(lines[1].endsWith(',后端研发,面试'));
  assert.ok(!allRes.body.includes('/etc/passwd'));
  assert.ok(!allRes.body.includes('outside.pdf'));
  assert.ok(!allRes.body.includes('shadow'));
  assert.ok(lines[2].includes("'-leading-dash"));

  const filteredRes = await httpRequest(port, `/api/candidates/export.csv?${new URLSearchParams({ scope: 'active', role: '后端研发', stage: 'interview', rating: 'A', sourceRound: 'R1', workspace: workspaceKey })}`);
  assert.equal(filteredRes.status, 200);
  const filteredLines = filteredRes.body.slice(1).trimEnd().split('\r\n');
  assert.equal(filteredLines.length, 2);
  assert.ok(filteredLines[1].includes("'=Alice"));

  const unratedRes = await httpRequest(port, `/api/candidates/export.csv?${new URLSearchParams({ scope: 'active', rating: UNRATED_FILTER, workspace: workspaceKey })}`);
  assert.equal(unratedRes.status, 200);
  const unratedLines = unratedRes.body.slice(1).trimEnd().split('\r\n');
  assert.equal(unratedLines.length, 2);
  assert.ok(unratedLines[1].includes(',Bob,'));

  const queryRes = await httpRequest(port, `/api/candidates/export.csv?${new URLSearchParams({ query: 'AICo', workspace: workspaceKey })}`);
  assert.equal(queryRes.status, 200);
  const queryLines = queryRes.body.slice(1).trimEnd().split('\r\n');
  assert.equal(queryLines.length, 2);
  assert.ok(queryLines[1].includes(',Cara,'));

  const unknownParam = await httpRequest(port, '/api/candidates/export.csv?foo=bar');
  assert.equal(unknownParam.status, 400);
  assert.equal(JSON.parse(unknownParam.body).error.code, 'EXPORT_INPUT_INVALID');

  const repeatedParam = await httpRequest(port, '/api/candidates/export.csv?rating=A&rating=B');
  assert.equal(repeatedParam.status, 400);
  assert.equal(JSON.parse(repeatedParam.body).error.code, 'EXPORT_INPUT_INVALID');

  const badStage = await httpRequest(port, '/api/candidates/export.csv?stage=invalid');
  assert.equal(badStage.status, 400);
  assert.equal(JSON.parse(badStage.body).error.code, 'EXPORT_INPUT_INVALID');

  const badOrigin = await httpRequest(port, '/api/candidates/export.csv', { headers: { Origin: 'https://evil.example' } });
  assert.equal(badOrigin.status, 403);

  const wrongWorkspace = await httpRequest(port, `/api/candidates/export.csv?workspace=${'0'.repeat(64)}`);
  assert.equal(wrongWorkspace.status, 409);
});

test('GET /api/candidates/export.csv returns 503 when ledger is missing', async t => {
  const root = await createTempWorkspace(t, null);
  const server = await createBoardServer({ workspace: root, now: () => now });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const res = await httpRequest(server.address().port, '/api/candidates/export.csv');
  assert.equal(res.status, 503);
  assert.equal(JSON.parse(res.body).error.code, 'LEDGER_UNAVAILABLE');
});

test('UI exposes multi-field search labels, client facet filters, and CSV export with offline status handling', async t => {
  const snapshot = {
    schemaVersion: 1,
    workspace: 'demo',
    workspaceKey: 'a'.repeat(64),
    status: 'ok',
    error: null,
    generatedAt: now,
    ledgerUpdatedAt: now,
    contextRevision: 'b'.repeat(64),
    candidates: [
      { id: '["林清","后端研发"]', name: '林清', role: '后端研发', rawRole: '后端研发', rating: 'A', rawStatus: '已约谈', stage: 'interview', conflict: false, statuses: ['已约谈'], background: '字节跳动', sourceRound: 'R1', notes: '核心架构' },
      { id: '["周宁","后端研发"]', name: '周宁', role: '后端研发', rawRole: '后端研发', rating: '', rawStatus: '已约谈', stage: 'interview', conflict: false, statuses: ['已约谈'], background: '美团', sourceRound: 'R2', notes: '待定' },
      { id: '["陈星","算法工程"]', name: '陈星', role: '算法工程', rawRole: '算法工程', rating: 'A+', rawStatus: '待初筛', stage: 'screen', conflict: false, statuses: ['待初筛'], background: '字节跳动', sourceRound: 'R1', notes: '推荐' }
    ],
    stages: model.STAGES.map(stage => ({ id: stage.id, label: stage.label, count: stage.id === 'interview' ? 2 : stage.id === 'screen' ? 1 : 0 })),
    roles: [{ name: '后端研发', priority: 'P0', status: '在招', configured: true }, { name: '算法工程', priority: 'P1', status: '在招', configured: true }],
    runs: [],
    unknownStatuses: [],
    diagnostics: [],
    sources: { ledger: { status: 'ok', updatedAt: now }, context: { status: 'ok', updatedAt: now }, runs: { status: 'ok', updatedAt: now }, config: { status: 'missing', updatedAt: null } },
    workspaceOverview: { status: 'ok', updatedAt: now, revision: 'r1', counts: { open: 0, snoozed: 0, history: 0, followUp: 0 }, diagnostics: [] }
  };
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:4318/', runScripts: 'dangerously' });
  const w = dom.window;
  const prevHtmlElement = globalThis.HTMLElement;
  globalThis.HTMLElement = w.HTMLElement;
  w.matchMedia = () => ({ matches: false });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  w.HTMLDialogElement.prototype.close = function close() { this.open = false; this.dispatchEvent(new w.Event('close')); };
  w.AbortController = AbortController;
  w.AbortSignal = AbortSignal;
  w.__model = model;
  w.__uiSdkCore = uiSdkCore;
  w.__controller = settings => createSnapshotController({ ...settings, setTimer: () => 1, clearTimer() {} });
  const exportRequests = [];
  let offline = false;
  w.fetch = async url => {
    const parsed = new URL(url, 'http://127.0.0.1:4318');
    if (parsed.pathname === '/api/snapshot') return Response.json(snapshot);
    if (parsed.pathname === '/api/workspace/overview') return Response.json({ status: 'ok', updatedAt: now, revision: 'r1', decisions: [], highlights: [], candidateActivity: [], counts: { open: 0, snoozed: 0, history: 0, followUp: 0 }, diagnostics: [] });
    if (parsed.pathname === '/api/candidates/export.csv') {
      exportRequests.push(parsed.searchParams.toString());
      if (offline) throw new TypeError('Failed to fetch');
      return new Response('\uFEFF序号,姓名\r\n1,林清\r\n', {
        status: 200,
        headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="candidates.csv"' }
      });
    }
    throw new Error(`unexpected ${parsed.pathname}`);
  };
  const executable = script
    .replace(/^import \{([^}]+)\} from '\/model\.mjs';\r?\n/, 'const {$1} = window.__model;\n')
    .replace(/^import .* from '\/live\.mjs';\r?\n/m, 'const createSnapshotController = window.__controller;\n')
    .replace(/^import \{([^}]+)\} from '\/vendor\/ui-sdk-core\/index\.js';\r?\n/m, 'const {$1} = window.__uiSdkCore;\n');
  const errors = [];
  w.addEventListener('error', event => errors.push(event.error ?? event.message));
  w.eval(`(() => {${executable}\n})();`);
  t.after(() => { globalThis.HTMLElement = prevHtmlElement; w.dispatchEvent(new w.Event('pagehide')); w.close(); assert.deepEqual(errors, []); });
  const settle = () => new Promise(resolve => setTimeout(resolve, 25));
  await settle();

  const queryInput = w.document.querySelector('#candidate-query');
  assert.match(queryInput.placeholder, /背景|备注/);
  assert.match(w.document.querySelector('label[for="candidate-query"]').textContent, /背景|备注/);

  w.document.querySelector('[data-nav-target="roles"]').click();
  await settle();
  w.document.querySelector('#stage-interview').click();
  await settle();
  assert.equal(w.document.querySelectorAll('#candidate-list > [data-candidate]').length, 2);

  const stageRating = w.document.querySelector('#stage-rating-filter');
  assert.ok([...stageRating.options].some(opt => opt.value === 'A'));
  assert.ok([...stageRating.options].some(opt => opt.value === UNRATED_FILTER));
  stageRating.value = UNRATED_FILTER;
  stageRating.dispatchEvent(new w.Event('change', { bubbles: true }));
  await settle();
  assert.equal(w.document.querySelectorAll('#candidate-list > [data-candidate]').length, 1);
  assert.match(w.document.querySelector('#candidate-list').textContent, /周宁/);

  w.document.querySelector('#export-stage-csv').click();
  await settle();
  assert.equal(exportRequests.length, 1);
  const stageParams = new URLSearchParams(exportRequests[0]);
  assert.equal(stageParams.get('scope'), 'active');
  assert.equal(stageParams.get('stage'), 'interview');
  assert.equal(stageParams.get('rating'), UNRATED_FILTER);
  assert.match(w.document.querySelector('#stage-export-status').textContent, /已导出/);

  queryInput.value = '字节跳动';
  queryInput.dispatchEvent(new w.Event('input', { bubbles: true }));
  await settle();
  assert.equal(w.document.querySelectorAll('#candidate-search-list > [data-candidate]').length, 2);

  const searchRating = w.document.querySelector('#search-rating-filter');
  searchRating.value = 'A+';
  searchRating.dispatchEvent(new w.Event('change', { bubbles: true }));
  await settle();
  assert.equal(w.document.querySelectorAll('#candidate-search-list > [data-candidate]').length, 1);
  assert.match(w.document.querySelector('#candidate-search-list').textContent, /陈星/);

  w.document.querySelector('#export-search-csv').click();
  await settle();
  assert.equal(exportRequests.length, 2);
  const searchParams = new URLSearchParams(exportRequests[1]);
  assert.equal(searchParams.get('query'), '字节跳动');
  assert.equal(searchParams.get('rating'), 'A+');

  offline = true;
  w.document.querySelector('#export-search-csv').click();
  await settle();
  assert.equal(w.document.querySelector('#search-export-status').dataset.state, 'error');
  assert.match(w.document.querySelector('#search-export-status').textContent, /未连接/);
});
