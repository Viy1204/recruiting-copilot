#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkRepoGuardrails } from '../../../../scripts/check-repo-guardrails.mjs';
import { CANONICAL_LEDGER_STATUSES, LEDGER_COLUMNS, parseCSV } from '../../../../skills/recruit-board/model.mjs';
import { serializeCSV } from '../../../../skills/recruit-board/scripts/ledger.mjs';
import { withWorkspaceLock, WORKSPACE_LOCK_FILES } from '../../../../skills/recruit-board/scripts/workspace-io.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
const HOST_ROOTS = ['.agents/skills', '.claude/skills', '.qoder/skills'];
const COMMAND_ALIAS = { 'market-talent-mapping': 'recruit-mapping' };
const FORBIDDEN_ROOT_ENTRIES = ['CONTEXT.md', '01-jd', '02-sourcing', '03-interview', '_shared', 'runtime'];
const STRIP_ENV_RE = /^(?:BOSS_|LIEPIN_|LARK_|FEISHU_|OPENAI_|ANTHROPIC_|GEMINI_|GOOGLE_API_KEY|DEEPSEEK_|SLACK_|GITHUB_TOKEN|NPM_TOKEN)/i;
const WSL_SHELL_ALLOWLIST = [
  'skills/ask-viy',
  'skills/resume-review',
  'skills/recruit-board',
  'skills/recruit-init/scripts/install-dependencies.sh',
  'skills/recruit-init/scripts/register-workspace-skills.sh',
  'tests/install-dependencies.test.sh',
  'tests/register-workspace-skills.test.sh'
];
const CYCLE_GUARD_REQUIRED_FUNCS = ['begin', 'finish'];
const CYCLE_GUARD_REQUIRED_LOCK_CONST = 'recruit-cycle.lock';
const LINUX_FS_ALLOWLIST = new Set(['ext4', 'ext3', 'ext2', 'xfs', 'btrfs', 'tmpfs', 'overlay']);
const SECRET_FILENAME_RE = /^(?:\.env(?:\.|$)|credentials\b|secrets?\b|id_rsa\b|id_ed25519\b)|\.(?:pem|key|p12|pfx|kdbx)$/i;

