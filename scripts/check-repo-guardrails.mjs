import { createHash } from 'node:crypto';
import { checkHostParity } from './check-skill-parity.mjs';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const LEGACY_IO_SCRIPTS = new Set([
  'workspace-io.mjs',
  'actions.mjs',
  'connect.mjs',
  'decisions.mjs',
  'events.mjs',
  'import-history.mjs',
  'materials.mjs',
  'overview.mjs',
  'progress.mjs',
  'reader.mjs',
  'records.mjs',
  'results.mjs',
  'roles.mjs',
  'server.mjs',
  'storage.mjs',
  'vendor-ui-sdk-core.mjs'
]);

const ALLOWED_TEXT_DECODER_SCRIPTS = new Set([
  'text-encoding.mjs',
  'connect.mjs',
  'results.mjs',
  'storage.mjs'
]);

const REGISTERED_LOCK_LITERALS = new Set([
  'context.lock',
  'ledger.lock',
  '${id}.lock',
  '${key}.lock'
]);

const EXISTING_ROLE_TABLE_PARSERS = new Set([
  'skills/recruit-board/model.mjs',
  'skills/recruit-board/scripts/roles.mjs',
  'skills/recruit-board/scripts/workspace.mjs'
]);

const FORBIDDEN_ROOT_WORKSPACE_ENTRIES = [
  'CONTEXT.md',
  '01-jd',
  '02-sourcing',
  '03-interview',
  '_shared',
  'runtime'
];

