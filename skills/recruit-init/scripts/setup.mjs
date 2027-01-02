#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateWorkspace } from '../../recruit-board/scripts/workspace.mjs';

export const DEFAULT_BOSS_CLI_SOURCE = '@viyzhu/boss-cli-fork@0.8.16';
export const DEFAULT_BOSS_CLI_VERSION = '0.8.16';
export const DEFAULT_LIEPIN_CLI_SOURCE = '@viyzhu/liepin-cli';
export const PROFILE_BLOCK_START = '# >>> recruiting-copilot npm global bin >>>';
export const PROFILE_BLOCK_END = '# <<< recruiting-copilot npm global bin <<<';
export const HOST_ADAPTERS = Object.freeze(['.agents', '.claude', '.qoder']);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const WORKSPACE_DIRS = [
  '01-jd/_internal/logs',
  '01-jd/_dist',
  '02-sourcing',
  '03-interview',
  '04-offer',
  '05-onboarding',
  'docs',
  '_shared/templates',
  'runtime/reports',
  'runtime/resumes',
  'runtime/recruit-board'
];

const WORKSPACE_TEMPLATE_FILES = [
  ['AGENTS.md', 'AGENTS.md'],
  ['CONTEXT.md', 'CONTEXT.md'],
  ['CHANGELOG.md', 'docs/CHANGELOG.md'],
  ['dedup-ledger.csv', '02-sourcing/dedup-ledger.csv'],
  ['candidate-pool.md', '02-sourcing/candidate-pool.md'],
  ['jd-internal.md', '_shared/templates/jd-internal.md'],
  ['interview-record.md', '_shared/templates/interview-record.md'],
  ['candidate-pool.md', '_shared/templates/candidate-pool.md'],
  ['dedup-ledger.csv', '_shared/templates/dedup-ledger.csv']
];

export function usageText() {
  return [
    'Usage: recruiting-copilot-setup [options]',
    '       npm run setup -- [options]',
    '',
    'Unified setup CLI for recruiting-copilot: checks prerequisites (Node >= 22, Chrome/Edge),',
    'installs or upgrades pinned boss-cli and liepin-cli, checks platform login state and offers',
    'guided logins, initializes or repairs a recruiting workspace non-destructively, and registers',
    'host skill links (.agents, .claude, .qoder).',
    '',
    'Options:',
    '  --workspace <dir>   Target recruiting workspace directory to initialize or repair',
    '  --check-only        Diagnose prerequisites, versions, and workspace without writing changes',
    '  --upgrade           Install or upgrade boss-cli and liepin-cli to pinned/latest versions',
    '  --skip-install      Skip npm global CLI installation/upgrade',
    '  --login             Run guided boss login / liepin login for platforms missing local sessions',
    '  --skip-login        Skip interactive platform login prompts',
    '  -y, --yes           Non-interactive mode (accept safe defaults without overwriting user data)',
    '  --json              Emit machine-readable JSON summary',
    '  -h, --help          Show this help message',
    '',
    'Environment overrides:',
    `  BOSS_CLI_SOURCE     npm or git+...#ref source (default: ${DEFAULT_BOSS_CLI_SOURCE})`,
    `  LIEPIN_CLI_SOURCE   npm source (default: ${DEFAULT_LIEPIN_CLI_SOURCE})`
  ].join('\n');
}

export function parseSetupArgs(argv) {
  const options = {
    workspace: null,
    checkOnly: false,
    upgrade: false,
    skipInstall: false,
    login: false,
    skipLogin: false,
    yes: false,
    json: false,
    help: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '-h' || arg === '--help') { options.help = true; continue; }
    if (arg === '--check-only') { options.checkOnly = true; continue; }
    if (arg === '--upgrade') { options.upgrade = true; continue; }
    if (arg === '--skip-install') { options.skipInstall = true; continue; }
    if (arg === '--login') { options.login = true; continue; }
    if (arg === '--skip-login') { options.skipLogin = true; continue; }
    if (arg === '-y' || arg === '--yes') { options.yes = true; continue; }
    if (arg === '--json') { options.json = true; continue; }
    if (arg === '--workspace') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw Object.assign(new Error('Option --workspace requires a directory path.'), { code: 'INVALID_ARGS' });
      }
      options.workspace = value;
      i++;
      continue;
    }
    throw Object.assign(new Error(`Unknown option: ${arg}`), { code: 'INVALID_ARGS' });
  }
  return options;
}

