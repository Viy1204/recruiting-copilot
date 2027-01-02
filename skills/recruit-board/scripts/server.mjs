import http from 'node:http';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { assertRunId, escapeCsvCell, filterCandidates, LEDGER_COLUMNS, parseCSV, ROLE_SCOPES, searchCandidates, selectRoles, STAGES } from '../model.mjs';
import { insideWorkspace, MAX_FILE_BYTES, readSnapshot, readSource, resolveWorkspace, workspaceKeyForRoot } from './reader.mjs';
import { readCandidateDetail, readCandidateDocument } from './records.mjs';
import { readRoleInfo, setRoleStatus, setRoleAlias } from './roles.mjs';
import { listCandidateMaterials, setCandidateMaterials } from './materials.mjs';
import { readRunActivity, readRunHighlights, readRunResults } from './results.mjs';
import { readWorkspaceOverview } from './overview.mjs';
import { actionError } from './actions.mjs';
import { applyDecisionCommand } from './decisions.mjs';

const WEB_DECISION_OPS = new Set(['decide', 'snooze', 'revise', 'reopen', 'cancel', 'resolve-history']);
const DECISION_MESSAGES = {
  decide: '决定已记录，待下一轮执行',
  snooze: '事项已暂缓',
  revise: '决定已修订，待下一轮执行',
  reopen: '事项已重新打开',
  cancel: '事项已取消',
  'resolve-history': '历史事项已核对'
};

const publicRoot = fileURLToPath(new URL('../public/', import.meta.url));
const vendorRoot = path.resolve(publicRoot, 'vendor', 'ui-sdk-core');

function resolveVendorAsset(pathname) {
  let relPath;
  try { relPath = decodeURIComponent(pathname.slice('/vendor/ui-sdk-core/'.length)); }
  catch { return null; }
  if (!relPath || relPath.includes('\0') || relPath.includes('\\')) return null;
  const segments = relPath.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) return null;
  const resolved = path.resolve(vendorRoot, ...segments);
  return resolved.startsWith(vendorRoot + path.sep) && resolved.endsWith('.js') ? resolved : null;
}
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/live.mjs', ['live.mjs', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/model.mjs', ['../model.mjs', 'text/javascript; charset=utf-8']]
]);
const securityHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
};

async function readJsonRequest(request, fields = ['role', 'status', 'revision'], invalidCode = 'ROLE_INPUT_INVALID') {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? '')) throw Object.assign(new Error('保存请求必须使用 JSON'), { code: 'JSON_REQUIRED', status: 415 });
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32768) throw Object.assign(new Error('保存请求超过大小上限'), { code: 'REQUEST_TOO_LARGE', status: 413 });
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('请求正文不是有效 JSON'), { code: 'JSON_INVALID', status: 400 }); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== fields.length || Object.keys(value).some(key => !fields.includes(key))) throw Object.assign(new Error(`保存请求仅接受 ${fields.join('、')}`), { code: invalidCode, status: 400 });
  return value;
}

const EXPORT_PARAMS = Object.freeze(['query', 'scope', 'role', 'stage', 'rating', 'sourceRound', 'following']);
const EXPORT_SCOPES = new Set(ROLE_SCOPES.map(scope => scope.id));
const EXPORT_STAGES = new Set(['all', ...STAGES.map(stage => stage.id)]);
const STAGE_LABELS = new Map(STAGES.map(stage => [stage.id, stage.label]));