export const GUARDRAIL_ALLOW_RE = /^\/\/\s*guardrail-allow:\s*([a-z0-9-]+)\s*\|\s*reason:\s*([^|\s][^|]*?)\s*\|\s*expires:\s*(\d{4}-\d{2}-\d{2})\s*\|\s*approved:\s*(@[A-Za-z0-9_-]+)\s*$/;

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function walkFiles(dir, predicate, results = []) {
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, results);
    } else if (entry.isFile() && predicate(full, entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function checkInlineException(line, ruleId, relFile, lineNo, today, violations) {
  const start = line.search(/\/\/\s*guardrail-allow:/);
  if (start < 0) return false;
  const parsed = GUARDRAIL_ALLOW_RE.exec(line.slice(start));
  if (!parsed) {
    violations.push({
      rule: 'guardrail-exception-malformed',
      file: relFile,
      line: lineNo,
      message: 'Malformed guardrail-allow comment. Expected: // guardrail-allow: <rule> | reason: <why> | expires: YYYY-MM-DD | approved: @<human>'
    });
    return false;
  }
  const [, allowedRule, , expires] = parsed;
  if (allowedRule !== ruleId) return false;
  if (expires < today) {
    violations.push({
      rule: 'guardrail-exception-expired',
      file: relFile,
      line: lineNo,
      message: `Inline exception for ${ruleId} expired on ${expires} (today is ${today}); remove the workaround or renew with human approval.`
    });
    return false;
  }
  return true;
}

function checkFilesystemUse(root, today, violations, tests) {
  const dir = path.join(root, tests ? 'tests' : 'skills/recruit-board/scripts');
  const rule = tests ? 'no-raw-symlink-in-tests' : 'no-adhoc-workspace-io';
  const methods = tests ? 'symlink' : 'lstat|realpath|readFile';
  const message = tests
    ? 'Use linkDir / tryLinkFile from tests/helpers/symlink.mjs instead of raw symlink().'
    : 'Use the safe file and decoding helpers in workspace-io.mjs.';
  for (const file of walkFiles(dir, (_, name) => /\.(?:mjs|cjs|js)$/.test(name))) {
    const local = toPosix(path.relative(dir, file));
    const skipFs = tests ? local === 'helpers/symlink.mjs' : LEGACY_IO_SCRIPTS.has(local);
    const skipDecoder = tests ? local === 'helpers/symlink.mjs' : ALLOWED_TEXT_DECODER_SCRIPTS.has(local);
    if (skipFs && skipDecoder) continue;
    const rel = toPosix(path.relative(root, file));
    const source = readFileSync(file, 'utf8');
    const lines = source.split(/\r?\n/);
    const reported = new Set();
    const mark = (index, id = rule) => {
      const line = source.slice(0, index).split('\n').length;
      if (reported.has(id + line)) return;
      reported.add(id + line);
      if (checkInlineException(lines[line - 1], id, rel, line, today, violations)) return;
      violations.push({ rule: id, file: rel, line, message: id === rule ? message : 'Do not resolve paths outside the workspace.' });
    };
    const code = source.replace(/'[^'\n]*'|"[^"\n]*"|`[^`]*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
      token => token.startsWith('/') ? token.replace(/[^\n]/g, ' ') : token);
    if (!skipFs) {
      const namespaces = new Set();
      const forbidden = new RegExp('\\b(?:' + methods + ')(?:Sync)?\\b');
      const imports = /^\s*import\s*([^;'"]+?)\s*from\s*['"](?:node:)?fs(?:\/promises)?['"]/gm;
      const requires = /(?:const|let|var)\s+([\w$]+|\{[^}]+\})\s*=\s*(?:await\s+)?(?:import|require)\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)/g;
      for (const match of [...code.matchAll(imports), ...code.matchAll(requires)]) {
        const clause = match[1];
        const bad = forbidden.exec(clause);
        if (bad) mark(match.index + match[0].indexOf(clause) + bad.index);
        const name = /^([\w$]+)/.exec(clause);
        if (name) namespaces.add(name[1]);
        for (const [, alias] of clause.matchAll(/(?:\*\s+as|\bpromises\s*(?:as|:))\s*([\w$]+)/g)) namespaces.add(alias);
        if (/\bpromises\b/.test(clause)) namespaces.add('promises');
      }
      const members = new RegExp('\\b([\\w$]+)(?:\\s*\\.\\s*promises)?\\s*(?:\\.\\s*|\\[\\s*["\\x27])(?:' + methods + ')(?:Sync)?\\b', 'g');
      for (const match of code.matchAll(members)) {
        if (namespaces.has(match[1])) mark(match.index);
      }
    }
    if (!skipDecoder) {
      const calls = tests ? /\bsymlink(?:Sync)?\s*\(/g : /\bnew\s+TextDecoder\s*\(/g;
      const withoutStrings = code.replace(/(['"`])(?:\\.|(?!\1)[^\\])*?\1/g, token => ' '.repeat(token.length));
      for (const match of withoutStrings.matchAll(calls)) mark(match.index);
    }
    if (!tests && !skipFs) {
      const escape = /\bpath\.(?:resolve|join)\s*\([^)]*,\s*['"`](?:\.\.(?:[\\/'"`])|[\\/]|[a-z]:[\\/])/gi;
      for (const match of code.matchAll(escape)) mark(match.index, 'workspace-path-isolation');
    }
  }
}

function checkRogueLockFiles(root, today, violations) {
  const boardDir = path.join(root, 'skills', 'recruit-board');
  const files = walkFiles(boardDir, (full, name) => name.endsWith('.mjs'));
  const lockTokenRe = /(?:^|[/\\\s'"`])([^/\\\s'"`]*\.lock)(?=$|[/\\\s'"`,;)\]}])/g;
  for (const file of files) {
    const rel = toPosix(path.relative(root, file));
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(?:\/\/|\*)/.test(line)) continue;
      for (const match of line.matchAll(lockTokenRe)) {
        const lockName = match[1];
        if (REGISTERED_LOCK_LITERALS.has(lockName) && (!lockName.startsWith('$')
          || (rel === 'skills/recruit-board/scripts/progress.mjs' && lockName === '${id}.lock')
          || (rel === 'skills/recruit-board/scripts/storage.mjs' && lockName === '${key}.lock'))) continue;
        if (checkInlineException(line, 'no-rogue-lock-files', rel, i + 1, today, violations)) continue;
        violations.push({
          rule: 'no-rogue-lock-files',
          file: rel,
          line: i + 1,
          message: `Unregistered lock file "${lockName}". Reuse WORKSPACE_LOCK_FILES (context.lock / ledger.lock) via withWorkspaceLock() in skills/recruit-board/scripts/workspace-io.mjs (ADR 0007).`
        });
      }
    }
  }
}

function checkDuplicateRoleTableParsers(root, today, violations) {
  const boardDir = path.join(root, 'skills', 'recruit-board');
  const files = walkFiles(boardDir, (full, name) => name.endsWith('.mjs'));
  for (const file of files) {
    const rel = toPosix(path.relative(root, file));
    if (EXISTING_ROLE_TABLE_PARSERS.has(rel)) continue;
    const text = readFileSync(file, 'utf8');
    if (!text.includes('在招岗位与优先级')) continue;
    const looksLikeRoleTableColumns =
      (text.includes("'岗位'") || text.includes('"岗位"')) &&
      (text.includes("'优先级'") || text.includes('"优先级"')) &&
      (text.includes("'状态'") || text.includes('"状态"'));
    const looksLikeRoleTableHeader = text.includes('对内笔记') || looksLikeRoleTableColumns;
    if (!looksLikeRoleTableHeader) continue;
    const lines = text.split(/\r?\n/);
    const idx = lines.findIndex(line => line.includes('在招岗位与优先级'));
    if (idx >= 0 && checkInlineException(lines[idx], 'no-duplicate-role-table-parser', rel, idx + 1, today, violations)) {
      continue;
    }
    violations.push({
      rule: 'no-duplicate-role-table-parser',
      file: rel,
      line: idx + 1,
      message: 'Do not write another CONTEXT.md role-table parser. Import readRoleTable / readRoles from skills/recruit-board/model.mjs.'
    });
  }
}

function checkRejectedDualSource(root, today, violations) {
  const skillsDir = path.join(root, 'skills');
  const files = walkFiles(skillsDir, (full, name) => /\.(?:mjs|js|md)$/.test(name));
  for (const file of files) {
    const rel = toPosix(path.relative(root, file));
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.includes('_shared/roles.json')) continue;
      if (checkInlineException(line, 'no-rejected-dual-source', rel, i + 1, today, violations)) continue;
      violations.push({
        rule: 'no-rejected-dual-source',
        file: rel,
        line: i + 1,
        message: 'ADR 0007 rejected _shared/roles.json to avoid dual sources of truth. Use CONTEXT.md (7-column table) via skills/recruit-board/scripts/roles.mjs and model.mjs.'
      });
    }
  }
}

function checkAdrSequence(root, violations) {
  const adrDir = path.join(root, 'docs', 'adr');
  if (!existsSync(adrDir)) return;
  const files = readdirSync(adrDir)
    .filter(name => name.endsWith('.md'))
    .sort();
  const seen = new Map();
  const numbers = [];
  for (const name of files) {
    const match = /^(\d{4})-[a-z0-9-]+\.md$/.exec(name);
    if (!match) {
      violations.push({
        rule: 'adr-sequence-valid',
        file: `docs/adr/${name}`,
        line: 1,
        message: `ADR filename "${name}" must match NNNN-slug.md (4 digits, lowercase kebab-case).`
      });
      continue;
    }
    const num = Number(match[1]);
    if (seen.has(num)) {
      violations.push({
        rule: 'adr-sequence-valid',
        file: `docs/adr/${name}`,
        line: 1,
        message: `Duplicate ADR number ${match[1]} (already used by docs/adr/${seen.get(num)}).`
      });
    } else {
      seen.set(num, name);
      numbers.push(num);
    }
  }
  numbers.sort((a, b) => a - b);
  for (let i = 0; i < numbers.length; i++) {
    const expected = i + 1;
    if (numbers[i] !== expected) {
      const expectedStr = String(expected).padStart(4, '0');
      const actualStr = String(numbers[i]).padStart(4, '0');
      violations.push({
        rule: 'adr-sequence-valid',
        file: `docs/adr/${seen.get(numbers[i])}`,
        line: 1,
        message: `ADR sequence gap: expected ${expectedStr} before ${actualStr}. Number ADRs contiguously starting at 0001.`
      });
      break;
    }
  }
}

function checkTemplateRepoCleanRoot(root, violations) {
  for (const entry of FORBIDDEN_ROOT_WORKSPACE_ENTRIES) {
    const full = path.join(root, entry);
    if (existsSync(full)) {
      violations.push({
        rule: 'template-repo-clean-root',
        file: entry,
        line: 1,
        message: `User workspace artifact "${entry}" must not be written into the recruiting-copilot template repo (AGENTS.md red line). Keep user workspaces outside this repository.`
      });
    }
  }
}

function stripInlineCode(line) {
  return line.replace(/`[^`]*`/g, '');
}

function checkMarkdownRelativeLinks(root, violations) {
  const strictDocs = [];
  for (const top of ['README.md', 'AGENTS.md']) {
    const full = path.join(root, top);
    if (existsSync(full)) strictDocs.push(full);
  }
  walkFiles(path.join(root, 'docs'), (full, name) => name.endsWith('.md'), strictDocs);

  const skillDocs = walkFiles(path.join(root, 'skills'), (full, name) => {
    if (!name.endsWith('.md')) return false;
    const rel = toPosix(path.relative(root, full));
    return !rel.includes('/templates/');
  });

  const validateFile = (file, skillScopedOnly) => {
    const relFile = toPosix(path.relative(root, file));
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      if (/^\s*(?:```|~~~)/.test(rawLine)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const line = stripInlineCode(rawLine);
      for (const match of line.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
        let target = match[1].trim();
        if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim();
        target = target.split(/\s+/)[0];
        if (!target || target.startsWith('#') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) continue;
        const cleanTarget = target.split('#')[0].split('?')[0];
        if (!cleanTarget || /[<>]/.test(cleanTarget)) continue;
        if (skillScopedOnly && !/^(?:references|scripts|templates|\.\.)\//.test(cleanTarget)) continue;
        const resolved = repoPath(root, path.resolve(path.dirname(file), cleanTarget), violations, relFile);
        if (!resolved) continue;
        if (!existsSync(resolved)) {
          violations.push({
            rule: 'markdown-local-links-exist',
            file: relFile,
            line: i + 1,
            message: `Broken relative Markdown link target "${cleanTarget}" (resolved to missing path).`
          });
        }
      }
    }
  };

  for (const file of strictDocs) validateFile(file, false);
  for (const file of skillDocs) validateFile(file, true);
}

function checkSkillDocs(root, violations) {
  const guide = '.claude/skills/verify/SKILL.md';
  const runner = 'node .claude/skills/verify/scripts/verify-offline.mjs';
  const features = '.claude/skills/verify-recruit-board/features';
  const read = file => readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
  const report = (rule, file, message, line = 1) => violations.push({ rule, file, line, message });
  for (const file of ['AGENTS.md', guide]) {
    if (!existsSync(path.join(root, file))) continue;
    const text = read(file);
    if (!text.includes(runner + ' check') || /npm\s+(?:run\s+check|test)\b|node\s+scripts\/check-all\.mjs/.test(text)
      || (file === guide && (!text.includes(runner + ' --list-steps') || !/node-check.{0,16}子集/.test(text)
        || /\b\d\d[a-z]?-(?:neg-|doctor|host-|ledger-|wsl-|cycle-)|\d+\s*(?:fault-injection|个?负例)/i.test(text)))) {
      report('offline-verification-guide', file, 'Use isolated check and --list-steps. Do not duplicate run IDs or counts.');
    }
  }
  const hosts = 'skills/recruit-board/references/hosts.md';
  if (existsSync(path.join(root, hosts))) {
    const samples = [...read(hosts).matchAll(/```json\n([^`]*)```/g)].map(match => JSON.parse(match[1]));
    const health = samples.find(item => item.service === 'recruiting-board' && !item.event);
    if (!health?.capabilities?.includes('web-decisions')) {
      report('board-health-example', hosts, 'The health response must advertise web-decisions.');
    }
  }
  const ledger = 'skills/recruit-daily/references/ledger-and-report.md';
  if (existsSync(path.join(root, ledger))) {
    const rule = read(ledger).split('\n').find(line => line.includes('**序号**'));
    if (!rule || !/有效序号.*最大值加 1/.test(rule) || /末行/.test(rule)) {
      report('ledger-sequence-guide', ledger, 'Allocate after the highest valid sequence number.');
    }
  }
  const dir = path.join(root, features);
  if (existsSync(dir)) {
    const index = features + '/README.md';
    const links = new Set([...read(index).matchAll(/\]\(\.\/([^/)]+\.md)\)/g)].map(m => m[1]));
    for (const name of readdirSync(dir).filter(n => n.endsWith('.md') && n !== 'README.md')) {
      const file = features + '/' + name;
      const text = read(file);
      const headings = [...text.matchAll(/^## (.*)$/gm)].map(m => m[1]);
      if (!links.delete(name) || !/^# .+\n\n\S/.test(text)
        || headings.join('|') !== 'Sub-features|How to get to it (user POV)|Driving it with control-board.mjs|Gotchas'
        || !/## Driving it with control-board\.mjs\s+Preconditions:[\s\S]+^- \*\*.+\*\*/m.test(text)) {
        report('board-verification-map', file, 'Index feature, describe behavior, entry points, labeled steps, preconditions and gotchas.');
      }
    }
    for (const missing of links) report('board-verification-map', index, 'Missing feature ' + missing);
  }
  for (const skill of ['recruit-daily', 'market-talent-mapping']) {
    for (const full of walkFiles(path.join(root, 'skills', skill), (_, name) => name.endsWith('.md'))) {
      const file = toPosix(path.relative(root, full));
      const text = read(file);
      for (const [i, line] of text.split('\n').entries()) {
        const quota = /猎聘|liepin/i.test(line) && /无(?:明确)?(?:查看|浏览)?上?限|(?:查看|浏览)不限|不限(?:次|量|制)|没[有]?(?:查看|浏览)上限/.test(line);
        const unsafe = [...line.matchAll(/\bboss\s+(greet|preview)\s+([^\x60\n|]+)/g)].some(match => {
          const [, op, args] = match;
          if (!args.includes('--index')) {
            if (args.includes('--snapshot-ref')) return true;
            const prefix = line.slice(0, match.index);
            const recommendation = /推荐(?:池|页)[^搜索|]*\|?\s*\x60?$/.test(prefix);
            const separatePreview = op === 'preview' && /搜索池.*boss preview --index/.test(line.slice(match.index));
            return !recommendation && !separatePreview && (/搜索/.test(line) || skill === 'market-talent-mapping');
          }
          return !/--index\s+(?!-)\S+/.test(args) || !/--snapshot-ref\s+(?!-)\S+/.test(args)
            || (op === 'greet' && !/--job\s+(?!-)\S+/.test(args));
        });
        if (quota || unsafe) report('search-safety-contract', file, 'Respect Liepin limits. Bind indexed search to snapshot and greeting to job.', i + 1);
      }
      if (file.endsWith('recruit-daily/SKILL.md') && /CONTEXT.*沉淀.*渠道无效/.test(text)) {
        report('channel-history-destination', file, 'Consult the role card and sourcing log for channel history.');
      }
      if (file.endsWith('recruit-daily/references/channels.md')
        && (!['冷日志', '热卡', '明确授权'].every(word => text.includes(word)) || /岗位表(?:的)?备注|沉淀在.{0,6}已对齐决策/.test(text))) {
        report('channel-history-destination', file, 'Use cold logs and role cards. Change active standards only with explicit authorization.');
      }
    }
  }
}

function repoPath(root, relative, violations, file) {
  const resolved = path.resolve(root, relative);
  const rel = path.relative(root, resolved);
  let current = root;
  if (!path.isAbsolute(rel) && !/^\.\.(?:[\\/]|$)/.test(rel)
    && !rel.split(path.sep).some(part => {
      current = path.join(current, part);
      return lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink();
    })) return resolved;
  violations.push({ rule: 'repo-path-isolation', file, line: 1, message: 'Path escapes repository or crosses link: ' + relative });
  return null;
}

function checkFormalDocs(root, manifest, violations) {
  const dir = '.claude/skills';
  const pages = existsSync(path.join(root, dir))
    ? readdirSync(path.join(root, dir)).filter(name => name.startsWith('verify-recruit-') && name !== 'verify-recruit-board') : [];
  const keys = Object.keys(manifest.subsystems);
  const report = (file, message, line = 1) => violations.push({ rule: 'formal-skill-contract', file, line, message });
  const checkLocations = (file, text) => {
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      if (/\b[0-9a-f]{40}\b|(?:基线|提交|commit|syncCommit)[^\n]{0,25}\b[0-9a-f]{7,39}\b|\.m?js(?::\d+|#L\d+)|`[\w.]+`[（(]\d+|`:\d+`|第\s*\d+\s*行|\bL\d+(?:-L?\d+)?\b/i.test(line)) {
        report(file, 'Use coverage.json and exported symbols, not commit IDs or source line numbers.', i + 1);
      }
    }
  };
  const overview = 'docs/verification/state-machines.md';
  if (existsSync(path.join(root, overview))) {
    const text = readFileSync(path.join(root, overview), 'utf8');
    checkLocations(overview, text);
    for (const [, key] of text.matchAll(/verify-recruit-([\w-]+)\/SKILL\.md/g)) {
      if (!keys.includes(key)) report(overview, 'Unknown subsystem ' + key);
    }
  }
  for (const key of new Set([...keys, ...pages.map(name => name.slice('verify-recruit-'.length))])) {
    const file = dir + '/verify-recruit-' + key + '/SKILL.md';
    const area = manifest.subsystems[key];
    if (!area?.contract && !pages.length && !existsSync(path.join(root, '.git'))) continue;
    const page = repoPath(root, file, violations, file);
    if (!page || !existsSync(page) || !area?.contract) {
      report(file, 'Missing skill, subsystem or contract: ' + key);
      continue;
    }
    const text = readFileSync(page, 'utf8');
    checkLocations(file, text);
    const contract = repoPath(path.join(root, 'verification/formal'), area.contract, violations, file);
    const references = [...text.matchAll(/`([^`\s]+\.m?js)#([\w$]+)`/g)];
    const commands = [...text.matchAll(/verify-state-machines\.mjs\s+([\w-]+)\s+--mutations/g)];
    if (!text.includes('verification/formal/coverage.json') || !text.includes('`subsystems.' + key + '`')
      || !text.includes('`contract`') || area.contract !== key + '.test.mjs' || !contract || !statSync(contract, { throwIfNoEntry: false })?.isFile()
      || !references.length || !commands.length || commands.some(m => m[1] !== key)) {
      report(file, 'Reference coverage.json, subsystems.' + key + ', contract, source#export and the matching mutation command.');
    }
    for (const [, src, name] of references) {
      const full = repoPath(root, src, violations, file);
      const symbol = new RegExp('^export\\s+(?:async\\s+)?(?:function|class|const|let|var)\\s+' + name + '\\b', 'm');
      if (!full || !area.sources?.some(item => item.path === src) || !existsSync(full) || !symbol.test(readFileSync(full, 'utf8'))) {
        report(file, 'Missing covered export: ' + src + '#' + name);
      }
    }
  }
}

function checkFormalCoverageSha256(root, violations) {
  const formalDir = path.join(root, 'verification', 'formal');
  const manifestPath = repoPath(root, 'verification/formal/coverage.json', violations, 'verification/formal/coverage.json');
  if (!manifestPath) return;
  if (!existsSync(manifestPath)) {
    const dir = path.join(root, '.claude/skills');
    if (existsSync(dir) && readdirSync(dir).some(name => name.startsWith('verify-recruit-') && name !== 'verify-recruit-board')) {
      violations.push({ rule: 'formal-skill-contract', file: 'verification/formal/coverage.json', line: 1, message: 'Missing coverage manifest' });
    }
    return;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const [subsystem, record] of Object.entries(manifest.subsystems ?? {})) {
    const fragment = typeof record === 'string' ? repoPath(formalDir, record, violations, 'verification/formal/coverage.json') : null;
    if (typeof record === 'string' && !fragment) {
      delete manifest.subsystems[subsystem];
      continue;
    }
    if (fragment && !statSync(fragment, { throwIfNoEntry: false })?.isFile()) {
      violations.push({ rule: 'formal-skill-contract', file: 'verification/formal/coverage.json', line: 1, message: 'Missing coverage fragment ' + record });
      delete manifest.subsystems[subsystem];
      continue;
    }
    const area = fragment ? JSON.parse(readFileSync(fragment, 'utf8')) : record;
    manifest.subsystems[subsystem] = area;
    for (const source of area.sources ?? []) {
      const full = repoPath(root, source.path, violations, 'verification/formal/coverage.json');
      if (!full) continue;
      if (!existsSync(full) || !statSync(full).isFile()) {
        violations.push({
          rule: 'formal-coverage-sha256-sync',
          file: source.path,
          line: 1,
          message: `Formal verification tracked source missing for subsystem "${subsystem}".`
        });
        continue;
      }
      const text = readFileSync(full, 'utf8').replaceAll('\r\n', '\n');
      const actual = createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
      if (actual !== source.sha256) {
        violations.push({
          rule: 'formal-coverage-sha256-sync',
          file: source.path,
          line: 1,
          message: `Formal verification coverage drift in subsystem "${subsystem}" (expected ${source.sha256.slice(0, 12)}, actual ${actual.slice(0, 12)}). Do NOT mechanically refresh hashes; review .claude/skills/verify-recruit-${subsystem}/SKILL.md and run "node scripts/verify-state-machines.mjs --mutations ${subsystem}".`
        });
      }
    }
  }
  checkFormalDocs(root, manifest, violations);
}

/**
 * @param {string} [root]
 * @param {{ today?: string }} [options]
 */
export function checkRepoGuardrails(root = defaultRepoRoot, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const violations = [];
  for (const dir of ['tests', 'docs', '.claude/skills', 'skills', 'skills/recruit-board/scripts', 'verification/formal']) {
    repoPath(root, dir, violations, dir);
  }
  if (violations.length) return { ok: false, violations };
  checkFilesystemUse(root, today, violations, true);
  checkFilesystemUse(root, today, violations, false);
  checkSkillDocs(root, violations);
  if (existsSync(path.join(root, '.git')) || existsSync(path.join(root, 'commands'))) {
    for (const issue of checkHostParity(root).issues) {
      violations.push({ rule: 'host-skill-parity', file: issue.file, line: 1, message: issue.code + ': ' + issue.message });
    }
  }
  checkRogueLockFiles(root, today, violations);
  checkDuplicateRoleTableParsers(root, today, violations);
  checkRejectedDualSource(root, today, violations);
  checkAdrSequence(root, violations);
  checkTemplateRepoCleanRoot(root, violations);
  checkMarkdownRelativeLinks(root, violations);
  checkFormalCoverageSha256(root, violations);
  return { ok: violations.length === 0, violations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = checkRepoGuardrails(defaultRepoRoot);
  if (result.ok) {
    process.stdout.write('PASS: repo guardrails (0 violations)\n');
  } else {
    for (const v of result.violations) {
      process.stderr.write(`[${v.rule}] ${v.file}:${v.line}: ${v.message}\n`);
    }
    process.stderr.write(`FAIL: repo guardrails (${result.violations.length} violation(s))\n`);
    process.exitCode = 1;
  }
}
