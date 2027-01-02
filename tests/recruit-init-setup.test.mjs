import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_LIEPIN_CLI_SOURCE,
  PROFILE_BLOCK_START,
  checkNodeVersion,
  detectBrowser,
  ensureNpmGlobalPath,
  initWorkspaceSkeleton,
  inspectCliTools,
  inspectLoginState,
  installOrUpgradeClis,
  parseSetupArgs,
  registerWorkspaceSkills,
  runGuidedLogins,
  runSetup
} from '../skills/recruit-init/scripts/setup.mjs';
import { linkDir } from './helpers/symlink.mjs';

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('parseSetupArgs parses flags and rejects missing workspace or unknown flags', () => {
  const parsed = parseSetupArgs(['--workspace', '/tmp/ws', '--check-only', '--upgrade', '--login', '--json', '-y']);
  assert.equal(parsed.workspace, '/tmp/ws');
  assert.equal(parsed.checkOnly, true);
  assert.equal(parsed.upgrade, true);
  assert.equal(parsed.login, true);
  assert.equal(parsed.json, true);
  assert.equal(parsed.yes, true);

  assert.throws(() => parseSetupArgs(['--workspace']), err => err.code === 'INVALID_ARGS');
  assert.throws(() => parseSetupArgs(['--nope']), err => err.code === 'INVALID_ARGS');
});

test('checkNodeVersion requires Node >= 22', () => {
  assert.equal(checkNodeVersion('20.19.0').ok, false);
  assert.equal(checkNodeVersion('21.7.3').ok, false);
  assert.equal(checkNodeVersion('22.0.0').ok, true);
  assert.equal(checkNodeVersion('24.1.0').ok, true);
});