function sanitizeExportResumePath(root, value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return '';
  let raw = trimmed;
  const link = /^\[[^\]]*\]\((?:<([^<>]+)>|([^\r\n]+))\)$/.exec(raw);
  if (link) raw = (link[1] ?? link[2]).trim();
  else if (/^`[^`]+`$/.test(raw)) raw = raw.slice(1, -1).trim();
  if (!raw || /[\x00-\x1f]/.test(raw) || raw.length > 4096 || /^[\\/]{2}/.test(raw)) return '';
  if (/^[a-z][a-z\d+.-]*:/i.test(raw) && !(process.platform === 'win32' && /^[a-z]:[\\/]/i.test(raw))) return '';
  if (process.platform !== 'win32' && path.win32.isAbsolute(raw) && !path.isAbsolute(raw)) return '';
  const resolved = path.resolve(root, raw.replace(/[\\/]/g, path.sep));
  if (!insideWorkspace(root, resolved)) return '';
  return path.relative(root, resolved).replaceAll('\\', '/');
}

function parseExportParams(params) {
  for (const key of params.keys()) {
    if (!EXPORT_PARAMS.includes(key) || params.getAll(key).length !== 1) {
      throw Object.assign(new Error('导出请求包含未知或重复参数'), { code: 'EXPORT_INPUT_INVALID', status: 400 });
    }
  }
  const get = (key, max = 4096) => {
    const value = params.get(key) ?? '';
    if (value.length > max) throw Object.assign(new Error(`导出参数 ${key} 超出长度限制`), { code: 'EXPORT_INPUT_INVALID', status: 400 });
    return value;
  };
  const scope = get('scope');
  if (scope && !EXPORT_SCOPES.has(scope)) {
    throw Object.assign(new Error('导出岗位范围无效'), { code: 'EXPORT_INPUT_INVALID', status: 400 });
  }
  const stage = get('stage');
  if (stage && !EXPORT_STAGES.has(stage)) {
    throw Object.assign(new Error('导出阶段参数无效'), { code: 'EXPORT_INPUT_INVALID', status: 400 });
  }
  const followingRaw = get('following', 32768);
  let following = [];
  if (followingRaw) {
    try {
      const parsed = JSON.parse(followingRaw);
      if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) throw new Error('invalid following');
      following = parsed;
    } catch {
      throw Object.assign(new Error('导出关注岗位参数无效'), { code: 'EXPORT_INPUT_INVALID', status: 400 });
    }
  }
  return {
    query: get('query'),
    scope,
    role: get('role'),
    stage,
    rating: get('rating'),
    sourceRound: get('sourceRound'),
    following
  };
}

async function buildExportCsv(root, snapshot, opts) {
  const hasScopeFilter = Boolean(opts.scope || opts.role || opts.stage || opts.following.length);
  let list;
  if (hasScopeFilter) {
    const view = selectRoles(snapshot, { scope: opts.scope || 'all', following: opts.following, role: opts.role });
    list = view.candidates ?? [];
    if (opts.stage && opts.stage !== 'all') list = list.filter(candidate => candidate.stage === opts.stage);
    list = opts.query.trim()
      ? (searchCandidates({ ...snapshot, candidates: list }, opts.query, { rating: opts.rating, sourceRound: opts.sourceRound }) ?? [])
      : (filterCandidates(list, { rating: opts.rating, sourceRound: opts.sourceRound }) ?? []);
  } else if (opts.query.trim()) {
    list = searchCandidates(snapshot, opts.query, { rating: opts.rating, sourceRound: opts.sourceRound }) ?? [];
  } else {
    list = filterCandidates(snapshot.candidates, { rating: opts.rating, sourceRound: opts.sourceRound }) ?? [];
  }
  const ledgerExtra = new Map();
  const ledger = await readSource(root, '02-sourcing/dedup-ledger.csv');
  if (ledger.status === 'ok') {
    try {
      for (const cells of parseCSV(ledger.text)) {
        const id = JSON.stringify([cells[1].trim(), cells[2].trim()]);
        const entry = ledgerExtra.get(id) ?? { seq: [], resumePath: [] };
        const seq = cells[0].trim();
        if (seq && !entry.seq.includes(seq)) entry.seq.push(seq);
        const resume = sanitizeExportResumePath(root, cells[7]);
        if (resume && !entry.resumePath.includes(resume)) entry.resumePath.push(resume);
        ledgerExtra.set(id, entry);
      }
    } catch {}
  }
  const header = [...LEDGER_COLUMNS, '归并岗位', '阶段'];
  const rows = [header, ...list.map(candidate => {
    const extra = ledgerExtra.get(candidate.id);
    const statusText = candidate.rawStatus ?? candidate.statuses.join(' / ');
    return [
      extra?.seq.join('\n\n') ?? '',
      candidate.name,
      candidate.rawRole,
      candidate.background ?? '',
      candidate.rating ?? '',
      statusText,
      candidate.sourceRound ?? '',
      extra?.resumePath.join('\n\n') ?? '',
      candidate.notes ?? '',
      candidate.role,
      STAGE_LABELS.get(candidate.stage) ?? '未归类'
    ];
  })];
  return '\uFEFF' + rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n') + '\r\n';
}

export async function createBoardServer({ workspace, now, read = readSnapshot }) {
  const root = await resolveWorkspace(workspace);
  const workspaceKey = workspaceKeyForRoot(root);
  const csrfToken = randomBytes(32).toString('hex');
  let previous = null, readQueue = Promise.resolve(), previousOverview = null, overviewQueue = Promise.resolve();
  const nextOverview = () => {
    const pending = overviewQueue.then(async () => {
      const overview = await readWorkspaceOverview(root, previousOverview, now);
      previousOverview = overview;
      return overview;
    });
    overviewQueue = pending.then(() => undefined, () => undefined);
    return pending;
  };
  const nextSnapshot = () => {
    const pending = readQueue.then(async () => {
      const snapshot = await read(root, previous, now);
      previous = snapshot;
      return snapshot;
    });
    // 每个失败仍返回给该 HTTP 请求；队列只释放顺序，下一次读取可恢复。
    readQueue = pending.then(() => undefined, () => undefined);
    return pending;
  };
  const server = http.createServer(async (request, response) => {
    const send = (status, type, body, extra = {}) => {
      response.writeHead(status, { ...securityHeaders, 'Content-Type': type, ...extra });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    const address = server.address();
    const hosts = new Set([`127.0.0.1:${address.port}`, `localhost:${address.port}`, ...(address.port === 80 ? ['127.0.0.1', 'localhost'] : [])]);
    if (!hosts.has(request.headers.host)) { send(403, 'text/plain; charset=utf-8', '仅允许从本机看板访问'); return; }
    const origin = new URL(`http://${request.headers.host}`).origin;
    const sameOrigin = request.headers.origin === origin || (address.port === 80 && request.headers.origin === `${origin}:80`);
    let url;
    try { url = new URL(request.url, origin); }
    catch { send(400, 'text/plain; charset=utf-8', '请求地址无效'); return; }
    if (url.origin !== origin) { send(400, 'text/plain; charset=utf-8', '请求地址必须同源'); return; }
    const homepageNavigation = request.method === 'GET' && url.pathname === '/' && request.headers['sec-fetch-mode'] === 'navigate' && request.headers['sec-fetch-dest'] === 'document';
    if ((request.headers.origin && !sameOrigin) || (request.headers['sec-fetch-site'] === 'cross-site' && !homepageNavigation)) {
      send(403, 'text/plain; charset=utf-8', '仅允许从本机看板访问'); return;
    }
    if (url.pathname === '/' || url.pathname.startsWith('/api/')) {
      const keys = url.searchParams.getAll('workspace');
      const headerKey = request.headers['x-workspace-key'];
      if (keys.length > 1 || keys.some(key => !/^[a-f0-9]{64}$/.test(key)) || (headerKey !== undefined && (typeof headerKey !== 'string' || !/^[a-f0-9]{64}$/.test(headerKey)))) {
        send(400, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'WORKSPACE_INPUT_INVALID', message: '工作区标识参数无效' } })); return;
      }
      if (keys.some(key => key !== workspaceKey) || (headerKey !== undefined && headerKey !== workspaceKey)) {
        send(409, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'WORKSPACE_MISMATCH', message: '此地址的服务属于另一工作区，请重新连接当前工作区看板' } })); return;
      }
    }
    const params = new URLSearchParams(url.searchParams);
    params.delete('workspace');
    const resource = `${url.pathname}${params.size ? `?${params}` : ''}`;
    if (request.method === 'POST' && ['/api/roles/status', '/api/roles/alias', '/api/candidates/materials', '/api/decisions'].includes(resource)) {
      const token = request.headers['x-csrf-token'];
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || !timingSafeEqual(Buffer.from(token), Buffer.from(csrfToken)) || (!sameOrigin && request.headers['sec-fetch-site'] !== 'same-origin')) {
        send(403, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'CSRF_REJECTED', message: '请从本机看板重新打开页面后再保存' } })); return;
      }
      try {
        if (resource === '/api/decisions') {
          const payload = await readJsonRequest(request, ['operation', 'input'], 'DECISION_INPUT_INVALID');
          if (typeof payload.operation !== 'string' || !WEB_DECISION_OPS.has(payload.operation)) {
            throw Object.assign(new Error('看板仅允许提交人类决策、暂缓或历史核对操作'), { code: 'DECISION_OP_FORBIDDEN', status: 400 });
          }
          const outcome = await applyDecisionCommand(root, payload.operation, payload.input, now);
          previousOverview = null;
          overviewQueue = overviewQueue.then(() => { previousOverview = null; });
          const message = outcome.replayed ? '已返回先前提交的相同请求结果' : DECISION_MESSAGES[payload.operation];
          send(200, 'application/json; charset=utf-8', JSON.stringify({ ...outcome, message }));
          return;
        }
        const materials = resource === '/api/candidates/materials', alias = resource === '/api/roles/alias';
        const input = await readJsonRequest(request, materials ? ['candidateId', 'revision', 'files'] : alias ? ['role', 'target', 'revision'] : ['role', 'status', 'revision']);
        const result = await (materials ? setCandidateMaterials : alias ? setRoleAlias : setRoleStatus)({ workspace: root, ...input });
        const { backup, ...data } = result;
        send(200, 'application/json; charset=utf-8', JSON.stringify({ ...data, message: result.changed ? materials ? '资料关联已保存，原配置已备份' : alias ? '岗位归并已保存，原配置已备份' : '岗位状态已保存，原配置已备份' : '保存内容未变化' }));
      } catch (error) { send(error.status ?? 500, 'application/json; charset=utf-8', JSON.stringify(actionError(error))); }
      return;
    }
    if (!['GET', 'HEAD'].includes(request.method)) {
      send(405, 'text/plain; charset=utf-8', '此资源只提供读取请求', { Allow: 'GET, HEAD' }); return;
    }
    if (url.pathname === '/api/health') {
      if (params.size) { send(400, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'HEALTH_INPUT_INVALID', message: '健康检查不接受其他参数' } })); return; }
      send(200, 'application/json; charset=utf-8', JSON.stringify({ service: 'recruiting-board', schemaVersion: 1, capabilities: ['snapshot', 'run-results', 'run-activity', 'workspace-overview', 'run-highlights', 'web-decisions'], workspaceKey })); return;
    }
    if (resource === '/api/session') {
      send(200, 'application/json; charset=utf-8', JSON.stringify({ csrfToken })); return;
    }
    if (resource === '/api/roles') {
      try { send(200, 'application/json; charset=utf-8', JSON.stringify(await readRoleInfo(root))); }
      catch (error) { send(error.status ?? 500, 'application/json; charset=utf-8', JSON.stringify(actionError(error))); }
      return;
    }
    if (url.pathname === '/api/workspace/overview') {
      if (params.size) { send(400, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'OVERVIEW_INPUT_INVALID', message: '工作区总览不接受其他参数' } })); return; }
      try { send(200, 'application/json; charset=utf-8', JSON.stringify(await nextOverview())); }
      catch { send(500, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'OVERVIEW_ERROR', message: '事项总览读取失败；请保留最后可信记录' } })); }
      return;
    }
    if (['/api/runs/results', '/api/runs/activity', '/api/runs/highlights'].includes(url.pathname)) {
      if ([...params.keys()].length !== 1 || params.getAll('run').length !== 1) {
        send(400, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'RUN_INPUT_INVALID', message: '轮次请求仅接受一个 run 参数' } })); return;
      }
      const readRun = url.pathname.endsWith('/activity') ? readRunActivity : url.pathname.endsWith('/highlights') ? readRunHighlights : readRunResults;
      try { send(200, 'application/json; charset=utf-8', JSON.stringify(await readRun(root, params.get('run')))); }
      catch (error) { send(error.status ?? 500, 'application/json; charset=utf-8', JSON.stringify(actionError(error))); }
      return;
    }
    if (url.pathname === '/api/candidates/materials') {
      if ([...params.keys()].length !== 1 || params.getAll('candidate').length !== 1) { send(400, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'CANDIDATE_INVALID', message: '资料关联请求仅接受一个 candidate 参数' } })); return; }
      try { send(200, 'application/json; charset=utf-8', JSON.stringify(await listCandidateMaterials(root, params.get('candidate')))); }
      catch (error) { send(error.status ?? 500, 'application/json; charset=utf-8', JSON.stringify(actionError(error))); }
      return;
    }
    if (['/api/candidates/detail', '/api/candidates/document'].includes(url.pathname)) {
      const allowed = url.pathname.endsWith('/detail') ? ['candidate'] : ['candidate', 'document', 'download'];
      if ([...params.keys()].some(key => !allowed.includes(key) || params.getAll(key).length !== 1) || !params.has('candidate') || (url.pathname.endsWith('/document') && (!params.has('document') || (params.has('download') && params.get('download') !== '1')))) {
        send(400, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'DOCUMENT_INPUT_INVALID', message: '资料请求参数无效' } })); return;
      }
      try {
        if (url.pathname.endsWith('/detail')) send(200, 'application/json; charset=utf-8', JSON.stringify(await readCandidateDetail(root, url.searchParams.get('candidate'))));
        else {
          const content = await readCandidateDocument(root, url.searchParams.get('candidate'), url.searchParams.get('document'));
          const type = content.document.mimeType ?? { markdown: 'text/plain; charset=utf-8', text: 'text/plain; charset=utf-8', pdf: 'application/pdf' }[content.document.kind];
          const disposition = url.searchParams.has('download') || content.document.downloadOnly ? 'attachment' : 'inline';
          const filename = path.basename(content.absolutePath);
          send(200, type, content.bytes, { 'Content-Disposition': `${disposition}; filename="document${path.extname(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}` });
        }
      } catch (error) { send(error.status ?? 500, 'application/json; charset=utf-8', JSON.stringify(actionError(error))); }
      return;
    }
    if (url.pathname === '/api/candidates/export.csv') {
      let opts;
      try { opts = parseExportParams(params); }
      catch (error) { send(error.status ?? 400, 'application/json; charset=utf-8', JSON.stringify(actionError(error))); return; }
      try {
        const snapshot = await nextSnapshot();
        if (snapshot.candidates === null) {
          send(503, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'LEDGER_UNAVAILABLE', message: '候选台账尚未成功读取，暂时无法导出 CSV' } }));
          return;
        }
        const csv = await buildExportCsv(root, snapshot, opts);
        send(200, 'text/csv; charset=utf-8', csv, { 'Content-Disposition': `attachment; filename="candidates.csv"; filename*=UTF-8''${encodeURIComponent('candidates.csv')}` });
      } catch (error) { send(error.status ?? 500, 'application/json; charset=utf-8', JSON.stringify(actionError(error))); }
      return;
    }
    if (resource === '/api/snapshot') {
      try {
        const snapshot = await nextSnapshot();
        send(200, 'application/json; charset=utf-8', JSON.stringify({ ...snapshot, workspaceKey }));
      } catch {
        send(500, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'SNAPSHOT_ERROR', message: '看板读取失败；请保留最后记录并检查工作区' } }));
      }
      return;
    }
    if (url.pathname === '/') {
      try {
        if ([...params.keys()].some(key => !['run', 'preview'].includes(key)) || params.getAll('run').length > 1 || params.getAll('preview').length > 1) throw new Error('invalid query');
        if (params.has('run')) assertRunId(params.get('run'));
        if (params.has('preview') && !['wide', 'narrow'].includes(params.get('preview'))) throw new Error('invalid preview');
      } catch { send(400, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'RUN_INPUT_INVALID', message: '看板地址仅接受单个安全 run、工作区标识及 wide / narrow 开发预览参数' } })); return; }
    }
    if (url.pathname.startsWith('/vendor/ui-sdk-core/')) {
      const resolved = params.size === 0 ? resolveVendorAsset(url.pathname) : null;
      if (!resolved) { send(404, 'text/plain; charset=utf-8', '未找到资源'); return; }
      try {
        const info = await lstat(resolved);
        if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_FILE_BYTES) {
          send(404, 'text/plain; charset=utf-8', '未找到资源'); return;
        }
        const bytes = await readFile(resolved);
        if (bytes.length > MAX_FILE_BYTES) {
          send(404, 'text/plain; charset=utf-8', '未找到资源'); return;
        }
        send(200, 'text/javascript; charset=utf-8', bytes);
      } catch {
        send(404, 'text/plain; charset=utf-8', '未找到资源');
      }
      return;
    }
    const asset = assets.get(url.pathname === '/' ? '/' : request.url);
    if (!asset) { send(404, 'text/plain; charset=utf-8', '未找到资源'); return; }
    try { send(200, asset[1], await readFile(path.join(publicRoot, asset[0]))); }
    catch { send(500, 'text/plain; charset=utf-8', '看板资源无法读取'); }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  return server;
}

