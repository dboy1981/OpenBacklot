// Minimal standard ZIP builder using Node built-in zlib (zero external dependencies).
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const COMPRESSED_EXTS = new Set(['.mp4', '.mov', '.webm', '.png', '.jpg', '.jpeg', '.webp', '.m4a', '.mp3', '.zip']);

export function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  for (const entry of entries) {
    const name = String(entry.name).replace(/^\/+/, '');
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    const ext = name.includes('.') ? '.' + name.split('.').pop().toLowerCase() : '';
    const storeOnly = entry.store === true || COMPRESSED_EXTS.has(ext) || raw.length < 64;
    const method = storeOnly ? 0 : 8;
    const compressed = storeOnly ? raw : zlib.deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, compressed);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function cleanZipPath(raw) {
  const normalized = String(raw || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.endsWith('/')) return null;
  const parts = normalized.split('/').filter(Boolean);
  if (!parts.length) return null;
  if (parts.some(p => p === '..' || p === '.')) return null;
  if (parts[0] === '__MACOSX') return null;
  const base = parts.at(-1);
  if (base === '.DS_Store' || base === 'Thumbs.db' || base.startsWith('._')) return null;
  return parts.join('/');
}

/** Parse standard ZIP buffer (store + deflate) safely with zip-bomb and traversal guards. */
export function readZip(buf, { maxEntries = 300, maxTotalBytes = 250 * 1024 * 1024, maxEntryBytes = 100 * 1024 * 1024 } = {}) {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (data.length < 22) throw Error('压缩包过小或格式无效');
  const minOff = Math.max(0, data.length - 65557);
  let eocdOff = -1;
  for (let i = data.length - 22; i >= minOff; i--) {
    if (data.readUInt32LE(i) === 0x06054b50) { eocdOff = i; break; }
  }
  if (eocdOff < 0) throw Error('找不到 ZIP 目录尾（请确认是标准 .zip 文件）');

  const totalEntries = data.readUInt16LE(eocdOff + 10);
  const centralSize = data.readUInt32LE(eocdOff + 12);
  const centralOff = data.readUInt32LE(eocdOff + 16);
  if (totalEntries > maxEntries) throw Error(`压缩包内文件过多（最多 ${maxEntries} 个）`);
  if (centralOff + centralSize > eocdOff) throw Error('压缩包目录结构损坏');

  const entries = [];
  let cursor = centralOff;
  let totalUncompressed = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > centralOff + centralSize) throw Error('压缩包中央目录截断');
    if (data.readUInt32LE(cursor) !== 0x02014b50) throw Error('压缩包目录头签名无效');
    const flags = data.readUInt16LE(cursor + 8);
    const method = data.readUInt16LE(cursor + 10);
    const compSize = data.readUInt32LE(cursor + 20);
    const uncompSize = data.readUInt32LE(cursor + 24);
    const nameLen = data.readUInt16LE(cursor + 28);
    const extraLen = data.readUInt16LE(cursor + 30);
    const commentLen = data.readUInt16LE(cursor + 32);
    const localOff = data.readUInt32LE(cursor + 42);
    const nameBytes = data.subarray(cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    const rawName = (flags & 0x0800) ? nameBytes.toString('utf8') : nameBytes.toString('latin1');
    const relPath = cleanZipPath(rawName);
    if (!relPath) continue;
    if (flags & 0x0001) throw Error(`不支持加密压缩包（请取消密码后重压）：${relPath}`);
    if (uncompSize > maxEntryBytes) throw Error(`压缩包单文件过大（${relPath} 超过 ${Math.round(maxEntryBytes / 1024 / 1024)} MB）`);
    totalUncompressed += uncompSize;
    if (totalUncompressed > maxTotalBytes) throw Error(`压缩包解压总体积超过限制（${Math.round(maxTotalBytes / 1024 / 1024)} MB）`);

    if (localOff + 30 > centralOff || data.readUInt32LE(localOff) !== 0x04034b50) throw Error(`压缩包本地头损坏：${relPath}`);
    const lNameLen = data.readUInt16LE(localOff + 26);
    const lExtraLen = data.readUInt16LE(localOff + 28);
    const payloadStart = localOff + 30 + lNameLen + lExtraLen;
    const payloadEnd = payloadStart + compSize;
    if (payloadEnd > centralOff) throw Error(`压缩包数据区越界：${relPath}`);
    const payload = data.subarray(payloadStart, payloadEnd);

    let out;
    if (method === 0) out = Buffer.from(payload);
    else if (method === 8) out = zlib.inflateRawSync(payload, { maxOutputLength: maxEntryBytes });
    else throw Error(`不支持的 ZIP 压缩算法（${method}）：${relPath}`);

    entries.push({ path: relPath, name: relPath.split('/').pop(), data: out });
  }
  return entries;
}

const XML_ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXmlEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, ent) => {
    const low = ent.toLowerCase();
    if (XML_ENTITY_MAP[low]) return XML_ENTITY_MAP[low];
    if (low.startsWith('#x')) return String.fromCodePoint(parseInt(low.slice(2), 16));
    if (low.startsWith('#')) return String.fromCodePoint(parseInt(low.slice(1), 10));
    return _;
  });
}

/**
 * 纯 JS 从标准 Word .docx Buffer 提取正文文本（零外部依赖，跨平台支持）。
 */
export function extractDocxText(buf) {
  const entries = readZip(buf, { maxEntries: 200, maxTotalBytes: 40 * 1024 * 1024, maxEntryBytes: 20 * 1024 * 1024 });
  const doc = entries.find(e => e.path === 'word/document.xml');
  if (!doc) throw Error('不是有效的 Word .docx 文档（缺少 word/document.xml）');
  const xml = doc.data.toString('utf8');
  const paragraphs = xml.split(/<\/w:p>/i).map(p =>
    decodeXmlEntities(
      p
        .replace(/<w:tab\b[^>]*\/>/gi, '\t')
        .replace(/<w:(?:br|cr)\b[^>]*\/>/gi, '\n')
        .replace(/<[^>]+>/g, '')
    ).trimEnd()
  );
  // Drop trailing empty split fragment after final </w:p>
  if (paragraphs.length && !paragraphs.at(-1)) paragraphs.pop();
  return paragraphs.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
