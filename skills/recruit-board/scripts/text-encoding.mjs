const encodingError = (code, message, status = 400) =>
  Object.assign(new Error(message), { code, status });

/**
 * @param {Buffer | Uint8Array} bytes
 * @param {{ label?: string, code?: string, status?: number }} [options]
 */
export function decodeTextWithMeta(
  bytes,
  { label = '文件', code = 'TEXT_ENCODING_INVALID', status = 422 } = {}
) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  let encoding = 'utf8';
  let bom = Buffer.alloc(0);
  let body = buf;
  if (buf.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) {
    bom = buf.subarray(0, 3);
    body = buf.subarray(3);
  } else if (buf.subarray(0, 2).equals(Buffer.from([0xff, 0xfe]))) {
    encoding = 'utf16le';
    bom = buf.subarray(0, 2);
    body = buf.subarray(2);
  } else if (buf.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))) {
    encoding = 'utf16be';
    bom = buf.subarray(0, 2);
    body = buf.subarray(2);
  }
  const codec = encoding === 'utf8' ? 'utf-8' : encoding === 'utf16le' ? 'utf-16le' : 'utf-16be';
  try {
    const text = new TextDecoder(codec, { fatal: true, ignoreBOM: true }).decode(body);
    return {
      text,
      encoding,
      bom,
      encode(next) {
        const output = Buffer.from(next, encoding === 'utf8' ? 'utf8' : 'utf16le');
        if (encoding === 'utf16be') output.swap16();
        return Buffer.concat([bom, output]);
      }
    };
  } catch {
    throw encodingError(code, `${label}编码无法安全保留，请使用有效 UTF-8 或 UTF-16 文本`, status);
  }
}

/**
 * @param {Buffer | Uint8Array} bytes
 * @param {{ label?: string, code?: string, status?: number, stripBom?: boolean }} [options]
 */
export function decodeUTF8Strict(
  bytes,
  { label = '文件', code = 'TEXT_ENCODING_INVALID', status = 422, stripBom = false } = {}
) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return stripBom ? text.replace(/^\uFEFF/, '') : text;
  } catch {
    throw encodingError(code, `${label}不是有效的 UTF-8 文本`, status);
  }
}
