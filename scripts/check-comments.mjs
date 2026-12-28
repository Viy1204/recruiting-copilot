import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const acorn = createRequire(import.meta.url)('internal/deps/acorn/acorn/dist/acorn');
const limit = 130;
const decisions = {
  'client.js': ['affbbede9ebd4554', '41bcee966d4bdb0f'],
  'lib/index.js': ['26f7616ed2cb12bd', '8661d03c655df7d6', 'c79e25a5ffc270fb'],
  'skills/recruit-board/scripts/materials.mjs': ['a352d401cbfa0bb0'],
  'skills/recruit-board/scripts/progress.mjs': ['6c9b0bf492b93b8d'],
  'skills/recruit-board/scripts/records.mjs': ['d46184e26245d257'],
  'skills/recruit-board/scripts/server.mjs': ['9b163f597f70c824'],
  'skills/recruit-board/scripts/storage.mjs': ['fdf4449f9b3cb8e1'],
  'verification/formal/history/before-mirror-fix/models/Mirror.tla': ['3e18cbfd35ec3c3f', '51ac4f317e3206f5', '6a87e5b60d2f66f7']
};

function javascript(source, typescript) {
  const comments = [];
  const options = { ecmaVersion: 'latest', sourceType: 'module', onComment: comments };
  if (typescript) {
    const lexer = acorn.tokenizer(source, options);
    while (lexer.getToken().type !== acorn.tokTypes.eof) {}
  } else {
    acorn.parse(source, options);
  }
  return comments;
}

function otherComments(source, ext) {
  const shell = ext === '.sh';
  const hash = shell || ext === '.yml' || ext === '.yaml';
  const tla = ext === '.tla' || ext === '.cfg';
  const html = ext === '.html';
  const [open, close] = tla ? ['(*', '*)'] : html ? ['<!--', '-->'] : ['/*', '*/'];
  const comments = [];
  let quote = '';
  let heredoc;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\n' && heredoc) {
      const end = (source + '\n').indexOf('\n' + heredoc + '\n', i);
      if (end < 0) throw new Error('Unterminated heredoc ' + heredoc);
      i = end + heredoc.length;
      heredoc = null;
    } else if (ch === '\\' && (quote !== "'" || ext === '.css') && !tla && !html) {
      i++;
    } else if (quote) {
      if (ch === quote) quote = '';
      else if (tla && ch === '\\') i++;
    } else if (ch === '"' || (!tla && !html && ch === "'")) {
      quote = ch;
    } else if (shell && source.startsWith('<<', i)) {
      heredoc = /^<<\s*['"]?(\w+)/.exec(source.slice(i))?.[1];
    } else if ((hash && ch === '#' && (!i || /\s/.test(source[i - 1]))) || (tla && source.startsWith('\\*', i))) {
      const newline = source.indexOf('\n', i);
      const end = newline < 0 ? source.length : newline;
      comments.push({ start: i, end });
      i = end - 1;
    } else if (!hash && source.startsWith(open, i)) {
      const stop = source.indexOf(close, i + open.length);
      if (stop < 0) throw new Error('Unterminated ' + open);
      comments.push({ start: i, end: stop + close.length });
      i = stop + close.length - 1;
    }
  }
  return comments;
}

function isDirective(raw, start) {
  if (start === 0 && raw.startsWith('#!')) return true;
  const body = raw.replace(/^(?:\/\/|\/\*+|#|<!--)\s*/, '').replace(/\s*(?:\*\/|-->)$/, '');
  return /^[@#]__PURE__$/.test(body)
    || /^(?:@ts-(?:check|nocheck|ignore|expect-error)|eslint-(?:enable|disable(?:-next-line|-line)?)|c8 ignore (?:start|stop|next))\b/.test(body)
    || (raw.startsWith('/**') && /(?:^|\n)\s*\*?\s*@(param|type|typedef|returns|template)\b/.test(body))
    || /^guardrail-allow: [a-z-]+ \| reason: [^|]+ \| expires: \d{4}-\d{2}-\d{2} \| approved: @[\w-]+$/.test(body);
}

let count = 0;
let lines = 0;
let files = 0;

function scan(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', '.audit'].includes(entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scan(file);
      continue;
    }
    const ext = path.extname(file);
    if (!entry.isFile() || !/^\.(?:[cm]?[jt]s|css|sh|html|tla|cfg|ya?ml)$/.test(ext)) continue;
    const rel = path.relative(root, file).split(path.sep).join('/');
    const allowed = new Set(decisions[rel]);
    const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
    files++;
    let comments;
    try {
      comments = /\.[cm]?[jt]s$/.test(ext) ? javascript(source, ext.endsWith('ts')) : otherComments(source, ext);
    } catch (error) {
      throw new Error(rel + ': ' + error.message, { cause: error });
    }
    for (const { start, end } of comments) {
      const raw = source.slice(start, end);
      if (/^(?:\/\/|\/\*+|#|<!--)[\s*]*(?:SPDX-License-Identifier:|@license\b|Copyright\b)/i.test(raw)) continue;
      count++;
      lines += raw.split('\n').length;
      if (isDirective(raw, start)) continue;
      const key = createHash('sha256').update(raw).digest('hex').slice(0, 16);
      if (allowed.delete(key)) continue;
      const line = source.slice(0, start).split('\n').length;
      console.error('[comment-ratchet] ' + rel + ':' + line + ': unapproved comment');
      process.exitCode = 1;
    }
  }
}

const root = path.resolve(process.argv[2] ?? '.');
scan(root);
if (count > limit) {
  console.error('[comment-ratchet] ' + count + ' comments exceed limit ' + limit);
  process.exitCode = 1;
}
if (!process.exitCode) console.log('PASS: comment ratchet (' + count + '/' + limit + ' comments, ' + lines + ' lines, ' + files + ' files)');