function tarHeader(relPosix, size, mode) {
  let name = relPosix;
  let prefix = '';
  if (Buffer.byteLength(name, 'utf8') > 100) {
    const slash = name.lastIndexOf('/');
    if (slash <= 0) throw new Error(`Tar path too long: ${relPosix}`);
    prefix = name.slice(0, slash);
    name = name.slice(slash + 1);
    if (Buffer.byteLength(name, 'utf8') > 100 || Buffer.byteLength(prefix, 'utf8') > 155) {
      throw new Error(`Tar path exceeds ustar limits: ${relPosix}`);
    }
  }
  const header = Buffer.alloc(512, 0);
  const writeOctal = (offset, len, val) => {
    header.write(`${val.toString(8).padStart(len - 1, '0')}\0`, offset, len, 'ascii');
  };
  header.write(name, 0, 100, 'utf8');
  writeOctal(100, 8, mode);
  writeOctal(108, 8, 0);
  writeOctal(116, 8, 0);
  writeOctal(124, 12, size);
  writeOctal(136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = 0x30; // regular file '0'
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefix) header.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

async function collectAllowlistEntries(root, allowlist = WSL_SHELL_ALLOWLIST) {
  const canonicalRoot = await realpath(root);
  const files = [];
  const omittedDeleted = [];
  const visit = async (relPosix) => {
    if (!relPosix || relPosix.includes('..') || path.isAbsolute(relPosix)) {
      throw new Error(`Unsafe allowlist path: ${relPosix}`);
    }
    const base = path.posix.basename(relPosix);
    if (SECRET_FILENAME_RE.test(base)) {
      throw new Error(`Refusing credential-like file in allowlist: ${relPosix}`);
    }
    const full = path.join(canonicalRoot, ...relPosix.split('/'));
    if (!insideDir(canonicalRoot, full)) {
      throw new Error(`Allowlist path escapes root: ${relPosix}`);
    }
    let info;
    try {
      info = await lstat(full);
    } catch (err) {
      if (err.code === 'ENOENT') {
        omittedDeleted.push(relPosix);
        return;
      }
      throw err;
    }
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing symlink in working-tree allowlist: ${relPosix}`);
    }
    const real = await realpath(full);
    if (!insideDir(canonicalRoot, real)) {
      throw new Error(`Real path escapes root: ${relPosix}`);
    }
    if (info.isDirectory()) {
      const entries = (await readdir(real, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        if (SECRET_FILENAME_RE.test(entry.name)) {
          throw new Error(`Refusing credential-like file in working tree: ${relPosix}/${entry.name}`);
        }
        await visit(`${relPosix}/${entry.name}`);
      }
      return;
    }
    if (!info.isFile()) {
      throw new Error(`Allowlist entry is not a regular file: ${relPosix}`);
    }
    const bytes = await readFile(real);
    files.push({ relPosix, bytes, mode: relPosix.endsWith('.sh') ? 0o755 : 0o644 });
  };
  for (const entry of allowlist) {
    await visit(entry);
  }
  return { files, omittedDeleted };
}

function buildUstarBuffer(files) {
  const chunks = [];
  const manifestHasher = createHash('sha256');
  for (const file of files) {
    const fileHash = sha256(file.bytes);
    manifestHasher.update(`${file.relPosix}:${fileHash}\n`, 'utf8');
    chunks.push(tarHeader(file.relPosix, file.bytes.length, file.mode));
    chunks.push(file.bytes);
    const pad = (512 - (file.bytes.length % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return { tar: Buffer.concat(chunks), manifestSha256: manifestHasher.digest('hex') };
}

function sha256(input) {
  return createHash('sha256').update(input).digest('hex');
}

function insideDir(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function hasOneDriveSegment(targetPath) {
  return /[\\/]onedrive(?:[\\/]|$|-)/i.test(path.resolve(targetPath));
}

function hasSensitiveUserFolder(targetPath) {
  return /[\\/](?:desktop|documents|downloads|\.ssh|\.recruit-browser)(?:[\\/]|$)/i.test(path.resolve(targetPath));
}

async function walkExistingNoSymlinkAncestors(lexicalTarget, { errorPrefix, stopOnMissing = true }) {
  const parsed = path.parse(lexicalTarget);
  const relSegments = path.relative(parsed.root, lexicalTarget).split(path.sep).filter(Boolean);
  let cursor = parsed.root;
  let deepestExisting = parsed.root;
  const missingSegments = [];
  let sawMissing = false;
  let lastInfo = null;
  for (const seg of relSegments) {
    cursor = path.join(cursor, seg);
    if (sawMissing) {
      missingSegments.push(seg);
      continue;
    }
    let info;
    try {
      info = await lstat(cursor);
    } catch (err) {
      if (err.code === 'ENOENT' && stopOnMissing) {
        sawMissing = true;
        missingSegments.push(seg);
        continue;
      }
      throw err;
    }
    if (info.isSymbolicLink()) {
      throw new Error(`${errorPrefix}_SYMLINK_REJECTED: path segment is a symlink/junction: ${cursor}`);
    }
    const isLeaf = cursor === lexicalTarget;
    if (!isLeaf && !info.isDirectory()) {
      throw new Error(`${errorPrefix}_PARENT_NOT_DIR: ancestor path is not a directory: ${cursor}`);
    }
    deepestExisting = cursor;
    lastInfo = info;
  }
  return { deepestExisting, missingSegments, lastInfo };
}

async function resolveSafeExternalInputFile(rawFile, { repoRoot = REPO_ROOT, allowRepoInternal = false } = {}) {
  const lexicalTarget = path.resolve(rawFile);
  if (hasOneDriveSegment(lexicalTarget) || hasSensitiveUserFolder(lexicalTarget)) {
    throw new Error('FIXTURE_FORBIDDEN_LOCATION: --cycle-guard-fixture must not target OneDrive or sensitive user folders');
  }
  const repoReal = await realpath(repoRoot);
  if (!allowRepoInternal && (insideDir(repoReal, lexicalTarget) || insideDir(path.resolve(repoRoot), lexicalTarget))) {
    throw new Error('FIXTURE_INSIDE_REPO: --cycle-guard-fixture must be an external file outside the repo');
  }
  const { deepestExisting, lastInfo } = await walkExistingNoSymlinkAncestors(lexicalTarget, {
    errorPrefix: 'FIXTURE',
    stopOnMissing: false
  });
  if (!lastInfo || !lastInfo.isFile()) {
    throw new Error('FIXTURE_NOT_REGULAR_FILE: --cycle-guard-fixture must be a regular non-symlink file');
  }
  const realFile = await realpath(deepestExisting);
  if (hasOneDriveSegment(realFile) || hasSensitiveUserFolder(realFile)) {
    throw new Error('FIXTURE_FORBIDDEN_LOCATION: resolved --cycle-guard-fixture lands in OneDrive or a sensitive user folder');
  }
  if (!allowRepoInternal && insideDir(repoReal, realFile)) {
    throw new Error('FIXTURE_INSIDE_REPO: resolved --cycle-guard-fixture lands inside the repository root');
  }
  return { lexicalTarget, realFile, info: lastInfo };
}

async function resolveSafeNewEvidenceDir(rawDir, { repoRoot = REPO_ROOT, sandbox = null } = {}) {
  const lexicalTarget = path.resolve(rawDir);
  if (hasOneDriveSegment(lexicalTarget) || hasSensitiveUserFolder(lexicalTarget)) {
    throw new Error('EVIDENCE_FORBIDDEN_LOCATION: --evidence-dir must not target OneDrive or sensitive user folders');
  }
  const repoReal = await realpath(repoRoot);
  if (insideDir(repoReal, lexicalTarget) || insideDir(path.resolve(repoRoot), lexicalTarget)) {
    throw new Error('EVIDENCE_INSIDE_REPO: --evidence-dir must be outside the repository root');
  }
  if (sandbox && insideDir(sandbox, lexicalTarget)) {
    throw new Error('EVIDENCE_INSIDE_SANDBOX: --evidence-dir must be outside the disposable sandbox');
  }

  // Reject any pre-existing target (file, symlink, junction, or directory) to prevent overwriting old evidence
  try {
    await lstat(lexicalTarget);
    throw new Error('EVIDENCE_ALREADY_EXISTS: --evidence-dir already exists; pass a brand-new unique path to avoid overwriting prior evidence');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  // Walk every existing ancestor segment from filesystem root down and reject symlinks/junctions
  const { deepestExisting, missingSegments } = await walkExistingNoSymlinkAncestors(lexicalTarget, {
    errorPrefix: 'EVIDENCE',
    stopOnMissing: true
  });

  const realParent = await realpath(deepestExisting);
  const realCandidate = path.join(realParent, ...missingSegments);
  if (insideDir(repoReal, realCandidate)) {
    throw new Error('EVIDENCE_INSIDE_REPO: resolved --evidence-dir lands inside the repository root');
  }
  if (sandbox && insideDir(sandbox, realCandidate)) {
    throw new Error('EVIDENCE_INSIDE_SANDBOX: resolved --evidence-dir lands inside the disposable sandbox');
  }
  if (hasOneDriveSegment(realCandidate) || hasSensitiveUserFolder(realCandidate)) {
    throw new Error('EVIDENCE_FORBIDDEN_LOCATION: resolved --evidence-dir lands in OneDrive or a sensitive user folder');
  }

  return { lexicalTarget, deepestExisting, missingSegments, realCandidate };
}

async function createExclusiveEvidenceDir(rawDir, { repoRoot = REPO_ROOT, sandbox = null } = {}) {
  const plan = await resolveSafeNewEvidenceDir(rawDir, { repoRoot, sandbox });
  let cursor = plan.deepestExisting;
  for (const seg of plan.missingSegments) {
    cursor = path.join(cursor, seg);
    // Use recursive: false so each newly created segment (and especially the final leaf) fails with EEXIST on race
    await mkdir(cursor, { recursive: false });
  }
  return cursor;
}

function redact(text, replacements) {
  let out = String(text ?? '');
  for (const [raw, token] of replacements) {
    if (!raw) continue;
    const posix = raw.split(path.sep).join('/');
    for (const candidate of new Set([raw, posix, raw.replaceAll('/', '\\')])) {
      if (candidate) out = out.split(candidate).join(token);
    }
  }
  return out;
}

function buildIsolatedEnv(sandboxRoot) {
  const envRoot = path.join(sandboxRoot, 'env');
  const tmpDir = path.join(envRoot, 'tmp');
  const homeDir = path.join(envRoot, 'home');
  const configDir = path.join(envRoot, 'config');
  const dataDir = path.join(envRoot, 'data');
  const cacheDir = path.join(envRoot, 'cache');
  const appData = path.join(envRoot, 'appdata');
  const localAppData = path.join(envRoot, 'localappdata');
  // Strict allowlist of non-secret runtime vars instead of forwarding arbitrary host env
  const allowKeys = ['PATH', 'Path', 'PATHEXT', 'COMSPEC', 'ComSpec', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'windir', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'TERM'];
  const env = {};
  for (const k of allowKeys) {
    if (process.env[k] !== undefined && !STRIP_ENV_RE.test(k)) {
      env[k] = process.env[k];
    }
  }
  const parsedHome = path.parse(homeDir);
  const homeDrive = parsedHome.root.replace(/[\\/]+$/, '');
  const homePath = homeDir.slice(homeDrive.length) || path.sep;
  Object.assign(env, {
    HOME: homeDir,
    USERPROFILE: homeDir,
    ...(homeDrive ? { HOMEDRIVE: homeDrive, HOMEPATH: homePath } : {}),
    XDG_CONFIG_HOME: configDir,
    XDG_DATA_HOME: dataDir,
    XDG_CACHE_HOME: cacheDir,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    TMP: tmpDir,
    TEMP: tmpDir,
    TMPDIR: tmpDir,
    NO_COLOR: '1',
    RECRUITING_COPILOT_OFFLINE_VERIFY: '1'
  });
  return { env, homeDir, dirs: [tmpDir, homeDir, configDir, dataDir, cacheDir, appData, localAppData] };
}

export function evaluateNodeCheckOutput({ exitCode, stdout, shellExecuted = false, shellPassed = false }) {
  const guardrailsOk = /^PASS: repo guardrails \(0 violations\)$/m.test(stdout);
  const sectionNames = [
    { key: 'unit', heading: '==> 2/5 unit, CLI, UI, and sync tests' },
    { key: 'rounds', heading: '==> 3/5 rounds web behavior tests' },
    { key: 'deployUi', heading: '==> 4/5 deploy UI tests' }
  ];
  const sections = {};
  let allSectionsStrictOk = true;
  for (let i = 0; i < sectionNames.length; i++) {
    const startIdx = stdout.indexOf(sectionNames[i].heading);
    if (startIdx < 0) {
      sections[sectionNames[i].key] = { found: false, ok: false };
      allSectionsStrictOk = false;
      continue;
    }
    const nextHeadingIdx = stdout.indexOf('==> ', startIdx + sectionNames[i].heading.length);
    const slice = nextHeadingIdx >= 0 ? stdout.slice(startIdx, nextHeadingIdx) : stdout.slice(startIdx);
    const counts = {};
    for (const m of slice.matchAll(/^(?:ℹ|#)\s+(tests|pass|fail|cancelled|skipped|todo)\s+(\d+)\r?$/gm)) {
      counts[m[1]] = Number(m[2]);
    }
    const hasAll = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].every(k => Number.isInteger(counts[k]));
    const ok = hasAll
      && counts.tests > 0
      && counts.pass === counts.tests
      && counts.fail === 0
      && counts.cancelled === 0
      && counts.skipped === 0
      && counts.todo === 0;
    sections[sectionNames[i].key] = { found: true, hasAll, counts, ok };
    if (!ok) allSectionsStrictOk = false;
  }
  const nodeStepsOk = exitCode === 0 && guardrailsOk && allSectionsStrictOk;
  const allChecksPassed = nodeStepsOk && shellExecuted === true && shellPassed === true;
  return {
    ok: nodeStepsOk,
    guardrailsOk,
    sections,
    shellExecuted: shellExecuted === true,
    shellPassed: shellPassed === true,
    allChecksPassed
  };
}

export async function runIsolatedNodeCheck(root = REPO_ROOT, { evidenceDir = null } = {}) {
  const realHomeBefore = os.homedir();
  const realBusySentinel = path.join(realHomeBefore, '.recruit-browser', '__test_busy__.busy.json');
  let realBusyExistedBefore = false;
  try {
    await lstat(realBusySentinel);
    realBusyExistedBefore = true;
  } catch {
    realBusyExistedBefore = false;
  }

  let sandbox = null;
  try {
    sandbox = await mkdtemp(path.join(os.tmpdir(), 'rc-verify-check-sandbox-'));
    const { env, homeDir, dirs } = buildIsolatedEnv(sandbox);
    for (const dir of dirs) await mkdir(dir, { recursive: true });

    // Pre-flight fake HOME sentinel verification before running any test
    const probeHome = runCmd(process.execPath, ['-e', 'console.log(require("node:os").homedir())'], { cwd: root, env, timeout: 10000 });
    const observedFakeHome = probeHome.stdout.trim();
    const fakeHomeIsolated = probeHome.status === 0
      && path.resolve(observedFakeHome) === path.resolve(homeDir)
      && path.resolve(observedFakeHome) !== path.resolve(realHomeBefore);
    if (!fakeHomeIsolated) {
      return {
        ok: false,
        allChecksPassed: false,
        code: 'FAKE_HOME_ISOLATION_FAILED',
        observedMatchesExpected: path.resolve(observedFakeHome) === path.resolve(homeDir),
        differsFromRealHome: path.resolve(observedFakeHome) !== path.resolve(realHomeBefore)
      };
    }

    // Write a canary file inside fake HOME and verify mirror.test.mjs writes .recruit-browser in fake HOME
    const checkAll = runCmd(process.execPath, ['scripts/check-all.mjs', '--skip-shell'], {
      cwd: root,
      env,
      timeout: 300000
    });
    const combined = `${checkAll.stdout}\n${checkAll.stderr}`;
    let fakeBusyDirCreated = false;
    try {
      fakeBusyDirCreated = (await lstat(path.join(homeDir, '.recruit-browser'))).isDirectory();
    } catch {
      fakeBusyDirCreated = false;
    }
    let realBusyExistedAfter = false;
    try {
      await lstat(realBusySentinel);
      realBusyExistedAfter = true;
    } catch {
      realBusyExistedAfter = false;
    }

    const evaluated = evaluateNodeCheckOutput({
      exitCode: checkAll.status,
      stdout: combined,
      shellExecuted: false,
      shellPassed: false
    });
    const isolationProof = {
      fakeHomeSentinelOk: fakeHomeIsolated,
      fakeBusyDirCreatedInSandbox: fakeBusyDirCreated,
      realBusySentinelUntouched: realBusyExistedBefore === realBusyExistedAfter
    };
    const result = {
      ...evaluated,
      ok: evaluated.ok && isolationProof.fakeHomeSentinelOk && isolationProof.fakeBusyDirCreatedInSandbox && isolationProof.realBusySentinelUntouched,
      exitCode: checkAll.status,
      durationMs: checkAll.durationMs,
      isolationProof
    };

    if (evidenceDir) {
      const redacted = redact(combined, [[REPO_ROOT, '<repo>'], [sandbox, '<sandbox>'], [homeDir, '<fake-home>']]);
      await writeFile(path.join(evidenceDir, 'node-check.log'), `${redacted}\n`, 'utf8');
      await writeFile(path.join(evidenceDir, 'node-check.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    }
    return result;
  } finally {
    if (sandbox) {
      await rm(sandbox, { recursive: true, force: true });
    }
  }
}

function runCmd(cmd, args, { cwd = REPO_ROOT, env = process.env, timeout = 30000 } = {}) {
  const started = Date.now();
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024
  });
  return {
    status: res.error ? -1 : (res.status ?? 1),
    stdout: res.stdout ?? '',
    stderr: res.error ? `${res.stderr ?? ''}\n${res.error.message}`.trim() : (res.stderr ?? ''),
    durationMs: Date.now() - started
  };
}

function parseJsonSafe(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function listCanonicalSkills(root) {
  const skillsDir = path.join(root, 'skills');
  let entries;
  try {
    entries = await readdir(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const result = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillMd = path.join(skillsDir, entry.name, 'SKILL.md');
    try {
      const info = await lstat(skillMd);
      if (info.isFile()) result.push(entry.name);
    } catch {
      // skip dirs without SKILL.md
    }
  }
  return result.sort();
}

export async function checkHostParity(root = REPO_ROOT) {
  const skills = await listCanonicalSkills(root);
  const issues = [];
  const records = [];

  if (skills.length === 0) {
    issues.push({ code: 'NO_CANONICAL_SKILLS', message: 'No canonical skills/*/SKILL.md found' });
  }

  for (const skill of skills) {
    const expectedTarget = `../../skills/${skill}`;
    const canonicalSkillMd = path.join(root, 'skills', skill, 'SKILL.md');
    const canonicalHash = sha256((await readFile(canonicalSkillMd, 'utf8')).replaceAll('\r\n', '\n'));
    const perHost = [];

    for (const hostRoot of HOST_ROOTS) {
      const entryPath = path.join(root, hostRoot, skill);
      let info;
      try {
        info = await lstat(entryPath);
      } catch (err) {
        if (err.code === 'ENOENT') {
          issues.push({ code: 'HOST_ENTRY_MISSING', skill, host: hostRoot, message: `${hostRoot}/${skill} missing` });
          perHost.push({ host: hostRoot, mode: 'missing', ok: false });
          continue;
        }
        throw err;
      }

      if (info.isSymbolicLink()) {
        const target = await readlink(entryPath);
        const normalizedTarget = target.split(path.sep).join('/');
        let resolvedMatch = false;
        try {
          const resolvedMd = path.join(entryPath, 'SKILL.md');
          const resolvedHash = sha256((await readFile(resolvedMd, 'utf8')).replaceAll('\r\n', '\n'));
          resolvedMatch = resolvedHash === canonicalHash;
        } catch {
          resolvedMatch = false;
        }
        const ok = normalizedTarget === expectedTarget && resolvedMatch;
        if (!ok) {
          issues.push({
            code: 'HOST_SYMLINK_DRIFT',
            skill,
            host: hostRoot,
            message: `${hostRoot}/${skill} symlink mismatch (target=${normalizedTarget}, expected=${expectedTarget}, contentMatch=${resolvedMatch})`
          });
        }
        perHost.push({
          host: hostRoot,
          mode: 'symlink',
          target: normalizedTarget,
          hash: sha256(normalizedTarget),
          contentMatch: resolvedMatch,
          ok
        });
      } else if (info.isFile()) {
        const text = (await readFile(entryPath, 'utf8')).trim().replaceAll('\r\n', '\n');
        const ok = text === expectedTarget;
        if (!ok) {
          issues.push({
            code: 'HOST_RELFILE_DRIFT',
            skill,
            host: hostRoot,
            message: `${hostRoot}/${skill} relative pointer drift (actual="${text}", expected="${expectedTarget}")`
          });
        }
        perHost.push({
          host: hostRoot,
          mode: 'relfile',
          target: text,
          hash: sha256(text),
          ok
        });
      } else if (info.isDirectory()) {
        const hostMd = path.join(entryPath, 'SKILL.md');
        let dirHash = null;
        let ok = false;
        try {
          dirHash = sha256((await readFile(hostMd, 'utf8')).replaceAll('\r\n', '\n'));
          ok = dirHash === canonicalHash;
        } catch {
          ok = false;
        }
        if (!ok) {
          issues.push({
            code: 'HOST_COPY_DRIFT',
            skill,
            host: hostRoot,
            message: `${hostRoot}/${skill}/SKILL.md differs from canonical skills/${skill}/SKILL.md`
          });
        }
        perHost.push({
          host: hostRoot,
          mode: 'directory',
          target: 'copy',
          hash: dirHash,
          ok
        });
      }
    }

    const present = perHost.filter(item => item.mode !== 'missing');
    if (present.length === HOST_ROOTS.length) {
      const ref = present[0];
      for (const other of present.slice(1)) {
        if (other.mode !== ref.mode || other.hash !== ref.hash) {
          issues.push({
            code: 'HOST_SET_DRIFT',
            skill,
            message: `Cross-host drift for ${skill}: ${ref.host}(${ref.mode}:${ref.hash?.slice(0, 8)}) != ${other.host}(${other.mode}:${other.hash?.slice(0, 8)})`
          });
        }
      }
    }

    const cmdName = COMMAND_ALIAS[skill] ?? skill;
    const cmdFile = path.join(root, 'commands', `${cmdName}.md`);
    let commandExists = false;
    try {
      commandExists = (await lstat(cmdFile)).isFile();
    } catch {
      commandExists = false;
    }
    if (!commandExists) {
      issues.push({ code: 'COMMAND_MISSING', skill, command: `commands/${cmdName}.md`, message: `Missing commands/${cmdName}.md` });
    }

    records.push({ skill, command: `commands/${cmdName}.md`, commandExists, hosts: perHost });
  }

  return {
    ok: issues.length === 0,
    skillsChecked: skills.length,
    hostRoots: HOST_ROOTS,
    issues,
    records
  };
}

export async function runDoctor(root = REPO_ROOT) {
  const checks = [];
  const add = (name, ok, detail, severity = 'error') => checks.push({ name, ok, severity, detail });

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  add('node-version', nodeMajor >= 22, { version: process.version, required: '>=22' });

  const gitRes = runCmd('git', ['--version'], { cwd: root });
  add('git-available', gitRes.status === 0, { version: gitRes.stdout.trim() || gitRes.stderr.trim() });

  const shRes = runCmd('sh', ['-c', 'exit 0'], { cwd: root });
  add(
    'posix-sh-in-path',
    shRes.status === 0,
    {
      available: shRes.status === 0,
      note: shRes.status === 0
        ? 'sh available for POSIX shell tests'
        : 'sh not in PATH; run verify-offline.mjs check (runs isolated Node steps 1-4 + WSL Linux ext4 shell step 5)'
    },
    'warn'
  );

  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
  const plugin = JSON.parse(await readFile(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  const versionsMatch = pkg.version === lock.version && pkg.version === lock.packages?.['']?.version && pkg.version === plugin.version;
  add('version-sync', versionsMatch, {
    package: pkg.version,
    lock: lock.version,
    lockRoot: lock.packages?.['']?.version,
    plugin: plugin.version
  });

  const dirtyRoot = [];
  for (const entry of FORBIDDEN_ROOT_ENTRIES) {
    try {
      await lstat(path.join(root, entry));
      dirtyRoot.push(entry);
    } catch {
      // clean
    }
  }
  add('template-root-clean', dirtyRoot.length === 0, { forbiddenPresent: dirtyRoot });

  const guardrails = checkRepoGuardrails(root);
  add('repo-guardrails', guardrails.ok, { violations: guardrails.violations.length });

  const parity = await checkHostParity(root);
  add('host-parity', parity.ok, { skillsChecked: parity.skillsChecked, issues: parity.issues.length });

  let cycleGuardShipped = false;
  try {
    await lstat(path.join(root, 'skills', 'recruit-daily', 'scripts', 'cycle_guard.py'));
    cycleGuardShipped = true;
  } catch {
    cycleGuardShipped = false;
  }
  add(
    'cycle-guard-extension',
    true,
    {
      bundledInRepo: cycleGuardShipped,
      note: cycleGuardShipped
        ? 'present'
        : 'NOT shipped in this repository; OneDrive/production extensions are intentionally excluded'
    },
    'info'
  );

  const headRes = runCmd('git', ['rev-parse', 'HEAD'], { cwd: root });
  const branchRes = runCmd('git', ['branch', '--show-current'], { cwd: root });
  const ok = checks.every(item => item.ok || item.severity !== 'error');
  return {
    ok,
    repoHead: headRes.status === 0 ? headRes.stdout.trim() : 'unknown',
    branch: branchRes.status === 0 ? branchRes.stdout.trim() : 'detached',
    checks
  };
}

function makeSyntheticContext({ extraLines = 0, jdPath = '01-jd/eng-be.md', internalPath = '01-jd/_internal/eng-be.md' } = {}) {
  const lines = [
    '# 合成离线验证工作区',
    '',
    '## 公司与业务背景',
    '纯虚构离线验证样本，不含任何真实公司或候选人数据。',
    '',
    '## 在招岗位与优先级',
    '| role_id | 岗位 | 优先级 | 状态 | 对外 JD | 对内档案 | 最近变更 |',
    '|---|---|---|---|---|---|---|',
    `| ENG-BE | 合成后端岗 | 最高 | 在招 | ${jdPath} | ${internalPath} | 2026-12-01 初始化 |`,
    '| ART-TA | 合成技术美术岗 | 常规 | 在招 | 01-jd/art-ta.md | 01-jd/_internal/art-ta.md | 2026-12-01 初始化 |',
    '| OLD-DEV | 合成旧研发岗 | 停 | 暂停 | — | — | 2026-12-01 暂停 |',
    ''
  ];
  for (let i = 0; i < extraLines; i++) {
    lines.push(`合成预算填充行 ${String(i + 1).padStart(3, '0')} —— 仅用于验证上下文体积与行数阈值告警。`);
  }
  return `${lines.join('\n')}\n`;
}

function makeSyntheticInternal({ extraLines = 0 } = {}) {
  const lines = [
    '# 合成岗位对内档案',
    '',
    '## 当前搜索词卡片',
    '- 有效词：合成后端、分布式缓存',
    '- 无效词：纯前端',
    '- 积极信号：高并发实操',
    '- 拒绝模式：无后端经验',
    ''
  ];
  for (let i = 0; i < extraLines; i++) {
    lines.push(`合成对内档案填充行 ${String(i + 1).padStart(3, '0')} —— 仅用于验证对内档案预算告警。`);
  }
  return `${lines.join('\n')}\n`;
}

async function seedSyntheticWorkspace(ws) {
  await mkdir(path.join(ws, '01-jd', '_internal', 'logs'), { recursive: true });
  await mkdir(path.join(ws, '02-sourcing'), { recursive: true });
  await mkdir(path.join(ws, '_shared'), { recursive: true });
  await mkdir(path.join(ws, 'docs'), { recursive: true });
  await writeFile(path.join(ws, 'CONTEXT.md'), makeSyntheticContext(), 'utf8');
  await writeFile(path.join(ws, '01-jd', 'eng-be.md'), '# 合成后端 JD\n', 'utf8');
  await writeFile(path.join(ws, '01-jd', 'art-ta.md'), '# 合成技术美术 JD\n', 'utf8');
  await writeFile(path.join(ws, '01-jd', '_internal', 'eng-be.md'), makeSyntheticInternal(), 'utf8');
  await writeFile(path.join(ws, '01-jd', '_internal', 'art-ta.md'), makeSyntheticInternal(), 'utf8');
  await writeFile(path.join(ws, 'docs', 'CHANGELOG.md'), '# CHANGELOG\n\n- 2026-12-01 初始化合成工作区\n', 'utf8');
  await writeFile(
    path.join(ws, '_shared', 'recruit-board.config.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      statusStages: { '已放弃-offer后未入职': 'ended' },
      roleAliases: { '旧合成后端': '合成后端岗' }
    }, null, 2)}\n`,
    'utf8'
  );
  const initialCsv = serializeCSV(
    LEDGER_COLUMNS,
    [
      ['1', '合成甲', '旧合成后端', '5年合成后端', 'A', '已回复', '20261201synth', '', '初始记录'],
      ['2', '合成乙', '合成后端岗', '4年合成后端', 'B', '已排除', '20261201synth', '', '终态保护样本']
    ],
    { bom: true, eol: '\r\n' }
  );
  await writeFile(path.join(ws, '02-sourcing', 'dedup-ledger.csv'), initialCsv, 'utf8');
  return initialCsv;
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (key === 'keep-sandbox' || key === 'with-wsl') {
      flags[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      throw new Error(`Missing value for --${key}`);
    }
    flags[key] = next;
    i++;
  }
  return { command: positionals[0] ?? 'doctor', flags };
}

function findPython() {
  for (const bin of ['python3', 'python']) {
    const res = runCmd(bin, ['-B', '-c', 'import sys; print(sys.version_info[0])'], { timeout: 10000 });
    if (res.status === 0 && Number(res.stdout.trim()) >= 3) return bin;
  }
  return null;
}

export async function verifyCycleGuardContract(filePath, { sandboxDir = null, allowRepoInternal = false } = {}) {
  const { realFile, info } = await resolveSafeExternalInputFile(filePath, { repoRoot: REPO_ROOT, allowRepoInternal });

  const handle = await open(realFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let rawBytes;
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error('FIXTURE_CHANGED: --cycle-guard-fixture changed during open; aborting read');
    }
    rawBytes = await handle.readFile();
  } finally {
    await handle.close();
  }

  let target = realFile;
  if (sandboxDir) {
    target = path.join(sandboxDir, 'cycle-guard-contract', path.basename(realFile));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, rawBytes);
  }

  const hash = sha256(rawBytes);

  const pythonBin = findPython();
  if (!pythonBin) {
    return {
      ok: false,
      code: 'PYTHON_UNAVAILABLE',
      scope: 'external-optional-contract-only',
      budgetCoverageVerified: false,
      sha256Prefix: hash.slice(0, 12),
      message: 'Python 3 is required to statically parse cycle_guard syntax (ast.parse, zero execution).'
    };
  }

  const astCheck = runCmd(
    pythonBin,
    [
      '-B',
      '-c',
      [
        'import ast, json, sys',
        'src = open(sys.argv[1], "r", encoding="utf-8").read()',
        'try:',
        '    tree = ast.parse(src, filename=sys.argv[1])',
        'except SyntaxError as exc:',
        '    print(json.dumps({"syntaxValid": False, "line": exc.lineno, "msg": exc.msg}))',
        '    sys.exit(2)',
        'docstring_nodes = set()',
        'for node in ast.walk(tree):',
        '    if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):',
        '        if node.body and isinstance(node.body[0], ast.Expr) and isinstance(node.body[0].value, ast.Constant) and isinstance(node.body[0].value.value, str):',
        '            docstring_nodes.add(id(node.body[0].value))',
        'defined_funcs = sorted({n.name for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))})',
        'lock_consts = sorted({n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in docstring_nodes and "recruit-cycle.lock" in n.value})',
        'print(json.dumps({"syntaxValid": True, "definedFunctions": defined_funcs, "lockConstants": lock_consts}))'
      ].join('\n'),
      target
    ],
    { timeout: 10000 }
  );
  const astJson = parseJsonSafe(astCheck.stdout) ?? { syntaxValid: false, msg: astCheck.stderr.trim() || 'parse failed' };
  if (astCheck.status !== 0 || !astJson.syntaxValid) {
    return {
      ok: false,
      code: 'CONTRACT_SYNTAX_ERROR',
      scope: 'external-optional-contract-only',
      budgetCoverageVerified: false,
      sha256Prefix: hash.slice(0, 12),
      syntaxValid: false,
      syntaxError: astJson
    };
  }

  const definedFuncs = Array.isArray(astJson.definedFunctions) ? astJson.definedFunctions : [];
  const lockConstants = Array.isArray(astJson.lockConstants) ? astJson.lockConstants : [];
  const missingFunctions = CYCLE_GUARD_REQUIRED_FUNCS.filter(fn => !definedFuncs.includes(fn));
  const hasLockConstant = lockConstants.length > 0;
  if (missingFunctions.length > 0 || !hasLockConstant) {
    return {
      ok: false,
      code: 'CONTRACT_DEFINITIONS_MISSING',
      scope: 'external-optional-contract-only',
      budgetCoverageVerified: false,
      sha256Prefix: hash.slice(0, 12),
      syntaxValid: true,
      definedFunctions: definedFuncs,
      missingFunctions,
      hasLockConstant,
      requiredLockConstant: CYCLE_GUARD_REQUIRED_LOCK_CONST,
      note: 'Comments, docstrings, or placeholders cannot satisfy the AST contract; real def begin/finish and a non-docstring recruit-cycle.lock string constant are required.'
    };
  }

  return {
    ok: true,
    code: 'CONTRACT_STATIC_OK',
    scope: 'external-optional-contract-only',
    budgetCoverageVerified: false,
    sha256Prefix: hash.slice(0, 12),
    syntaxValid: true,
    definedFunctions: definedFuncs,
    missingFunctions: [],
    hasLockConstant: true,
    lockConstantCount: lockConstants.length,
    note: 'Static Python AST check of real function defs (begin/finish) and non-docstring recruit-cycle.lock string constants only; does NOT execute the script or verify runtime daily-budget enforcement.'
  };
}

