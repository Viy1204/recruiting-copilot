import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import path from 'node:path';

export const HOST_ROOTS = ['.agents/skills', '.claude/skills', '.qoder/skills'];

function hostIndex(root) {
  const entries = new Map();
  const data = execFileSync(
    'git',
    ['ls-files', '--stage', '-z', '--', ...HOST_ROOTS],
    {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  for (const line of data.split('\0').filter(Boolean)) {
    const [meta, file] = line.split('\t');
    entries.set(file, meta.split(' '));
  }
  return entries;
}

export function checkHostParity(root) {
  const issues = [];
  const records = [];
  const stat = (rel) =>
    lstatSync(path.join(root, rel), { throwIfNoEntry: false });
  const names = (rel) =>
    stat(rel)?.isDirectory() ? readdirSync(path.join(root, rel)) : [];
  const skills = names('skills')
    .filter(
      (name) =>
        stat('skills/' + name)?.isDirectory() &&
        stat('skills/' + name + '/SKILL.md')?.isFile(),
    )
    .sort();
  const issue = (code, file, message) => issues.push({ code, file, message });
  if (!skills.length)
    issue('NO_CANONICAL_SKILLS', 'skills', 'Missing canonical skills');
  const index = stat('.git') ? hostIndex(root) : null;
  const roots = HOST_ROOTS.filter(
    (dir) => stat(path.dirname(dir))?.isDirectory() && stat(dir)?.isDirectory(),
  );
  const manifest = 'verification/formal/coverage.json';
  const keys =
    stat('verification')?.isDirectory() &&
    stat('verification/formal')?.isDirectory() &&
    stat(manifest)?.isFile()
      ? Object.keys(
          JSON.parse(readFileSync(path.join(root, manifest), 'utf8'))
            .subsystems,
        )
      : [];
  const maintenance = {
    '.agents/skills': ['verify'],
    '.claude/skills': [
      'verify',
      'verify-recruit-board',
      ...keys.map((key) => 'verify-recruit-' + key),
    ],
  };
  for (const dir of roots) {
    const allowed = new Set(maintenance[dir]);
    const entries = new Set(names(dir));
    for (const file of index?.keys() ?? []) {
      if (file.startsWith(dir + '/'))
        entries.add(file.slice(dir.length + 1).split('/')[0]);
    }
    for (const name of entries) {
      const file = dir + '/' + name;
      if (
        !skills.includes(name) &&
        !(
          allowed.has(name) &&
          stat(file)?.isDirectory() &&
          stat(file + '/SKILL.md')?.isFile()
        )
      ) {
        issue('HOST_ENTRY_UNKNOWN', file, 'Unexpected skill entry');
      } else if (file === '.agents/skills/verify') {
        const text = readFileSync(path.join(root, file, 'SKILL.md'), 'utf8');
        if (
          !text.includes('](../../../.claude/skills/verify/SKILL.md)') ||
          text.includes('verify-offline.mjs')
        ) {
          issue(
            'VERIFY_ENTRY_DRIFT',
            file,
            'Point to the authoritative verification guide without copying its commands',
          );
        }
      }
    }
  }
  for (const skill of skills) {
    const expected = '../../skills/' + skill;
    const hosts = HOST_ROOTS.map((host) => {
      const file = host + '/' + skill;
      const info = roots.includes(host) && stat(file);
      const mode = !info
        ? 'missing'
        : info.isSymbolicLink()
          ? 'symlink'
          : info.isFile()
            ? 'relfile'
            : 'copy';
      const full = path.join(root, file);
      const target =
        mode === 'symlink'
          ? readlinkSync(full).split(path.sep).join('/')
          : mode === 'relfile'
            ? readFileSync(full, 'utf8')
            : null;
      if (target !== expected) {
        const code = {
          missing: 'HOST_ENTRY_MISSING',
          copy: 'HOST_COPY_DRIFT',
          symlink: 'HOST_SYMLINK_DRIFT',
          relfile: 'HOST_RELFILE_DRIFT',
        };
        issue(code[mode], file, 'Expected relative link to ' + expected);
      }
      let indexed = true;
      if (index) {
        const [kind, oid, stage] = index.get(file) ?? [];
        const hash = createHash(oid?.length === 64 ? 'sha256' : 'sha1')
          .update('blob ' + Buffer.byteLength(expected) + '\0' + expected)
          .digest('hex');
        indexed = kind === '120000' && stage === '0' && oid === hash;
        if (!indexed)
          issue(
            'HOST_INDEX_DRIFT',
            file,
            'Expected Git mode 120000 and exact relative target',
          );
      }
      return { host, mode, target, ok: indexed && target === expected };
    });
    if (
      hosts.some(
        (item) =>
          item.mode !== hosts[0].mode || item.target !== hosts[0].target,
      )
    ) {
      issue(
        'HOST_SET_DRIFT',
        'skills/' + skill,
        'Host entry types or targets differ',
      );
    }
    const command =
      'commands/' +
      (skill === 'market-talent-mapping' ? 'recruit-mapping' : skill) +
      '.md';
    const commandExists =
      stat('commands')?.isDirectory() && stat(command)?.isFile();
    if (!commandExists) issue('COMMAND_MISSING', command, 'Missing command');
    else {
      const text = readFileSync(path.join(root, command), 'utf8');
      const targets = [
        ...text.matchAll(
          /\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/([^/\s]+)\/SKILL\.md/g,
        ),
      ];
      if (targets.length !== 1 || targets[0][1] !== skill)
        issue('COMMAND_TARGET_DRIFT', command, 'Expected command for ' + skill);
    }
    records.push({ skill, command, commandExists, hosts });
  }
  const commands = new Set(records.map((item) => item.command));
  for (const name of names('commands')) {
    const file = 'commands/' + name;
    if (name.endsWith('.md') && !commands.has(file))
      issue('COMMAND_UNKNOWN', file, 'Command has no canonical skill');
  }
  return {
    ok: !issues.length,
    skillsChecked: skills.length,
    hostRoots: HOST_ROOTS,
    indexChecked: Boolean(index),
    issues,
    records,
  };
}