export function checkNodeVersion(version = process.versions.node) {
  const clean = String(version ?? '').replace(/^v/i, '');
  const major = Number.parseInt(clean.split('.')[0], 10);
  const ok = Number.isInteger(major) && major >= 22;
  return {
    ok,
    version: clean,
    major: Number.isInteger(major) ? major : null,
    minimum: 22,
    message: ok ? `Node.js v${clean} (>= 22)` : `Node.js 22 or newer is required (found ${clean || 'unknown'}).`
  };
}

export function compareSemver(a, b) {
  const pa = String(a ?? '').replace(/^v/i, '').split('.').map(n => Number.parseInt(n, 10) || 0);
  const pb = String(b ?? '').replace(/^v/i, '').split('.').map(n => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function defaultRunCommand(command, args = [], opts = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    ...opts
  });
  return {
    status: result.status ?? (result.error ? 1 : 0),
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
    error: result.error ?? null
  };
}

function defaultWhich(binary, { platform = process.platform, runCommand = defaultRunCommand } = {}) {
  const finder = platform === 'win32' ? 'where' : 'which';
  const res = runCommand(finder, [binary]);
  if (res.status !== 0) return null;
  const first = res.stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean);
  return first || null;
}

export function detectBrowser({
  platform = process.platform,
  env = process.env,
  exists = existsSync,
  which = (bin) => defaultWhich(bin, { platform })
} = {}) {
  for (const envKey of ['CHROME_PATH', 'PUPPETEER_EXECUTABLE_PATH']) {
    const custom = env[envKey];
    if (custom && exists(custom)) {
      return { ok: true, browser: 'custom', path: custom, source: envKey };
    }
  }

  const fileCandidates = platform === 'darwin'
    ? [
        ['chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
        ['edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
        ['chromium', '/Applications/Chromium.app/Contents/MacOS/Chromium']
      ]
    : platform === 'win32'
      ? [
          ['chrome', path.join(env.PROGRAMFILES ?? 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe')],
          ['chrome', path.join(env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe')],
          ['chrome', path.join(env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe')],
          ['edge', path.join(env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe')],
          ['edge', path.join(env.PROGRAMFILES ?? 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe')]
        ]
      : [
          ['chrome', '/usr/bin/google-chrome'],
          ['chrome', '/usr/bin/google-chrome-stable'],
          ['edge', '/usr/bin/microsoft-edge'],
          ['edge', '/usr/bin/microsoft-edge-stable'],
          ['chromium', '/usr/bin/chromium'],
          ['chromium', '/usr/bin/chromium-browser']
        ];

  for (const [browser, candidate] of fileCandidates) {
    if (candidate && exists(candidate)) {
      return { ok: true, browser, path: candidate, source: 'standard-path' };
    }
  }

  const binCandidates = platform === 'win32'
    ? [['chrome', 'chrome'], ['edge', 'msedge']]
    : [
        ['chrome', 'google-chrome'],
        ['chrome', 'google-chrome-stable'],
        ['edge', 'microsoft-edge'],
        ['edge', 'microsoft-edge-stable'],
        ['chromium', 'chromium'],
        ['chromium', 'chromium-browser']
      ];

  for (const [browser, bin] of binCandidates) {
    const found = which(bin);
    if (found) {
      return { ok: true, browser, path: found, source: 'PATH' };
    }
  }

  return {
    ok: false,
    browser: null,
    path: null,
    source: null,
    message: 'Chrome or Edge was not found. Install Chrome/Edge or set CHROME_PATH.'
  };
}

export function parseVersionFromOutput(text) {
  const match = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(String(text ?? ''));
  return match ? match[1] : null;
}

export function inspectCliTools({
  runCommand = defaultRunCommand,
  expectedBossVersion = DEFAULT_BOSS_CLI_VERSION
} = {}) {
  const bossVersionRes = runCommand('boss', ['version']);
  const bossOutput = `${bossVersionRes.stdout}\n${bossVersionRes.stderr}`.trim();
  let bossInstalled = bossVersionRes.status === 0;
  let bossVersion = bossInstalled ? parseVersionFromOutput(bossOutput) : null;
  let bossPackage = bossOutput.includes('@viyzhu/boss-cli-fork')
    ? '@viyzhu/boss-cli-fork'
    : bossOutput.includes('@joohw/boss-cli')
      ? '@joohw/boss-cli'
      : null;

  if (!bossInstalled) {
    const bossHelpRes = runCommand('boss', ['help']);
    if (bossHelpRes.status === 0) {
      bossInstalled = true;
    }
  }

  const bossNeedsUpgrade = !bossInstalled
    || (bossPackage !== null && bossPackage !== '@viyzhu/boss-cli-fork')
    || (bossVersion !== null && compareSemver(bossVersion, expectedBossVersion) < 0);

  const liepinRes = runCommand('liepin', ['--version']);
  const liepinOutput = `${liepinRes.stdout}\n${liepinRes.stderr}`.trim();
  const liepinInstalled = liepinRes.status === 0;
  const liepinVersion = liepinInstalled ? parseVersionFromOutput(liepinOutput) : null;

  const larkRes = runCommand('lark-cli', ['--version']);
  const larkInstalled = larkRes.status === 0;
  const larkVersion = larkInstalled ? parseVersionFromOutput(`${larkRes.stdout}\n${larkRes.stderr}`) : null;

  return {
    boss: {
      installed: bossInstalled,
      packageName: bossPackage,
      version: bossVersion,
      expectedVersion: expectedBossVersion,
      needsUpgrade: bossNeedsUpgrade
    },
    liepin: {
      installed: liepinInstalled,
      version: liepinVersion,
      needsUpgrade: !liepinInstalled
    },
    lark: {
      installed: larkInstalled,
      version: larkVersion,
      optional: true
    }
  };
}

export function inspectLoginState({
  homeDir = os.homedir(),
  env = process.env,
  exists = existsSync,
  readDir = readdirSync
} = {}) {
  const checkProfileDir = (dir) => {
    if (!dir || !exists(dir)) return false;
    try {
      return readDir(dir).length > 0;
    } catch {
      return false;
    }
  };

  const bossDir = path.join(homeDir, '.boss-cli', '.cache', 'browser-data');
  const liepinDir = env.LIEPIN_USER_DATA_DIR || path.join(homeDir, '.liepin-cli', 'user-data');

  return {
    boss: {
      loggedIn: checkProfileDir(bossDir),
      profileDir: bossDir
    },
    liepin: {
      loggedIn: checkProfileDir(liepinDir),
      profileDir: liepinDir
    }
  };
}

export function resolveProfilePath(homeDir = os.homedir(), shell = process.env.SHELL ?? '') {
  if (shell.endsWith('/zsh')) return path.join(homeDir, '.zprofile');
  if (shell.endsWith('/bash')) return path.join(homeDir, '.bash_profile');
  return path.join(homeDir, '.profile');
}

export function ensureNpmGlobalPath({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  npmPrefix,
  checkOnly = false
} = {}) {
  if (!npmPrefix) {
    return { updated: false, needsUpdate: false, npmBin: null, profilePath: null };
  }
  const npmBin = platform === 'win32' ? npmPrefix : path.join(npmPrefix, 'bin');
  const sep = platform === 'win32' ? ';' : ':';
  const currentEntries = String(env.PATH ?? '').split(sep).filter(Boolean);
  const alreadyOnPath = currentEntries.includes(npmBin);

  if (alreadyOnPath || platform === 'win32') {
    return { updated: false, needsUpdate: !alreadyOnPath, npmBin, profilePath: null };
  }

  const profile = resolveProfilePath(homeDir, env.SHELL ?? '');
  if (checkOnly) {
    return { updated: false, needsUpdate: true, npmBin, profilePath: profile };
  }

  mkdirSync(path.dirname(profile), { recursive: true });
  const existing = existsSync(profile) ? readFileSync(profile, 'utf8') : '';
  const keptLines = [];
  let skipping = false;
  for (const line of existing.split(/\r?\n/)) {
    if (line === PROFILE_BLOCK_START) { skipping = true; continue; }
    if (line === PROFILE_BLOCK_END) { skipping = false; continue; }
    if (!skipping) keptLines.push(line);
  }
  while (keptLines.length > 0 && keptLines.at(-1) === '') keptLines.pop();
  const escapedBin = npmBin.replace(/[\\"`$]/g, '\\$&');
  const nextLines = [
    ...keptLines,
    PROFILE_BLOCK_START,
    `export PATH="${escapedBin}:$PATH"`,
    PROFILE_BLOCK_END
  ];
  writeFileSync(profile, `${nextLines.join('\n')}\n`, 'utf8');
  return { updated: true, needsUpdate: false, npmBin, profilePath: profile };
}

export function installOrUpgradeClis({
  bossSource = process.env.BOSS_CLI_SOURCE || DEFAULT_BOSS_CLI_SOURCE,
  liepinSource = process.env.LIEPIN_CLI_SOURCE || DEFAULT_LIEPIN_CLI_SOURCE,
  upgrade = false,
  checkOnly = false,
  skipInstall = false,
  cliState,
  runCommand = defaultRunCommand,
  env = process.env,
  tmpDir = os.tmpdir()
} = {}) {
  const actions = [];
  const errors = [];
  const shouldInstallBoss = upgrade || !cliState?.boss?.installed || cliState?.boss?.needsUpgrade;
  const shouldInstallLiepin = upgrade || !cliState?.liepin?.installed;

  if (skipInstall || checkOnly || (!shouldInstallBoss && !shouldInstallLiepin)) {
    return {
      installed: false,
      actions,
      errors,
      planned: {
        boss: shouldInstallBoss ? bossSource : null,
        liepin: shouldInstallLiepin ? liepinSource : null
      }
    };
  }

  if (shouldInstallBoss) {
    let installTarget = bossSource;
    let buildDir = null;
    try {
      if (/^git\+.*#/.test(bossSource)) {
        const repoAndRef = bossSource.slice('git+'.length);
        const hashIdx = repoAndRef.lastIndexOf('#');
        const repoUrl = repoAndRef.slice(0, hashIdx);
        const ref = repoAndRef.slice(hashIdx + 1);
        buildDir = mkdtempSync(path.join(tmpDir, 'recruiting-copilot-boss-'));
        const sourceDir = path.join(buildDir, 'source');
        const cloneRes = runCommand('git', ['clone', '--depth', '1', '--branch', ref, repoUrl, sourceDir], { env });
        if (cloneRes.status !== 0) throw new Error(`git clone failed: ${cloneRes.stderr || cloneRes.stdout}`);
        for (const npmArgs of [['ci'], ['run', 'build'], ['pack', '--pack-destination', buildDir]]) {
          const stepRes = runCommand('npm', npmArgs, { cwd: sourceDir, env });
          if (stepRes.status !== 0) throw new Error(`npm ${npmArgs.join(' ')} failed: ${stepRes.stderr || stepRes.stdout}`);
        }
        const archives = readdirSync(buildDir).filter(name => name.endsWith('.tgz'));
        if (archives.length !== 1) throw new Error('Boss CLI build did not produce exactly one tarball.');
        installTarget = path.join(buildDir, archives[0]);
      }
      const res = runCommand('npm', ['install', '-g', installTarget, '--registry=https://registry.npmjs.org/'], { env });
      if (res.status !== 0) {
        errors.push(`boss-cli install failed: ${(res.stderr || res.stdout).trim()}`);
      } else {
        actions.push(`installed boss-cli (${bossSource})`);
      }
    } catch (error) {
      errors.push(`boss-cli install failed: ${error.message}`);
    } finally {
      if (buildDir) rmSync(buildDir, { recursive: true, force: true });
    }
  }

  if (shouldInstallLiepin) {
    const res = runCommand('npm', ['install', '-g', liepinSource, '--registry=https://registry.npmjs.org/'], { env });
    if (res.status !== 0) {
      errors.push(`liepin-cli install failed: ${(res.stderr || res.stdout).trim()}`);
    } else {
      actions.push(`installed liepin-cli (${liepinSource})`);
    }
  }

  return {
    installed: actions.length > 0,
    actions,
    errors,
    planned: {
      boss: shouldInstallBoss ? bossSource : null,
      liepin: shouldInstallLiepin ? liepinSource : null
    }
  };
}

export async function runGuidedLogins({
  cliState,
  loginState,
  forceLogin = false,
  skipLogin = false,
  checkOnly = false,
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompt = null,
  runCommand = defaultRunCommand
} = {}) {
  const executed = [];
  const pending = [];

  if (checkOnly || skipLogin) {
    if (!loginState?.boss?.loggedIn) pending.push('boss login');
    if (!loginState?.liepin?.loggedIn) pending.push('liepin login');
    return { executed, pending };
  }

  const targets = [
    { key: 'boss', cmd: 'boss', ready: Boolean(cliState?.boss?.installed), loggedIn: Boolean(loginState?.boss?.loggedIn) },
    { key: 'liepin', cmd: 'liepin', ready: Boolean(cliState?.liepin?.installed), loggedIn: Boolean(loginState?.liepin?.loggedIn) }
  ];

  for (const target of targets) {
    if (target.loggedIn && !forceLogin) continue;
    if (!target.ready) {
      pending.push(`${target.cmd} login`);
      continue;
    }
    let shouldRun = forceLogin;
    if (!shouldRun && interactive && prompt) {
      const answer = await prompt(`未检测到 ${target.key} 本地登录态，现在打开浏览器执行 "${target.cmd} login" 吗？[Y/n] `);
      shouldRun = !/^n(?:o)?$/i.test(String(answer ?? '').trim());
    }
    if (shouldRun) {
      const res = runCommand(target.cmd, ['login'], { stdio: 'inherit' });
      if (res.status === 0) executed.push(`${target.cmd} login`);
      else pending.push(`${target.cmd} login`);
    } else {
      pending.push(`${target.cmd} login`);
    }
  }

  return { executed, pending };
}

export function initWorkspaceSkeleton(workspaceDir, { repoRoot = REPO_ROOT, checkOnly = false } = {}) {
  const resolved = path.resolve(workspaceDir);
  const existingWorkspace = existsSync(path.join(resolved, 'CONTEXT.md'))
    || existsSync(path.join(resolved, '02-sourcing', 'dedup-ledger.csv'));
  const mode = existingWorkspace ? 'repaired' : 'created';
  const created = [];
  const preserved = [];

  const templateRoot = path.join(repoRoot, 'skills', 'recruit-init', 'templates');
  const sourceSkillsDir = path.join(repoRoot, 'skills');

  if (!checkOnly) {
    mkdirSync(resolved, { recursive: true });
  }

  for (const relDir of WORKSPACE_DIRS) {
    const dest = path.join(resolved, relDir);
    if (existsSync(dest)) {
      preserved.push(relDir);
    } else {
      created.push(relDir);
      if (!checkOnly) mkdirSync(dest, { recursive: true });
    }
  }

  for (const [srcName, destRel] of WORKSPACE_TEMPLATE_FILES) {
    const src = path.join(templateRoot, srcName);
    const dest = path.join(resolved, destRel);
    if (existsSync(dest)) {
      preserved.push(destRel);
      continue;
    }
    created.push(destRel);
    if (!checkOnly && existsSync(src)) {
      mkdirSync(path.dirname(dest), { recursive: true });
      cpSync(src, dest, { force: false, errorOnExist: false });
    }
  }

  const destSkillsDir = path.join(resolved, 'skills');
  if (existsSync(destSkillsDir)) {
    const stat = lstatSync(destSkillsDir);
    if (stat.isSymbolicLink()) {
      preserved.push('skills');
    } else {
      for (const entry of readdirSync(sourceSkillsDir, { withFileTypes: true })) {
        const srcSkill = path.join(sourceSkillsDir, entry.name);
        const destSkill = path.join(destSkillsDir, entry.name);
        if (existsSync(destSkill)) {
          preserved.push(`skills/${entry.name}`);
        } else {
          created.push(`skills/${entry.name}`);
          if (!checkOnly) cpSync(srcSkill, destSkill, { recursive: true, force: false });
        }
      }
    }
  } else {
    created.push('skills');
    if (!checkOnly) {
      cpSync(sourceSkillsDir, destSkillsDir, { recursive: true, force: false });
    }
  }

  return {
    workspace: resolved,
    mode,
    checkOnly,
    created,
    preserved
  };
}

export function registerWorkspaceSkills(workspaceDir, { checkOnly = false, platform = process.platform } = {}) {
  const resolved = path.resolve(workspaceDir);
  if (!existsSync(resolved) || !lstatSync(resolved).isDirectory()) {
    throw Object.assign(new Error(`Workspace does not exist: ${resolved}`), { code: 'WORKSPACE_MISSING' });
  }
  const canonicalWorkspace = realpathSync(resolved);
  const skillsDir = path.join(canonicalWorkspace, 'skills');
  const skillsStat = lstatSync(skillsDir, { throwIfNoEntry: false });
  if (!skillsStat) {
    throw Object.assign(new Error(`Canonical skills directory does not exist: ${skillsDir}`), { code: 'SKILLS_MISSING' });
  }
  if (skillsStat.isSymbolicLink()) {
    throw Object.assign(new Error(`Canonical skills directory must not be a symbolic link: ${skillsDir}`), { code: 'SKILLS_SYMLINK' });
  }
  if (!skillsStat.isDirectory()) {
    throw Object.assign(new Error(`Canonical skills path is not a directory: ${skillsDir}`), { code: 'SKILLS_INVALID' });
  }

  const skillEntries = readdirSync(skillsDir).sort();
  const validSkills = [];
  let created = 0;
  let unchanged = 0;
  let preserved = 0;
  const preservedPaths = [];
  const registeredLinks = [];

  for (const name of skillEntries) {
    const full = path.join(skillsDir, name);
    const info = lstatSync(full, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink() || !info.isDirectory()) continue;
    if (!existsSync(path.join(full, 'SKILL.md'))) continue;
    validSkills.push({ name, full: realpathSync(full) });
  }

  if (validSkills.length === 0) {
    throw Object.assign(new Error(`No local skill folders containing SKILL.md found in ${skillsDir}`), { code: 'NO_SKILLS_FOUND' });
  }

  for (const adapter of HOST_ADAPTERS) {
    const adapterParent = path.join(canonicalWorkspace, adapter);
    const parentStat = lstatSync(adapterParent, { throwIfNoEntry: false });
    if (parentStat) {
      if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
        preserved++;
        preservedPaths.push(adapter);
        continue;
      }
    } else if (!checkOnly) {
      mkdirSync(adapterParent, { recursive: true });
    }

    const adapterRoot = path.join(adapterParent, 'skills');
    const rootStat = lstatSync(adapterRoot, { throwIfNoEntry: false });
    if (rootStat) {
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        preserved++;
        preservedPaths.push(`${adapter}/skills`);
        continue;
      }
    } else if (!checkOnly) {
      mkdirSync(adapterRoot, { recursive: true });
    }

    for (const skill of validSkills) {
      const dest = path.join(adapterRoot, skill.name);
      const relativeTarget = `../../skills/${skill.name}`;
      const destStat = lstatSync(dest, { throwIfNoEntry: false });

      if (destStat) {
        if (destStat.isSymbolicLink()) {
          const rawTarget = readlinkSync(dest).split(path.sep).join('/');
          let resolvedDest = null;
          try { resolvedDest = realpathSync(dest); } catch { resolvedDest = null; }
          const targetMatches = platform === 'win32' ? true : rawTarget === relativeTarget;
          if (targetMatches && resolvedDest === skill.full && existsSync(path.join(dest, 'SKILL.md'))) {
            unchanged++;
          } else {
            preserved++;
            preservedPaths.push(`${adapter}/skills/${skill.name}`);
          }
        } else {
          preserved++;
          preservedPaths.push(`${adapter}/skills/${skill.name}`);
        }
        continue;
      }

      if (!checkOnly) {
        const linkTarget = platform === 'win32' ? skill.full : relativeTarget;
        symlinkSync(linkTarget, dest, platform === 'win32' ? 'junction' : 'dir');
      }
      created++;
      registeredLinks.push(`${adapter}/skills/${skill.name} -> ${relativeTarget}`);
    }
  }

  return {
    created,
    unchanged,
    preserved,
    preservedPaths,
    registeredLinks,
    checkOnly
  };
}

export async function runSetup(options = {}, deps = {}) {
  const {
    repoRoot = REPO_ROOT,
    platform = process.platform,
    env = process.env,
    homeDir = os.homedir(),
    nodeVersion = process.versions.node,
    runCommand = defaultRunCommand,
    exists = existsSync,
    readDir = readdirSync,
    which = (bin) => defaultWhich(bin, { platform, runCommand }),
    interactive = Boolean(!options.yes && process.stdin.isTTY && process.stdout.isTTY),
    prompt = null
  } = deps;

  const node = checkNodeVersion(nodeVersion);
  const browser = detectBrowser({ platform, env, exists, which });
  const npmPrefixRes = runCommand('npm', ['config', 'get', 'prefix'], { env });
  const npmPrefix = npmPrefixRes.status === 0 ? npmPrefixRes.stdout.trim() : '';
  const pathResult = ensureNpmGlobalPath({
    platform,
    env,
    homeDir,
    npmPrefix,
    checkOnly: Boolean(options.checkOnly)
  });

  const effectiveEnv = pathResult.npmBin && !String(env.PATH ?? '').includes(pathResult.npmBin)
    ? { ...env, PATH: `${pathResult.npmBin}${platform === 'win32' ? ';' : ':'}${env.PATH ?? ''}` }
    : env;

  const cliBefore = inspectCliTools({ runCommand: (cmd, args, opts) => runCommand(cmd, args, { env: effectiveEnv, ...opts }) });

  let installResult = { installed: false, actions: [], errors: [], planned: { boss: null, liepin: null } };
  if (node.ok) {
    installResult = installOrUpgradeClis({
      bossSource: env.BOSS_CLI_SOURCE || DEFAULT_BOSS_CLI_SOURCE,
      liepinSource: env.LIEPIN_CLI_SOURCE || DEFAULT_LIEPIN_CLI_SOURCE,
      upgrade: Boolean(options.upgrade),
      checkOnly: Boolean(options.checkOnly),
      skipInstall: Boolean(options.skipInstall),
      cliState: cliBefore,
      runCommand,
      env: effectiveEnv
    });
  }

  const cliAfter = installResult.installed
    ? inspectCliTools({ runCommand: (cmd, args, opts) => runCommand(cmd, args, { env: effectiveEnv, ...opts }) })
    : cliBefore;

  const loginBefore = inspectLoginState({ homeDir, env: effectiveEnv, exists, readDir });
  const loginResult = await runGuidedLogins({
    cliState: cliAfter,
    loginState: loginBefore,
    forceLogin: Boolean(options.login),
    skipLogin: Boolean(options.skipLogin),
    checkOnly: Boolean(options.checkOnly),
    interactive,
    prompt,
    runCommand: (cmd, args, opts) => runCommand(cmd, args, { env: effectiveEnv, ...opts })
  });

  let workspaceResult = null;
  let skillsResult = null;
  let validationResult = null;
  const workspaceErrors = [];

  if (options.workspace) {
    workspaceResult = initWorkspaceSkeleton(options.workspace, {
      repoRoot,
      checkOnly: Boolean(options.checkOnly)
    });
    if (!options.checkOnly || existsSync(path.join(workspaceResult.workspace, 'skills'))) {
      try {
        skillsResult = registerWorkspaceSkills(workspaceResult.workspace, {
          checkOnly: Boolean(options.checkOnly)
        });
      } catch (error) {
        workspaceErrors.push(error.message);
      }
    }
    if (existsSync(path.join(workspaceResult.workspace, 'CONTEXT.md'))) {
      try {
        validationResult = await validateWorkspace(workspaceResult.workspace);
      } catch (error) {
        workspaceErrors.push(error.message);
      }
    }
  }

  const nextSteps = [];
  if (!node.ok) nextSteps.push('Install Node.js 22 or newer from https://nodejs.org');
  if (!browser.ok) nextSteps.push('Install Google Chrome or Microsoft Edge (or set CHROME_PATH)');
  for (const loginCmd of loginResult.pending) nextSteps.push(`Run "${loginCmd}" once to authenticate`);
  if (workspaceResult) {
    nextSteps.push(`Open ${workspaceResult.workspace} in your AI tool (Codex / Claude Code / Qoder / ZCode / DeepSeek Harness) and say "处理今天的招聘" or "帮我梳理岗位"`);
  } else {
    nextSteps.push('Run "npm run setup -- --workspace ~/recruiting" to initialize your recruiting workspace');
  }

  const ok = node.ok && installResult.errors.length === 0 && workspaceErrors.length === 0;
  return {
    ok,
    checkOnly: Boolean(options.checkOnly),
    node,
    browser,
    path: pathResult,
    cli: cliAfter,
    install: installResult,
    login: {
      before: loginBefore,
      ...loginResult
    },
    workspace: workspaceResult,
    skills: skillsResult,
    validation: validationResult,
    errors: [...installResult.errors, ...workspaceErrors],
    nextSteps
  };
}

function formatHumanSummary(report) {
  const lines = [];
  lines.push('recruiting-copilot setup');
  lines.push(`- Node.js: ${report.node.ok ? 'OK' : 'FAIL'} (${report.node.message})`);
  lines.push(`- Browser: ${report.browser.ok ? `OK (${report.browser.browser}: ${report.browser.path})` : `WARN (${report.browser.message})`}`);
  lines.push(`- boss-cli: ${report.cli.boss.installed ? `installed (${report.cli.boss.version || 'unknown'})` : 'missing'}${report.cli.boss.needsUpgrade ? ` [recommended: ${DEFAULT_BOSS_CLI_SOURCE}]` : ''}`);
  lines.push(`- liepin-cli: ${report.cli.liepin.installed ? `installed (${report.cli.liepin.version || 'unknown'})` : 'missing'}`);
  lines.push(`- lark-cli (optional): ${report.cli.lark.installed ? `installed (${report.cli.lark.version || 'unknown'})` : 'not installed (local reports still work)'}`);
  if (report.path.updated) lines.push(`- PATH: updated ${report.path.profilePath}`);
  else if (report.path.needsUpdate) lines.push(`- PATH: needs ${report.path.npmBin}`);
  if (report.install.actions.length) lines.push(`- Installed/Upgraded: ${report.install.actions.join(', ')}`);
  if (report.login.executed.length) lines.push(`- Logins completed: ${report.login.executed.join(', ')}`);
  if (report.workspace) {
    lines.push(`- Workspace (${report.workspace.mode}): ${report.workspace.workspace} (created=${report.workspace.created.length}, preserved=${report.workspace.preserved.length})`);
  }
  if (report.skills) {
    lines.push(`- Host skills (.agents/.claude/.qoder): created=${report.skills.created} unchanged=${report.skills.unchanged} preserved=${report.skills.preserved}`);
  }
  if (report.validation) {
    lines.push(`- Workspace validation: ok=${report.validation.ok} errors=${report.validation.errors.length} warnings=${report.validation.warnings.length}`);
  }
  if (report.errors.length) {
    lines.push('Errors:');
    for (const err of report.errors) lines.push(`  - ${err}`);
  }
  if (report.nextSteps.length) {
    lines.push('Next steps:');
    for (const step of report.nextSteps) lines.push(`  - ${step}`);
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let options;
  try {
    options = parseSetupArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`Error: ${error.message}\n`);
    process.exit(2);
  }
  if (options.help) {
    process.stdout.write(`${usageText()}\n`);
    process.exit(0);
  }
  const interactive = Boolean(!options.yes && !options.json && process.stdin.isTTY && process.stdout.isTTY);
  const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    const report = await runSetup(options, {
      interactive,
      prompt: rl ? (question) => rl.question(question) : null
    });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(formatHumanSummary(report));
    }
    if (!report.ok) process.exitCode = 1;
  } finally {
    rl?.close();
  }
}
