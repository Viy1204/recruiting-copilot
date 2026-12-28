import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { GUARDRAIL_ALLOW_RE } from './check-repo-guardrails.mjs';

const limit = 62;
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

const lineBreak = /[\r\n\u2028\u2029]/;
const controlHeads = new Set(['if', 'while', 'for', 'with', 'catch', 'switch']);
const beforeExpression = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'new', 'in', 'instanceof',
  'yield', 'await', 'else', 'do', 'of', 'default', 'extends'
]);

function lineEnd(source, start) {
  let end = start;
  while (end < source.length && !lineBreak.test(source[end])) end++;
  return end;
}

function blockEnd(source, start, delimiter) {
  const end = source.indexOf(delimiter, start);
  if (end < 0) throw new Error('Missing ' + delimiter + ' at offset ' + start);
  return end + delimiter.length;
}

function quotedEnd(source, start) {
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === source[start]) return i + 1;
  }
  throw new Error('Unterminated string at offset ' + start);
}

function regexEnd(source, start) {
  let inClass = false;
  for (let i = start + 1; i < source.length && !lineBreak.test(source[i]); i++) {
    const ch = source[i];
    if (ch === '\\') i++;
    else if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      while (/[a-z]/i.test(source[i + 1] ?? '')) i++;
      return i + 1;
    }
  }
  return null;
}

export function scanJsComments(source) {
  const comments = [];
  const templateBraceDepths = [];
  const controlParens = [];
  const blockBraces = [];
  const word = /[$_\p{ID_Start}][$\p{ID_Continue}]*/uy;
  let canStartRegex = true;
  let inTemplate = false;
  let previous = '';
  let i = 0;
  if (source.startsWith('#!')) {
    i = lineEnd(source, 0);
    comments.push({ start: 0, end: i });
  }
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (inTemplate) {
      if (ch === '\\') i += 2;
      else if (ch === '`') {
        inTemplate = false;
        canStartRegex = false;
        previous = 'value';
        i++;
      } else if (ch === '$' && next === '{') {
        templateBraceDepths.push(0);
        inTemplate = false;
        canStartRegex = true;
        previous = '(';
        i += 2;
      } else i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && (next === '/' || next === '*')) {
      const end = next === '/' ? lineEnd(source, i + 2) : blockEnd(source, i + 2, '*/');
      comments.push({ start: i, end });
      i = end;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = quotedEnd(source, i);
      previous = 'value';
      canStartRegex = false;
      continue;
    }
    if (ch === '/' && canStartRegex) {
      const end = regexEnd(source, i);
      if (end !== null) {
        i = end;
        canStartRegex = false;
        previous = 'value';
        continue;
      }
    }
    word.lastIndex = i;
    const token = word.exec(source);
    if (token) {
      const name = token[0];
      const member = previous === '.';
      canStartRegex = !member && beforeExpression.has(name);
      previous = member ? 'value' : previous === 'for' && name === 'await' ? 'for' : name;
      i = word.lastIndex;
      continue;
    }
    if (ch === '(') {
      controlParens.push(controlHeads.has(previous));
      canStartRegex = true;
    } else if (ch === ')') {
      canStartRegex = controlParens.pop() ?? false;
    } else if (ch === '{') {
      if (templateBraceDepths.length) templateBraceDepths[templateBraceDepths.length - 1]++;
      blockBraces.push(['', ')', ';', '{', '}', 'else', 'do', 'try', 'finally'].includes(previous));
      canStartRegex = true;
    } else if (ch === '}') {
      if (templateBraceDepths.at(-1) === 0) {
        templateBraceDepths.pop();
        inTemplate = true;
      } else {
        if (templateBraceDepths.length) templateBraceDepths[templateBraceDepths.length - 1]--;
        canStartRegex = blockBraces.pop() ?? false;
      }
    } else if ((ch === '+' || ch === '-') && next === ch) {
      i++;
    } else if (ch !== '!') {
      canStartRegex = ch !== ']' && ch !== '.' && !/[0-9]/.test(ch);
    }
    previous = ch;
    i++;
  }
  if (inTemplate || templateBraceDepths.length) throw new Error('Unterminated template');
  return comments;
}