test('detectBrowser respects env override and reports missing browsers cleanly', () => {
  const found = detectBrowser({
    env: { CHROME_PATH: '/custom/chrome' },
    platform: 'linux',
    exists: p => p === '/custom/chrome',
    which: () => null
  });
  assert.equal(found.ok, true);
  assert.equal(found.path, '/custom/chrome');
  assert.equal(found.source, 'CHROME_PATH');

  const missing = detectBrowser({
    env: {},
    platform: 'linux',
    exists: () => false,
    which: () => null
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.path, null);
});

test('inspectCliTools detects outdated boss-cli and missing liepin-cli', () => {
  const result = inspectCliTools({
    runCommand: (cmd, args) => {
      if (cmd === 'boss' && args[0] === 'version') return { status: 0, stdout: '@viyzhu/boss-cli-fork 0.8.15\n', stderr: '' };
      return { status: 1, stdout: '', stderr: 'not found' };
    }
  });
  assert.equal(result.boss.installed, true);
  assert.equal(result.boss.version, '0.8.15');
  assert.equal(result.boss.needsUpgrade, true);
  assert.equal(result.liepin.installed, false);
  assert.equal(result.liepin.needsUpgrade, true);

  const pinned = inspectCliTools({
    runCommand: (cmd) => {
      if (cmd === 'boss') return { status: 0, stdout: '@viyzhu/boss-cli-fork 0.8.16\n', stderr: '' };
      if (cmd === 'liepin') return { status: 0, stdout: '1.0.0\n', stderr: '' };
      return { status: 1, stdout: '', stderr: '' };
    }
  });
  assert.equal(pinned.boss.installed, true);
  assert.equal(pinned.boss.needsUpgrade, false);
  assert.equal(pinned.liepin.installed, true);
  assert.equal(pinned.liepin.needsUpgrade, false);
});

test('inspectLoginState checks local boss and liepin profile directories', t => {
  const home = makeTempDir(t, 'setup-login-home-');
  const bossDir = path.join(home, '.boss-cli', '.cache', 'browser-data');
  mkdirSync(bossDir, { recursive: true });
  writeFileSync(path.join(bossDir, 'Default'), 'session', 'utf8');

  const state = inspectLoginState({ homeDir: home, env: {} });
  assert.equal(state.boss.loggedIn, true);
  assert.equal(state.liepin.loggedIn, false);
});

test('ensureNpmGlobalPath is idempotent and respects checkOnly', t => {
  const home = makeTempDir(t, 'setup-home-');
  const prefix = path.join(home, '.npm-global');
  const expectedBin = path.join(prefix, 'bin');

  const dry = ensureNpmGlobalPath({
    platform: 'linux',
    homeDir: home,
    env: { PATH: '/usr/bin', SHELL: '/bin/zsh' },
    npmPrefix: prefix,
    checkOnly: true
  });
  assert.equal(dry.updated, false);
  assert.equal(dry.needsUpdate, true);
  assert.equal(dry.npmBin, expectedBin);
  assert.equal(existsSync(path.join(home, '.zprofile')), false);

  const first = ensureNpmGlobalPath({
    platform: 'linux',
    homeDir: home,
    env: { PATH: '/usr/bin', SHELL: '/bin/zsh' },
    npmPrefix: prefix,
    checkOnly: false
  });
  assert.equal(first.updated, true);
  assert.equal(first.npmBin, expectedBin);
  const contentAfterFirst = readFileSync(path.join(home, '.zprofile'), 'utf8');
  assert.equal(contentAfterFirst.includes(PROFILE_BLOCK_START), true);

  const second = ensureNpmGlobalPath({
    platform: 'linux',
    homeDir: home,
    env: { PATH: '/usr/bin', SHELL: '/bin/zsh' },
    npmPrefix: prefix,
    checkOnly: false
  });
  assert.equal(second.updated, true);
  assert.equal(readFileSync(path.join(home, '.zprofile'), 'utf8'), contentAfterFirst);
});

test('installOrUpgradeClis honors BOSS_CLI_SOURCE and --upgrade without mutating in --check-only', () => {
  const calls = [];
  const cliState = {
    boss: { installed: true, version: '0.8.15', needsUpgrade: true },
    liepin: { installed: false, version: null, needsUpgrade: true }
  };
  const checkRes = installOrUpgradeClis({
    cliState,
    checkOnly: true,
    upgrade: true,
    runCommand: (...args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; }
  });
  assert.equal(calls.length, 0);
  assert.equal(checkRes.installed, false);
  assert.equal(Boolean(checkRes.planned.boss), true);
  assert.equal(checkRes.planned.liepin, DEFAULT_LIEPIN_CLI_SOURCE);

  const applied = installOrUpgradeClis({
    cliState,
    bossSource: '@viyzhu/boss-cli-fork@0.9.0',
    liepinSource: DEFAULT_LIEPIN_CLI_SOURCE,
    checkOnly: false,
    upgrade: true,
    runCommand: (cmd, args) => { calls.push([cmd, args]); return { status: 0, stdout: 'ok', stderr: '' }; }
  });
  assert.equal(applied.installed, true);
  assert.equal(applied.errors.length, 0);
  assert.equal(applied.actions.some(a => a.includes('@viyzhu/boss-cli-fork@0.9.0')), true);
  assert.equal(applied.actions.some(a => a.includes(DEFAULT_LIEPIN_CLI_SOURCE)), true);
  assert.equal(calls.length, 2);
});

test('runGuidedLogins executes only unauthenticated platforms and skips in checkOnly', async () => {
  const executed = [];
  const cliState = { boss: { installed: true }, liepin: { installed: true } };
  const loginState = { boss: { loggedIn: true }, liepin: { loggedIn: false } };

  const skipped = await runGuidedLogins({
    cliState,
    loginState,
    forceLogin: true,
    checkOnly: true,
    runCommand: (cmd, args) => { executed.push([cmd, args]); return { status: 0 }; }
  });
  assert.equal(skipped.executed.length, 0);
  assert.deepEqual(skipped.pending, ['liepin login']);
  assert.equal(executed.length, 0);

  const ran = await runGuidedLogins({
    cliState,
    loginState,
    forceLogin: false,
    checkOnly: false,
    interactive: true,
    prompt: async () => 'y',
    runCommand: (cmd, args) => { executed.push([cmd, args]); return { status: 0 }; }
  });
  assert.deepEqual(ran.executed, ['liepin login']);
  assert.deepEqual(ran.pending, []);
  assert.deepEqual(executed, [['liepin', ['login']]]);
});

test('initWorkspaceSkeleton is idempotent and never overwrites CONTEXT.md or dedup-ledger.csv', t => {
  const ws = makeTempDir(t, 'setup-ws-');
  const dry = initWorkspaceSkeleton(ws, { checkOnly: true });
  assert.equal(dry.created.includes('CONTEXT.md'), true);
  assert.equal(existsSync(path.join(ws, 'CONTEXT.md')), false);

  const first = initWorkspaceSkeleton(ws, { checkOnly: false });
  assert.equal(first.created.includes('CONTEXT.md'), true);
  assert.equal(first.created.includes('02-sourcing/dedup-ledger.csv'), true);

  const customContext = '# My Custom Context\n\nDo not overwrite!\n';
  const customLedger = '序号,姓名,岗位,渠道,评级,状态,来源,时间,备注\n1,张三,算法工程师,boss,A,已回复,测试,2026-01-01,\n';
  writeFileSync(path.join(ws, 'CONTEXT.md'), customContext, 'utf8');
  writeFileSync(path.join(ws, '02-sourcing/dedup-ledger.csv'), customLedger, 'utf8');

  const second = initWorkspaceSkeleton(ws, { checkOnly: false });
  assert.equal(second.created.length, 0);
  assert.equal(second.preserved.includes('CONTEXT.md'), true);
  assert.equal(second.preserved.includes('02-sourcing/dedup-ledger.csv'), true);
  assert.equal(readFileSync(path.join(ws, 'CONTEXT.md'), 'utf8'), customContext);
  assert.equal(readFileSync(path.join(ws, '02-sourcing/dedup-ledger.csv'), 'utf8'), customLedger);
});

test('registerWorkspaceSkills links host adapters cleanly and preserves custom links', async t => {
  const ws = makeTempDir(t, 'setup-skills-ws-');
  const customTarget = makeTempDir(t, 'setup-custom-skill-');
  mkdirSync(path.join(ws, 'skills', 'recruit-init'), { recursive: true });
  mkdirSync(path.join(ws, 'skills', 'recruit-board'), { recursive: true });
  writeFileSync(path.join(ws, 'skills', 'recruit-init', 'SKILL.md'), '# init\n', 'utf8');
  writeFileSync(path.join(ws, 'skills', 'recruit-board', 'SKILL.md'), '# board\n', 'utf8');
  mkdirSync(path.join(ws, '.claude', 'skills'), { recursive: true });
  await linkDir(customTarget, path.join(ws, '.claude', 'skills', 'recruit-init'));

  const first = registerWorkspaceSkills(ws, { checkOnly: false });
  assert.equal(first.created, 5);
  assert.equal(first.preserved, 1);
  assert.equal(first.preservedPaths.includes('.claude/skills/recruit-init'), true);
  const linkedSkillPath = path.join(ws, '.agents', 'skills', 'recruit-init');
  assert.equal(lstatSync(linkedSkillPath).isSymbolicLink(), true);
  assert.equal(realpathSync(linkedSkillPath), realpathSync(path.join(ws, 'skills', 'recruit-init')));
  if (process.platform !== 'win32') {
    assert.equal(readlinkSync(linkedSkillPath), '../../skills/recruit-init');
  }

  const second = registerWorkspaceSkills(ws, { checkOnly: false });
  assert.equal(second.created, 0);
  assert.equal(second.unchanged, 5);
  assert.equal(second.preserved, 1);
});

test('registerWorkspaceSkills treats Windows absolute junction targets as unchanged while preserving custom links', async t => {
  const ws = makeTempDir(t, 'setup-skills-win32-');
  const customTarget = makeTempDir(t, 'setup-custom-win32-');
  mkdirSync(path.join(ws, 'skills', 'recruit-init'), { recursive: true });
  writeFileSync(path.join(ws, 'skills', 'recruit-init', 'SKILL.md'), '# init\n', 'utf8');
  mkdirSync(path.join(ws, '.agents', 'skills'), { recursive: true });
  mkdirSync(path.join(ws, '.claude', 'skills'), { recursive: true });
  const absSkillTarget = realpathSync(path.join(ws, 'skills', 'recruit-init'));
  await linkDir(absSkillTarget, path.join(ws, '.agents', 'skills', 'recruit-init'));
  await linkDir(customTarget, path.join(ws, '.claude', 'skills', 'recruit-init'));

  const result = registerWorkspaceSkills(ws, { checkOnly: true, platform: 'win32' });
  assert.equal(result.unchanged, 1);
  assert.equal(result.preserved, 1);
  assert.equal(result.created, 1);
  assert.deepEqual(result.preservedPaths, ['.claude/skills/recruit-init']);
});

test('runSetup executes end-to-end non-destructively and returns structured summary', async t => {
  const ws = makeTempDir(t, 'setup-e2e-ws-');
  const home = makeTempDir(t, 'setup-e2e-home-');
  const bossProfile = path.join(home, '.boss-cli', '.cache', 'browser-data');
  const liepinProfile = path.join(home, '.liepin-cli', 'user-data');
  mkdirSync(bossProfile, { recursive: true });
  mkdirSync(liepinProfile, { recursive: true });
  writeFileSync(path.join(bossProfile, 'ok'), '1', 'utf8');
  writeFileSync(path.join(liepinProfile, 'ok'), '1', 'utf8');

  const summary = await runSetup(
    { workspace: ws, skipLogin: true, yes: true, json: true },
    {
      nodeVersion: '22.14.0',
      homeDir: home,
      platform: 'linux',
      env: { PATH: '/usr/bin', SHELL: '/bin/bash', CHROME_PATH: '/usr/bin/google-chrome' },
      exists: p => p === '/usr/bin/google-chrome' || existsSync(p),
      which: cmd => `/usr/local/bin/${cmd}`,
      runCommand: (cmd, args) => {
        if (cmd === 'npm' && args[0] === 'config') return { status: 0, stdout: path.join(home, '.npm-global') + '\n', stderr: '' };
        if (cmd === 'boss' && args[0] === 'version') return { status: 0, stdout: '@viyzhu/boss-cli-fork 0.8.16\n', stderr: '' };
        if (cmd === 'liepin' && args[0] === '--version') return { status: 0, stdout: '1.2.0\n', stderr: '' };
        return { status: 1, stdout: '', stderr: '' };
      }
    }
  );
  assert.equal(summary.ok, true);
  assert.equal(summary.node.ok, true);
  assert.equal(summary.browser.ok, true);
  assert.equal(summary.cli.boss.needsUpgrade, false);
  assert.equal(summary.login.before.boss.loggedIn, true);
  assert.equal(summary.login.before.liepin.loggedIn, true);
  assert.equal(existsSync(path.join(ws, 'CONTEXT.md')), true);
  assert.equal(existsSync(path.join(ws, '02-sourcing/dedup-ledger.csv')), true);
  assert.equal(summary.skills.created > 0, true);
});