export function parseServerArgs(args) {
  const options = { workspace: null, port: 4318 };
  const seen = new Set();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1];
    if (!['--workspace', '--port'].includes(flag) || seen.has(flag) || !value || value.startsWith('--')) throw new Error('用法：server.mjs --workspace <已存在目录> [--port <0–65535>]');
    seen.add(flag);
    if (flag === '--workspace') options.workspace = value;
    else {
      if (!/^\d+$/.test(value) || Number(value) < 0 || Number(value) > 65535) throw new Error('端口必须为 0–65535 的整数，0 表示自动分配');
      options.port = Number(value);
    }
  }
  if (!options.workspace) throw new Error('必须显式指定 --workspace');
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const options = parseServerArgs(process.argv.slice(2));
    const root = await resolveWorkspace(options.workspace);
    const server = await createBoardServer({ ...options, workspace: root });
    server.once('error', error => { process.stderr.write(`招聘看板：${error.message}\n`); process.exitCode = 1; });
    const close = () => { server.close(); server.closeIdleConnections(); };
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    server.listen(options.port, '127.0.0.1', () => process.stdout.write(`${JSON.stringify({ event: 'ready', service: 'recruiting-board', url: `http://127.0.0.1:${server.address().port}/`, workspaceKey: workspaceKeyForRoot(root) })}\n`));
  } catch (error) { process.stderr.write(`招聘看板：${error.message}\n`); process.exitCode = 1; }
}