function scanShellComments(source) {
  const comments = [];
  const heredocs = [];
  let arithmetic = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\n' && heredocs.length) {
      for (const { delimiter, tabs } of heredocs) {
        for (;;) {
          const start = i + 1;
          if (start >= source.length) throw new Error('Unterminated heredoc ' + delimiter);
          i = lineEnd(source, start);
          const line = source.slice(start, i);
          if ((tabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
        }
      }
      heredocs.length = 0;
    } else if (ch === '\\') {
      i++;
    } else if (ch === "'") {
      i = blockEnd(source, i + 1, "'") - 1;
    } else if (ch === '"') {
      i = quotedEnd(source, i) - 1;
    } else if (ch === '#' && (!i || /[\s;()|&<>]/.test(source[i - 1]))) {
      const end = lineEnd(source, i);
      comments.push({ start: i, end });
      i = end - 1;
    } else if (source.startsWith('((', i) && !arithmetic) {
      arithmetic = 2;
      i++;
    } else if (arithmetic) {
      if (ch === '(') arithmetic++;
      if (ch === ')') arithmetic--;
    } else if (source.startsWith('<<<', i)) {
      i += 2;
    } else if (source.startsWith('<<', i)) {
      const match = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/.exec(source.slice(i));
      if (!match) continue;
      const [, indent, single, double, bare] = match;
      if (/^\d+$/.test(bare) && /(?:^|\n)[ \t]*\d+[ \t]*$/.test(source.slice(0, i))) continue;
      heredocs.push({ delimiter: single ?? double ?? bare, tabs: indent === '-' });
      i += match[0].length - 1;
    }
  }
  return comments;
}

function scanYamlComments(source) {
  const comments = [];
  let quote = '';
  let block = null;
  let offset = 0;
  for (const line of source.split('\n')) {
    const base = offset;
    offset += line.length + 1;
    const indent = line.search(/\S/);
    if (indent < 0) continue;
    if (block) {
      block.contentIndent ??= Math.max(block.parentIndent + 1, indent);
      if (indent >= block.contentIndent) continue;
      block = null;
    }
    let atStart = true;
    let parentIndent = indent;
    for (let i = indent; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (quote === '"' && ch === '\\') i++;
        else if (quote === "'" && line.startsWith("''", i)) i++;
        else if (ch === quote) {
          quote = '';
          atStart = false;
        }
      } else if (ch === '#' && (!i || /\s/.test(line[i - 1]))) {
        comments.push({ start: base + i, end: base + line.length });
        break;
      } else if (atStart && (ch === "'" || ch === '"')) {
        quote = ch;
      } else if (atStart && /^[|>](?:[+-]?[1-9]?|[1-9][+-])(?:\s+#.*|\s*)$/.test(line.slice(i))) {
        const width = line.slice(i).split(/\s/, 1)[0].match(/[1-9]/);
        block = { parentIndent, contentIndent: width ? parentIndent + Number(width[0]) : null };
        atStart = false;
      } else if (!/\s/.test(ch)) {
        if (atStart && ch === '-' && /^-\s+[^|>\s]/.test(line.slice(i))) {
          parentIndent = i + 1 + line.slice(i + 1).search(/\S/);
        }
        atStart = '[{,'.includes(ch) || ((ch === ':' || (atStart && ch === '-')) && /\s/.test(line[i + 1] ?? ''));
      }
    }
  }
  return comments;
}

function scanCssComments(source) {
  const comments = [];
  for (let i = 0; i < source.length; i++) {
    if (source.startsWith('/*', i)) {
      const end = blockEnd(source, i + 2, '*/');
      comments.push({ start: i, end });
      i = end - 1;
    } else if (source[i] === '\\') {
      i++;
    } else if (source[i] === '"' || source[i] === "'") {
      i = quotedEnd(source, i) - 1;
    } else if (source.slice(i, i + 4).toLowerCase() === 'url(' && !/[\w-]/.test(source[i - 1] ?? '')) {
      i += 4;
      while (/\s/.test(source[i] ?? '')) i++;
      if (source[i] === '"' || source[i] === "'") i = quotedEnd(source, i) - 1;
      else while (i < source.length && source[i] !== ')') i += source[i] === '\\' ? 2 : 1;
    }
  }
  return comments;
}