export function evaluateWslShellOutcome({ exitCode, stdout, wslWorkDir, wslCleaned }) {
  const installExitMatch = stdout.match(/^INSTALL_TEST_EXIT=(\d+)$/m);
  const registerExitMatch = stdout.match(/^REGISTER_TEST_EXIT=(\d+)$/m);
  const installDependenciesExit = installExitMatch ? Number(installExitMatch[1]) : null;
  const registerWorkspaceSkillsExit = registerExitMatch ? Number(registerExitMatch[1]) : null;
  const installDependenciesPassed = /^PASS: install-dependencies$/m.test(stdout);
  const registerWorkspaceSkillsPassed = /^PASS: register-workspace-skills$/m.test(stdout);
  const sentinelPassed = /^WSL_SHELL_PASS=1$/m.test(stdout);
  const workDirCaptured = typeof wslWorkDir === 'string' && wslWorkDir.trim().length > 0;
  const cleanupVerified = wslCleaned === true;
  const ok = exitCode === 0
    && installDependenciesExit === 0
    && installDependenciesPassed
    && registerWorkspaceSkillsExit === 0
    && registerWorkspaceSkillsPassed
    && sentinelPassed
    && workDirCaptured
    && cleanupVerified;
  return {
    ok,
    installDependenciesExit,
    installDependenciesPassed,
    registerWorkspaceSkillsExit,
    registerWorkspaceSkillsPassed,
    sentinelPassed,
    workDirCaptured,
    wslWorkDirRemoved: wslCleaned
  };
}