function scanHtmlComments(source) {
  const comments = [];
  let i = 0;
  while ((i = source.indexOf('<', i)) !== -1) {
    if (source.startsWith('<!--', i)) {
      const end = blockEnd(source, i + 4, '-->');
      comments.push({ start: i, end });
      i = end;
      continue;
    }
    const tag = /^<(\/?)([a-z][\w:-]*)\b/i.exec(source.slice(i));
    if (!tag) {
      i++;
      continue;
    }
    i += tag[0].length;
    while (i < source.length && source[i] !== '>') {
      const ch = source[i++];
      if (ch === '"' || ch === "'") i = blockEnd(source, i, ch);
    }
    i++;
    const name = tag[2].toLowerCase();
    if (tag[1] || (name !== 'script' && name !== 'style')) continue;
    const close = new RegExp('</' + name + '\\s*>', 'ig');
    close.lastIndex = i;
    const end = close.exec(source)?.index ?? source.length;
    const scan = name === 'script' ? scanJsComments : scanCssComments;
    for (const comment of scan(source.slice(i, end))) {
      comments.push({ start: i + comment.start, end: i + comment.end });
    }
    i = close.lastIndex || source.length;
  }
  return comments;
}

function scanTlaComments(source) {
  const comments = [];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '"') i = quotedEnd(source, i) - 1;
    else if (source.startsWith('\\*', i) || source.startsWith('(*', i)) {
      const end = source[i] === '\\' ? lineEnd(source, i) : blockEnd(source, i + 2, '*)');
      comments.push({ start: i, end });
      i = end - 1;
    }
  }
  return comments;
}

const scanners = {
  '.js': scanJsComments, '.cjs': scanJsComments, '.mjs': scanJsComments,
  '.ts': scanJsComments, '.cts': scanJsComments, '.mts': scanJsComments,
  '.css': scanCssComments, '.html': scanHtmlComments, '.sh': scanShellComments,
  '.yml': scanYamlComments, '.yaml': scanYamlComments, '.tla': scanTlaComments, '.cfg': scanTlaComments
};

function isTypeBlock(raw) {
  let tag = false;
  let tagIndent = null;
  for (const line of raw.slice(3, -2).split('\n')) {
    const content = line.replace(/^\s*\* ?/, '');
    const indent = content.search(/\S/);
    if (indent < 0) {
      tagIndent = null;
    } else if (/^\s*@(param|returns?|type|typedef|template|property|callback|satisfies|deprecated)\b/.test(content)) {
      tag = true;
      tagIndent = indent;
    } else if (tagIndent === null || indent <= tagIndent || content[indent] === '@') return false;
  }
  return tag;
}

function isDirective(raw, start) {
  if (start === 0 && raw.startsWith('#!')) return true;
  if (raw.startsWith('/**')) return isTypeBlock(raw);
  if (GUARDRAIL_ALLOW_RE.test(raw)) return true;
  const body = raw.replace(/^(?:\/\/|\/\*+|#|<!--)\s*/, '').replace(/\s*(?:\*\/|-->)$/, '');
  return /^[@#]__PURE__$/.test(body)
    || /^(?:@ts-(?:check|nocheck|ignore|expect-error)|eslint-(?:enable|disable(?:-next-line|-line)?)|c8 ignore (?:start|stop|next))\b/.test(body);
}

function* sources(dir, root = dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', '.audit'].includes(entry.name)) continue;
    const file = path.join(dir, entry.name);
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (rel === 'skills/recruit-board/public/vendor') continue;
    if (entry.isDirectory()) yield* sources(file, root);
    if (!entry.isFile()) continue;
    const scan = scanners[path.extname(file)];
    if (scan) yield { rel, file, scan };
  }
}

function check(root) {
  let count = 0;
  let lines = 0;
  let files = 0;
  for (const { rel, file, scan } of sources(root)) {
    const allowed = new Set(decisions[rel]);
    const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
    files++;
    let comments;
    try {
      comments = scan(source);
    } catch (error) {
      throw new Error(rel + ': ' + error.message, { cause: error });
    }
    let header = true;
    let cursor = 0;
    for (const { start, end } of comments) {
      if (header && source.slice(cursor, start).trim()) header = false;
      cursor = end;
      const raw = source.slice(start, end);
      if (header && /^(?:\/\/|\/\*+|#|<!--)[\s*]*(?:SPDX-License-Identifier:|@license\b|Copyright\b)/i.test(raw)) continue;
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
  if (count > limit) {
    console.error('[comment-ratchet] ' + count + ' comments exceed limit ' + limit);
    process.exitCode = 1;
  }
  if (!process.exitCode) console.log('PASS: comment ratchet (' + count + '/' + limit + ' comments, ' + lines + ' lines, ' + files + ' files)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  check(path.resolve(process.argv[2] ?? '.'));
}