export async function runWslShell(root = REPO_ROOT, { evidenceDir = null } = {}) {
  const probe = runCmd('wsl', ['-e', 'sh', '-c', 'df -T /tmp | tail -n 1'], { cwd: root, timeout: 60000 });
  if (probe.status !== 0) {
    return {
      ok: false,
      code: 'WSL_UNAVAILABLE',
      detail: probe.stderr.trim() || probe.stdout.trim() || 'wsl command failed'
    };
  }
  const dfLine = probe.stdout.trim().split(/\r?\n/).pop() ?? '';
  const fields = dfLine.split(/\s+/);
  const fsType = fields[1] ?? '';
  const mountPoint = fields[fields.length - 1] ?? '';
  if (!LINUX_FS_ALLOWLIST.has(fsType) || mountPoint.startsWith('/mnt/')) {
    return {
      ok: false,
      code: 'WSL_TMP_NOT_LINUX_FS',
      fsType,
      mountPoint,
      note: 'Refusing to run symlink shell tests on /mnt/* or non-Linux filesystem.'
    };
  }

  const { files, omittedDeleted } = await collectAllowlistEntries(root, WSL_SHELL_ALLOWLIST);
  if (files.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_ALLOWLIST',
      detail: 'No readable working-tree files found in allowlist.'
    };
  }
  const { tar, manifestSha256 } = buildUstarBuffer(files);

  const wslScript = [
    'set -eu',
    'work=$(mktemp -d /tmp/rc-verify-wsl.XXXXXX)',
    'cleanup() { rm -rf "$work"; }',
    'trap cleanup EXIT HUP INT TERM',
    'mkdir -p "$work/repo" "$work/home" "$work/tmp" "$work/config"',
    'tar -xf - -C "$work/repo"',
    'ln -s "$work/repo/tests/install-dependencies.test.sh" "$work/symcheck"',
    'test -L "$work/symcheck"',
    'rm -f "$work/symcheck"',
    'cd "$work/repo"',
    'export HOME="$work/home" TMPDIR="$work/tmp" XDG_CONFIG_HOME="$work/config"',
    'printf "WSL_WORKDIR=%s\\n" "$work"',
    'printf "==> install-dependencies.test.sh\\n"',
    'install_rc=0',
    'sh tests/install-dependencies.test.sh || install_rc=$?',
    'printf "INSTALL_TEST_EXIT=%s\\n" "$install_rc"',
    'printf "==> register-workspace-skills.test.sh\\n"',
    'register_rc=0',
    'sh tests/register-workspace-skills.test.sh || register_rc=$?',
    'printf "REGISTER_TEST_EXIT=%s\\n" "$register_rc"',
    'if [ "$install_rc" -eq 0 ] && [ "$register_rc" -eq 0 ]; then',
    '  printf "WSL_SHELL_PASS=1\\n"',
    'else',
    '  exit 1',
    'fi'
  ].join('\n');

  const started = Date.now();
  const execRes = spawnSync('wsl', ['-e', 'sh', '-c', wslScript], {
    input: tar,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    timeout: 120000
  });
  const stdout = execRes.stdout ? execRes.stdout.toString('utf8') : '';
  const stderr = execRes.stderr ? execRes.stderr.toString('utf8') : '';
  const exitCode = execRes.error ? -1 : (execRes.status ?? 1);
  const workDirMatch = stdout.match(/^WSL_WORKDIR=(.+)$/m);
  const wslWorkDir = workDirMatch ? workDirMatch[1].trim() : null;
  let wslCleaned = null;
  if (wslWorkDir) {
    const checkGone = runCmd('wsl', ['-e', 'sh', '-c', `test ! -e "$1"`, '--', wslWorkDir], { timeout: 15000 });
    wslCleaned = checkGone.status === 0;
  }

  const outcome = evaluateWslShellOutcome({ exitCode, stdout, wslWorkDir, wslCleaned });
  const result = {
    ...outcome,
    source: 'working-tree-allowlist',
    fsType,
    mountPoint,
    allowlistRoots: WSL_SHELL_ALLOWLIST.length,
    fileCount: files.length,
    omittedDeleted,
    manifestSha256Prefix: manifestSha256.slice(0, 12),
    exitCode,
    durationMs: Date.now() - started
  };

  if (evidenceDir) {
    await mkdir(evidenceDir, { recursive: true });
    const redactedOut = redact(
      `=== STDOUT ===\n${stdout}\n=== STDERR ===\n${stderr}\n`,
      [[REPO_ROOT, '<repo>'], [wslWorkDir ?? '', '<wsl-sandbox>']]
    );
    await writeFile(path.join(evidenceDir, 'wsl-shell.log'), redactedOut, 'utf8');
    await writeFile(path.join(evidenceDir, 'wsl-shell.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }

  return result;
}

async function runSuite(flags) {
  const startedAt = new Date().toISOString();

  // Validate caller-supplied paths BEFORE creating any sandbox or evidence directory
  let evidenceDir = null;
  let evidenceCreatedByUs = false;
  if (flags['evidence-dir']) {
    await resolveSafeNewEvidenceDir(flags['evidence-dir'], { repoRoot: REPO_ROOT });
  }
  if (flags['cycle-guard-fixture']) {
    await resolveSafeExternalInputFile(flags['cycle-guard-fixture'], { repoRoot: REPO_ROOT });
  }

  let sandbox = null;
  const steps = [];
  let summaryMeta = { repoHead: 'unknown', branch: 'unknown' };

  try {
    sandbox = await mkdtemp(path.join(os.tmpdir(), 'rc-verify-sandbox-'));
    if (flags['evidence-dir']) {
      evidenceDir = await createExclusiveEvidenceDir(flags['evidence-dir'], { repoRoot: REPO_ROOT, sandbox });
    } else {
      evidenceDir = await mkdtemp(path.join(os.tmpdir(), 'rc-verify-evidence-'));
      evidenceCreatedByUs = true;
    }

    const replacements = [
      [REPO_ROOT, '<repo>'],
      [sandbox, '<sandbox>'],
      [evidenceDir, '<evidence>']
    ];
    const { env, dirs } = buildIsolatedEnv(sandbox);
    for (const dir of dirs) await mkdir(dir, { recursive: true });

    const recordStep = async (name, status, detail, logText = '') => {
      const safeDetail = JSON.parse(redact(JSON.stringify(detail), replacements));
      steps.push({ name, status, detail: safeDetail });
      if (logText) {
        await writeFile(path.join(evidenceDir, `${name}.log`), `${redact(logText, replacements)}\n`, 'utf8');
      }
    };

    const ledgerScript = path.join(REPO_ROOT, 'skills', 'recruit-board', 'scripts', 'ledger.mjs');
    const workspaceScript = path.join(REPO_ROOT, 'skills', 'recruit-board', 'scripts', 'workspace.mjs');
    const roleContextScript = path.join(REPO_ROOT, 'skills', 'recruit-board', 'scripts', 'role-context.mjs');
    const runNode = (args) => runCmd(process.execPath, args, { cwd: REPO_ROOT, env });
    // 1. Doctor
    const doctor = await runDoctor(REPO_ROOT);
    summaryMeta = { repoHead: doctor.repoHead, branch: doctor.branch };
    await recordStep('01-doctor', doctor.ok ? 'pass' : 'fail', doctor, JSON.stringify(doctor, null, 2));

    // 2. Host parity (3 sets relative-path files & drift detection)
    const parity = await checkHostParity(REPO_ROOT);
    await recordStep(
      '02-host-parity',
      parity.ok ? 'pass' : 'fail',
      { skillsChecked: parity.skillsChecked, hostRoots: parity.hostRoots, issues: parity.issues },
      JSON.stringify(parity, null, 2)
    );

    // 3. Synthetic workspace positive journey: ledger CLI + role-context + workspace validate
    const ws = path.join(sandbox, 'ws-ledger');
    const initialCsv = await seedSyntheticWorkspace(ws);
    const csvPath = path.join(ws, '02-sourcing', 'dedup-ledger.csv');

    const statusesRes = runNode([ledgerScript, 'statuses', '--workspace', ws]);
    const statusesJson = parseJsonSafe(statusesRes.stdout);
    const statusesOk = statusesRes.status === 0
      && Array.isArray(statusesJson?.statuses)
      && statusesJson.statuses.length === CANONICAL_LEDGER_STATUSES.length
      && statusesJson.statuses.every(s => s.stage !== 'unclassified');

    const dryRunRes = runNode([
      ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE',
      '--name', '合成预演丙', '--status', '初筛通过', '--bg', '3年合成', '--dry-run'
    ]);
    const dryRunJson = parseJsonSafe(dryRunRes.stdout);
    const csvAfterDryRun = await readFile(csvPath, 'utf8');
    let runtimeExistsAfterDryRun = false;
    try {
      await lstat(path.join(ws, 'runtime'));
      runtimeExistsAfterDryRun = true;
    } catch {
      runtimeExistsAfterDryRun = false;
    }
    const dryRunOk = dryRunRes.status === 0
      && dryRunJson?.dryRun === true
      && csvAfterDryRun === initialCsv
      && !runtimeExistsAfterDryRun;

    const insertRes = runNode([
      ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE',
      '--name', '合成丙', '--status', '初筛通过', '--bg', '6年合成后端',
      '--rating', '⭐⭐⭐', '--round', '20261201synth', '--note', '离线验证新增'
    ]);
    const insertJson = parseJsonSafe(insertRes.stdout);
    const savedBytes = await readFile(csvPath);
    const hasBom = savedBytes[0] === 0xef && savedBytes[1] === 0xbb && savedBytes[2] === 0xbf;
    const savedText = savedBytes.toString('utf8');
    const hasCrlf = savedText.includes('\r\n');
    const parsedAfterInsert = parseCSV(savedText);
    const insertOk = insertRes.status === 0
      && insertJson?.action === 'insert'
      && insertJson?.canonicalRole === '合成后端岗'
      && Boolean(insertJson?.backup)
      && hasBom && hasCrlf
      && parsedAfterInsert.length === 3;

    const lookupRes = runNode([ledgerScript, 'lookup', '--workspace', ws, '--name', '合成甲', '--role-id', 'ENG-BE']);
    const lookupJson = parseJsonSafe(lookupRes.stdout);
    const lookupOk = lookupRes.status === 0 && lookupJson?.count === 1 && lookupJson.matches[0]?.rawRole === '旧合成后端';

    const aliasUpdateRes = runNode([
      ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE',
      '--name', '合成甲', '--status', '已约谈', '--note', '跨别名追记'
    ]);
    const aliasUpdateJson = parseJsonSafe(aliasUpdateRes.stdout);
    const aliasUpdateOk = aliasUpdateRes.status === 0
      && aliasUpdateJson?.action === 'update'
      && aliasUpdateJson?.rawRole === '旧合成后端'
      && aliasUpdateJson?.row?.note === '初始记录；跨别名追记';

    const roleCtxRes = runNode([roleContextScript, '--workspace', ws, '--role', 'ENG-BE', '--format', 'json']);
    const roleCtxJson = parseJsonSafe(roleCtxRes.stdout);
    const roleCtxOk = roleCtxRes.status === 0 && roleCtxJson?.role?.roleId === 'ENG-BE';

    const positiveOk = statusesOk && dryRunOk && insertOk && lookupOk && aliasUpdateOk && roleCtxOk;
    await recordStep(
      '03-ledger-positive',
      positiveOk ? 'pass' : 'fail',
      { statusesOk, dryRunOk, runtimeExistsAfterDryRun, insertOk, hasBom, hasCrlf, lookupOk, aliasUpdateOk, roleCtxOk },
      JSON.stringify({ statusesExit: statusesRes.status, dryRunExit: dryRunRes.status, insertExit: insertRes.status, lookupExit: lookupRes.status, aliasUpdateExit: aliasUpdateRes.status, roleCtxExit: roleCtxRes.status }, null, 2)
    );

    // 4. Fault-injection negatives & recovery (all inside disposable sandbox)
    // 4a. Invalid free-text status
    const beforeInvalid = await readFile(csvPath, 'utf8');
    const badStatusRes = runNode([ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE', '--name', '合成丙', '--status', '已排除-学历不符']);
    const badStatusErr = parseJsonSafe(badStatusRes.stderr);
    const afterInvalid = await readFile(csvPath, 'utf8');
    const negInvalidOk = badStatusRes.status === 1 && badStatusErr?.error?.code === 'LEDGER_STATUS_INVALID' && beforeInvalid === afterInvalid;
    await recordStep('04a-neg-invalid-status', negInvalidOk ? 'pass' : 'fail', {
      exitCode: badStatusRes.status,
      errorCode: badStatusErr?.error?.code ?? null,
      csvUnchanged: beforeInvalid === afterInvalid
    }, badStatusRes.stderr);

    // 4b. Terminal status protection & explicit --force-update recovery
    const termBlockRes = runNode([ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE', '--name', '合成乙', '--status', '已回复']);
    const termBlockErr = parseJsonSafe(termBlockRes.stderr);
    const termForceRes = runNode([ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE', '--name', '合成乙', '--status', '已回复', '--force-update', '--note', '合成恢复测试']);
    const negTerminalOk = termBlockRes.status === 3 && termBlockErr?.error?.code === 'LEDGER_TERMINAL_BLOCKED' && termForceRes.status === 0;
    await recordStep('04b-neg-terminal-protection', negTerminalOk ? 'pass' : 'fail', {
      blockedExitCode: termBlockRes.status,
      blockedErrorCode: termBlockErr?.error?.code ?? null,
      forceRecoveryExitCode: termForceRes.status
    }, `BLOCKED(${termBlockRes.status}): ${termBlockRes.stderr}\nFORCE(${termForceRes.status}): ${termForceRes.stdout}`);

    // 4c. Duplicate rows conflict & recovery
    const dupCsvBackup = await readFile(csvPath, 'utf8');
    const dupRows = parseCSV(dupCsvBackup);
    dupRows.push(['99', '合成重复', '合成后端岗', '3年', 'B', '待初筛', '20261201synth', '', 'dup1']);
    dupRows.push(['100', '合成重复', '合成后端岗', '3年', 'B', '待初筛', '20261201synth', '', 'dup2']);
    await writeFile(csvPath, serializeCSV(LEDGER_COLUMNS, dupRows, { bom: true, eol: '\r\n' }), 'utf8');
    const dupRes = runNode([ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE', '--name', '合成重复', '--status', '初筛通过']);
    const dupErr = parseJsonSafe(dupRes.stderr);
    await writeFile(csvPath, dupCsvBackup, 'utf8');
    const dupRecoverRes = runNode([ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE', '--name', '合成重复', '--status', '初筛通过', '--bg', '3年合成']);
    const negDupOk = dupRes.status === 2 && dupErr?.error?.code === 'LEDGER_DUPLICATE_EXISTS' && dupRecoverRes.status === 0;
    await recordStep('04c-neg-duplicate-rows', negDupOk ? 'pass' : 'fail', {
      conflictExitCode: dupRes.status,
      conflictErrorCode: dupErr?.error?.code ?? null,
      recoveryExitCode: dupRecoverRes.status
    }, `DUP(${dupRes.status}): ${dupRes.stderr}\nRECOVER(${dupRecoverRes.status}): ${dupRecoverRes.stdout}`);

    // 4d. Real in-repo ledger lock contention via withWorkspaceLock + conflict preservation & recovery
    const csvBeforeLock = await readFile(csvPath, 'utf8');
    const lockRes = await withWorkspaceLock(ws, WORKSPACE_LOCK_FILES.ledger, async () => {
      const contended = runNode([ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE', '--name', '合成丙', '--status', '已打招呼', '--note', '并发锁测试']);
      return contended;
    });
    const lockErr = parseJsonSafe(lockRes.stderr);
    const csvDuringLock = await readFile(csvPath, 'utf8');
    const unlockedRes = runNode([ledgerScript, 'upsert', '--workspace', ws, '--role-id', 'ENG-BE', '--name', '合成丙', '--status', '已打招呼', '--note', '解锁恢复']);
    const negLockOk = lockRes.status === 1
      && lockErr?.error?.code === 'LEDGER_LOCKED'
      && csvBeforeLock === csvDuringLock
      && unlockedRes.status === 0;
    await recordStep('04d-neg-ledger-lock', negLockOk ? 'pass' : 'fail', {
      mechanism: 'withWorkspaceLock+child-process-contention',
      lockedExitCode: lockRes.status,
      lockedErrorCode: lockErr?.error?.code ?? null,
      csvUnchangedWhileLocked: csvBeforeLock === csvDuringLock,
      recoveryExitCode: unlockedRes.status
    }, `LOCKED(${lockRes.status}): ${lockRes.stderr}\nRECOVER(${unlockedRes.status}): ${unlockedRes.stdout}`);

    // 4e. Budget limits warning & recovery
    await writeFile(path.join(ws, 'CONTEXT.md'), makeSyntheticContext({ extraLines: 40 }), 'utf8');
    await writeFile(path.join(ws, '01-jd', '_internal', 'eng-be.md'), makeSyntheticInternal({ extraLines: 40 }), 'utf8');
    const overBudgetRes = runNode([workspaceScript, 'validate', '--workspace', ws, '--max-context-kb', '1', '--max-internal-kb', '1', '--max-context-lines', '10']);
    const overBudgetJson = parseJsonSafe(overBudgetRes.stdout);
    const warnCodes = new Set((overBudgetJson?.warnings ?? []).map(w => w.code));
    await writeFile(path.join(ws, 'CONTEXT.md'), makeSyntheticContext(), 'utf8');
    await writeFile(path.join(ws, '01-jd', '_internal', 'eng-be.md'), makeSyntheticInternal(), 'utf8');
    const okBudgetRes = runNode([workspaceScript, 'validate', '--workspace', ws, '--max-context-kb', '16', '--max-internal-kb', '20', '--max-context-lines', '260']);
    const okBudgetJson = parseJsonSafe(okBudgetRes.stdout);
    const okBudgetWarnCodes = (okBudgetJson?.warnings ?? []).map(w => w.code).filter(c => /OVERSIZED|LINE_BUDGET/.test(c));
    const negBudgetOk = overBudgetRes.status === 0
      && warnCodes.has('CONTEXT_OVERSIZED')
      && warnCodes.has('CONTEXT_LINE_BUDGET')
      && warnCodes.has('INTERNAL_OVERSIZED')
      && okBudgetRes.status === 0
      && okBudgetWarnCodes.length === 0;
    await recordStep('04e-neg-budget-limits', negBudgetOk ? 'pass' : 'fail', {
      triggeredWarnings: [...warnCodes].sort(),
      recoveryBudgetWarnings: okBudgetWarnCodes
    }, overBudgetRes.stdout);

    // 4f. Dangling pointer in synthetic CONTEXT.md & recovery
    await writeFile(path.join(ws, 'CONTEXT.md'), makeSyntheticContext({ jdPath: '01-jd/missing-jd.md' }), 'utf8');
    const danglingRes = runNode([workspaceScript, 'validate', '--workspace', ws]);
    const danglingJson = parseJsonSafe(danglingRes.stdout);
    const danglingCodes = (danglingJson?.errors ?? []).map(e => e.code);
    await writeFile(path.join(ws, 'CONTEXT.md'), makeSyntheticContext(), 'utf8');
    const cleanValidateRes = runNode([workspaceScript, 'validate', '--workspace', ws]);
    const cleanValidateJson = parseJsonSafe(cleanValidateRes.stdout);
    const negDanglingOk = danglingRes.status === 1
      && danglingCodes.includes('DANGLING_POINTER')
      && cleanValidateRes.status === 0
      && cleanValidateJson?.ok === true;
    await recordStep('04f-neg-dangling-pointer', negDanglingOk ? 'pass' : 'fail', {
      failureExitCode: danglingRes.status,
      errorCodes: danglingCodes,
      recoveryExitCode: cleanValidateRes.status
    }, danglingRes.stdout);

    // 4g. Three-host relative-path drift injection & recovery
    const parityCopy = path.join(sandbox, 'parity-copy');
    await mkdir(path.join(parityCopy, 'skills', 'ask-viy'), { recursive: true });
    await mkdir(path.join(parityCopy, 'commands'), { recursive: true });
    await writeFile(path.join(parityCopy, 'skills', 'ask-viy', 'SKILL.md'), '# synthetic\n', 'utf8');
    await writeFile(path.join(parityCopy, 'commands', 'ask-viy.md'), '# synthetic cmd\n', 'utf8');
    for (const hostRoot of HOST_ROOTS) {
      await mkdir(path.join(parityCopy, hostRoot), { recursive: true });
      await writeFile(path.join(parityCopy, hostRoot, 'ask-viy'), '../../skills/ask-viy', 'utf8');
    }
    await writeFile(path.join(parityCopy, '.agents', 'skills', 'ask-viy'), '../../skills/DRIFTED', 'utf8');
    const driftBad = await checkHostParity(parityCopy);
    await writeFile(path.join(parityCopy, '.agents', 'skills', 'ask-viy'), '../../skills/ask-viy', 'utf8');
    const driftGood = await checkHostParity(parityCopy);
    const negParityOk = !driftBad.ok
      && driftBad.issues.some(i => i.code === 'HOST_RELFILE_DRIFT')
      && driftBad.issues.some(i => i.code === 'HOST_SET_DRIFT')
      && driftGood.ok;
    await recordStep('04g-neg-host-parity-drift', negParityOk ? 'pass' : 'fail', {
      detectedIssueCodes: driftBad.issues.map(i => i.code),
      recoveryOk: driftGood.ok
    }, JSON.stringify({ driftBad, driftGood }, null, 2));

    // 4h. Formal coverage SHA-256 drift injection & recovery
    const guardrailCopy = path.join(sandbox, 'guardrail-copy');
    const trackedRel = 'skills/recruit-board/synthetic.mjs';
    const trackedFile = path.join(guardrailCopy, trackedRel);
    const originalContent = 'export const ok = true;\n';
    await mkdir(path.dirname(trackedFile), { recursive: true });
    await mkdir(path.join(guardrailCopy, 'verification', 'formal'), { recursive: true });
    await writeFile(trackedFile, originalContent, 'utf8');
    await writeFile(
      path.join(guardrailCopy, 'verification', 'formal', 'coverage.json'),
      JSON.stringify({
        subsystems: {
          synthetic: {
            sources: [{ path: trackedRel, sha256: sha256(originalContent) }]
          }
        }
      }, null, 2),
      'utf8'
    );
    await writeFile(trackedFile, 'export const ok = false;\n', 'utf8');
    const driftGuard = checkRepoGuardrails(guardrailCopy);
    await writeFile(trackedFile, originalContent, 'utf8');
    const cleanGuard = checkRepoGuardrails(guardrailCopy);
    const negFormalDriftOk = !driftGuard.ok
      && driftGuard.violations.some(v => v.rule === 'formal-coverage-sha256-sync')
      && cleanGuard.ok;
    await recordStep('04h-neg-formal-sha256-drift', negFormalDriftOk ? 'pass' : 'fail', {
      detectedRules: driftGuard.violations.map(v => v.rule),
      recoveryOk: cleanGuard.ok
    }, JSON.stringify({ driftGuard, cleanGuard }, null, 2));

    // 4i. External cycle_guard AST contract verifier negatives (syntax, comment-only, docstring-only, placeholder) & valid AST shape
    const cgSampleDir = path.join(sandbox, 'cg-contract-test');
    const cgSampleFile = path.join(cgSampleDir, 'cycle_guard.py');
    await mkdir(cgSampleDir, { recursive: true });
    await writeFile(cgSampleFile, 'def begin(:\n', 'utf8');
    const cgBadSyntax = await verifyCycleGuardContract(cgSampleFile, { sandboxDir: sandbox });
    await writeFile(cgSampleFile, '# synthetic placeholder only\n', 'utf8');
    const cgPlaceholder = await verifyCycleGuardContract(cgSampleFile, { sandboxDir: sandbox });
    await writeFile(cgSampleFile, '# begin finish recruit-cycle.lock\n', 'utf8');
    const cgCommentOnly = await verifyCycleGuardContract(cgSampleFile, { sandboxDir: sandbox });
    await writeFile(cgSampleFile, '"""begin finish recruit-cycle.lock"""\n', 'utf8');
    const cgDocstringOnly = await verifyCycleGuardContract(cgSampleFile, { sandboxDir: sandbox });
    await writeFile(
      cgSampleFile,
      [
        '# Contract-shape sample for AST verifier unit test only (not a real budget guard).',
        'LOCK_PATH = "runtime/recruit-cycle.lock/owner.json"',
        'def begin():',
        '    return LOCK_PATH',
        'def finish():',
        '    return None',
        ''
      ].join('\n'),
      'utf8'
    );
    const cgValidShape = await verifyCycleGuardContract(cgSampleFile, { sandboxDir: sandbox });
    const negCgContractOk = !cgBadSyntax.ok
      && cgBadSyntax.code === 'CONTRACT_SYNTAX_ERROR'
      && !cgPlaceholder.ok
      && cgPlaceholder.code === 'CONTRACT_DEFINITIONS_MISSING'
      && !cgCommentOnly.ok
      && cgCommentOnly.code === 'CONTRACT_DEFINITIONS_MISSING'
      && !cgDocstringOnly.ok
      && cgDocstringOnly.code === 'CONTRACT_DEFINITIONS_MISSING'
      && cgValidShape.ok
      && cgValidShape.scope === 'external-optional-contract-only'
      && cgValidShape.budgetCoverageVerified === false;
    await recordStep(
      '04i-neg-cycle-guard-contract',
      negCgContractOk ? 'pass' : 'fail',
      {
        badSyntaxCode: cgBadSyntax.code,
        placeholderRejectedCode: cgPlaceholder.code,
        commentOnlyRejectedCode: cgCommentOnly.code,
        docstringOnlyRejectedCode: cgDocstringOnly.code,
        validShapeOk: cgValidShape.ok,
        budgetCoverageVerified: cgValidShape.budgetCoverageVerified
      },
      JSON.stringify({ cgBadSyntax, cgPlaceholder, cgCommentOnly, cgDocstringOnly, cgValidShape }, null, 2)
    );

    // 4j. WSL shell outcome evaluator strictness unit checks (early exit 0, missing PASS, wslCleaned null/false)
    const validStdout = 'WSL_WORKDIR=/tmp/x\nINSTALL_TEST_EXIT=0\nPASS: install-dependencies\nREGISTER_TEST_EXIT=0\nPASS: register-workspace-skills\nWSL_SHELL_PASS=1\n';
    const evalGood = evaluateWslShellOutcome({ exitCode: 0, stdout: validStdout, wslWorkDir: '/tmp/x', wslCleaned: true });
    const evalEarlyExit = evaluateWslShellOutcome({
      exitCode: 0,
      stdout: 'WSL_WORKDIR=/tmp/x\nINSTALL_TEST_EXIT=0\nREGISTER_TEST_EXIT=0\nPASS: register-workspace-skills\nWSL_SHELL_PASS=1\n',
      wslWorkDir: '/tmp/x',
      wslCleaned: true
    });
    const evalMissingRegPass = evaluateWslShellOutcome({
      exitCode: 0,
      stdout: 'WSL_WORKDIR=/tmp/x\nINSTALL_TEST_EXIT=0\nPASS: install-dependencies\nREGISTER_TEST_EXIT=0\nWSL_SHELL_PASS=1\n',
      wslWorkDir: '/tmp/x',
      wslCleaned: true
    });
    const evalCleanNull = evaluateWslShellOutcome({ exitCode: 0, stdout: validStdout, wslWorkDir: '/tmp/x', wslCleaned: null });
    const evalCleanFalse = evaluateWslShellOutcome({ exitCode: 0, stdout: validStdout, wslWorkDir: '/tmp/x', wslCleaned: false });
    const evalNoWorkdir = evaluateWslShellOutcome({ exitCode: 0, stdout: validStdout, wslWorkDir: null, wslCleaned: true });
    const negEvalOk = evalGood.ok
      && !evalEarlyExit.ok && !evalEarlyExit.installDependenciesPassed
      && !evalMissingRegPass.ok && !evalMissingRegPass.registerWorkspaceSkillsPassed
      && !evalCleanNull.ok
      && !evalCleanFalse.ok
      && !evalNoWorkdir.ok;
    await recordStep(
      '04j-neg-wsl-evaluator-guards',
      negEvalOk ? 'pass' : 'fail',
      {
        validAccepted: evalGood.ok,
        earlyExitInstallRejected: !evalEarlyExit.ok,
        missingRegisterPassRejected: !evalMissingRegPass.ok,
        cleanupNullRejected: !evalCleanNull.ok,
        cleanupFalseRejected: !evalCleanFalse.ok,
        missingWorkdirRejected: !evalNoWorkdir.ok
      }
    );

    // 5. Optional external cycle_guard contract check (never OneDrive, never fake budget pass)
    if (flags['cycle-guard-fixture']) {
      const contractResult = await verifyCycleGuardContract(flags['cycle-guard-fixture'], { sandboxDir: sandbox });
      await recordStep(
        '05-cycle-guard-fixture',
        contractResult.ok ? 'pass' : 'fail',
        contractResult,
        JSON.stringify(contractResult, null, 2)
      );
    } else {
      await recordStep('05-cycle-guard-extension', 'skipped', {
        bundledInRepo: false,
        budgetCoverageVerified: false,
        reason: 'cycle_guard.py is not shipped in this repository; OneDrive/production extensions are intentionally excluded and not faked.'
      });
    }

    // 6. Optional WSL Linux ext4 shell tests (current working-tree allowlist + uncommitted-fault detection proof)
    if (flags['with-wsl']) {
      const wslRes = await runWslShell(REPO_ROOT, { evidenceDir });
      await recordStep('06-wsl-shell-tests', wslRes.ok ? 'pass' : 'fail', wslRes);

      const wslStageRoot = path.join(sandbox, 'wsl-fault-copy');
      const { files: stageFiles } = await collectAllowlistEntries(REPO_ROOT, WSL_SHELL_ALLOWLIST);
      for (const item of stageFiles) {
        const dest = path.join(wslStageRoot, ...item.relPosix.split('/'));
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, item.bytes);
      }
      const regRel = 'skills/recruit-init/scripts/register-workspace-skills.sh';
      const regFile = path.join(wslStageRoot, ...regRel.split('/'));
      const regOriginal = await readFile(regFile, 'utf8');
      if (!regOriginal.includes('relative_target=../../skills/$skill_name')) {
        throw new Error('Expected anchor missing in register-workspace-skills.sh');
      }
      await writeFile(
        regFile,
        regOriginal.replace('relative_target=../../skills/$skill_name', 'relative_target=../../skills/BROKEN-$skill_name'),
        'utf8'
      );
      const wslBroken = await runWslShell(wslStageRoot);
      await writeFile(regFile, regOriginal, 'utf8');
      const wslRestored = await runWslShell(wslStageRoot);
      const wslDeleted = path.join(wslStageRoot, 'tests', 'register-workspace-skills.test.sh');
      const delOrig = await readFile(wslDeleted, 'utf8');
      await rm(wslDeleted, { force: true });
      const wslMissing = await runWslShell(wslStageRoot);
      await writeFile(wslDeleted, delOrig, 'utf8');
      const installTestFile = path.join(wslStageRoot, 'tests', 'install-dependencies.test.sh');
      const installOrig = await readFile(installTestFile, 'utf8');
      await writeFile(installTestFile, '#!/bin/sh\nexit 0\n', 'utf8');
      const wslEarlyExit = await runWslShell(wslStageRoot);
      await writeFile(installTestFile, installOrig, 'utf8');
      const negWslFaultOk = !wslBroken.ok
        && wslBroken.registerWorkspaceSkillsPassed === false
        && wslRestored.ok
        && wslRestored.registerWorkspaceSkillsPassed === true
        && wslRestored.wslWorkDirRemoved === true
        && !wslMissing.ok
        && wslMissing.omittedDeleted.includes('tests/register-workspace-skills.test.sh')
        && !wslEarlyExit.ok
        && wslEarlyExit.installDependenciesExit === 0
        && wslEarlyExit.installDependenciesPassed === false;
      await recordStep(
        '06b-wsl-working-tree-fault-proof',
        negWslFaultOk ? 'pass' : 'fail',
        {
          brokenEditFailedInWsl: !wslBroken.ok,
          brokenRegisterPassed: wslBroken.registerWorkspaceSkillsPassed,
          restoredPassedInWsl: wslRestored.ok,
          deletedTestFailedInWsl: !wslMissing.ok,
          omittedDeleted: wslMissing.omittedDeleted,
          earlyExitInstallRejected: !wslEarlyExit.ok,
          earlyExitInstallExit: wslEarlyExit.installDependenciesExit,
          earlyExitInstallPassed: wslEarlyExit.installDependenciesPassed
        },
        JSON.stringify({ wslBroken, wslRestored, wslMissing, wslEarlyExit }, null, 2)
      );
    }
  } finally {
    if (sandbox && !flags['keep-sandbox']) {
      await rm(sandbox, { recursive: true, force: true });
    }
  }

  let sandboxRemoved = true;
  if (sandbox && !flags['keep-sandbox']) {
    try {
      await lstat(sandbox);
      sandboxRemoved = false;
    } catch {
      sandboxRemoved = true;
    }
  } else if (sandbox) {
    sandboxRemoved = false;
  }

  const counts = {
    total: steps.length,
    pass: steps.filter(s => s.status === 'pass').length,
    fail: steps.filter(s => s.status === 'fail').length,
    skipped: steps.filter(s => s.status === 'skipped').length
  };
  const summary = {
    ok: counts.fail === 0 && (flags['keep-sandbox'] || sandboxRemoved),
    repoHead: summaryMeta.repoHead,
    branch: summaryMeta.branch,
    startedAt,
    finishedAt: new Date().toISOString(),
    sandboxRemoved,
    evidenceDir: evidenceCreatedByUs ? evidenceDir : flags['evidence-dir'],
    counts,
    steps
  };
  await writeFile(path.join(evidenceDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  return summary;
}

async function main() {
  const { command, flags } = parseFlags(process.argv.slice(2));
  if (command === 'doctor') {
    const result = await runDoctor(flags.root ? path.resolve(flags.root) : REPO_ROOT);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (command === 'parity') {
    const result = await checkHostParity(flags.root ? path.resolve(flags.root) : REPO_ROOT);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (command === 'cycle-guard-check') {
    if (!flags.file) throw new Error('Missing required --file <external-script>');
    const result = await verifyCycleGuardContract(flags.file);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (command === 'wsl-shell') {
    const evidenceDir = flags['evidence-dir']
      ? await createExclusiveEvidenceDir(flags['evidence-dir'], { repoRoot: REPO_ROOT })
      : null;
    const result = await runWslShell(flags.root ? path.resolve(flags.root) : REPO_ROOT, { evidenceDir });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (command === 'node-check') {
    const evidenceDir = flags['evidence-dir']
      ? await createExclusiveEvidenceDir(flags['evidence-dir'], { repoRoot: REPO_ROOT })
      : null;
    const result = await runIsolatedNodeCheck(flags.root ? path.resolve(flags.root) : REPO_ROOT, { evidenceDir });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (command === 'check') {
    const evidenceDir = flags['evidence-dir']
      ? await createExclusiveEvidenceDir(flags['evidence-dir'], { repoRoot: REPO_ROOT })
      : await mkdtemp(path.join(os.tmpdir(), 'rc-verify-check-evidence-'));
    const nodeRes = await runIsolatedNodeCheck(flags.root ? path.resolve(flags.root) : REPO_ROOT, { evidenceDir });
    const wslRes = await runWslShell(flags.root ? path.resolve(flags.root) : REPO_ROOT, { evidenceDir });
    const allChecksPassed = nodeRes.ok && wslRes.ok;
    const summary = {
      ok: allChecksPassed,
      allChecksPassed,
      evidenceDir,
      nodeCheck: { ...nodeRes, shellExecuted: true, shellPassed: wslRes.ok, allChecksPassed },
      wslShell: wslRes
    };
    await writeFile(path.join(evidenceDir, 'check-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    process.exitCode = allChecksPassed ? 0 : 1;
    return;
  }
  if (command === 'run') {
    const result = await runSuite(flags);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  throw new Error(`Unknown command "${command}". Usage: verify-offline.mjs <doctor|parity|run|node-check|wsl-shell|check|cycle-guard-check> [--root <dir>] [--evidence-dir <new-dir>] [--cycle-guard-fixture <file>] [--file <path>] [--with-wsl]`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(err => {
    process.stderr.write(`${JSON.stringify({ error: err.message })}\n`);
    process.exitCode = 1;
  });
}
