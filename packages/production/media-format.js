// 按实际文件签名识别格式，不信任扩展名和浏览器给出的 Content-Type。
// 移植自 image/format.js（图片）和 voice.js 的 extensionOf（声音样本）。
// 移植说明：图片沿用原来的完整性检查（PNG 要有 IHDR 和结尾 IEND，JPEG 要有结尾 FFD9，WebP 的 RIFF 长度要对得上）；
// 视频（mp4/mov/webm）和 m4a 是新增的，只看文件头。收 Buffer 或 Uint8Array，不读文件。
const bytesOf = (data) => Buffer.isBuffer(data) ? data : data instanceof Uint8Array ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : null;

export const MEDIA_TYPES = {
  '.png': { kind: 'image', mime: 'image/png' },
  '.jpg': { kind: 'image', mime: 'image/jpeg' },
  '.webp': { kind: 'image', mime: 'image/webp' },
  '.mp4': { kind: 'video', mime: 'video/mp4' },
  '.mov': { kind: 'video', mime: 'video/quicktime' },
  '.webm': { kind: 'video', mime: 'video/webm' },
  '.wav': { kind: 'audio', mime: 'audio/wav' },
  '.mp3': { kind: 'audio', mime: 'audio/mpeg' },
  '.m4a': { kind: 'audio', mime: 'audio/mp4' },
};

// 原 uploadedExtension：设定图上传和本地 Agent 交回的图片只收 PNG、JPEG、WebP。
export function uploadedExtension(data) {
  const buffer = bytesOf(data);
  if (!buffer || buffer.length < 20) return null;
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      buffer.subarray(12, 16).toString() === 'IHDR' && buffer.length >= 45 &&
      buffer.readUInt32BE(16) > 0 && buffer.readUInt32BE(20) > 0 &&
      buffer.subarray(-8, -4).toString() === 'IEND') return '.png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff &&
      buffer.subarray(-2).equals(Buffer.from([0xff, 0xd9]))) return '.jpg';
  if (buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP' &&
      buffer.readUInt32LE(4) + 8 === buffer.length && ['VP8 ', 'VP8L', 'VP8X'].includes(buffer.subarray(12, 16).toString())) return '.webp';
  return null;
}

// 原 voice.js 的 extensionOf：声音样本只收 MP3 或 WAV。
export function audioExtension(data) {
  const buffer = bytesOf(data);
  if (!buffer || buffer.length < 4) return null;
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WAVE') return '.wav';
  if (buffer.subarray(0, 3).toString('latin1') === 'ID3') return '.mp3';
  if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return '.mp3';
  return null;
}

// ISO 媒体（ftyp 盒子）：qt 品牌是 mov，M4A 品牌是音频，其余按 mp4。webm 看 EBML 头里的 DocType。
function containerExtension(buffer) {
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('latin1');
    if (brand === 'qt  ') return '.mov';
    if (/^M4[AB] $/.test(brand)) return '.m4a';
    return '.mp4';
  }
  if (buffer.length >= 4 && buffer.readUInt32BE(0) === 0x1a45dfa3 && buffer.subarray(0, 64).includes('webm', 0, 'latin1')) return '.webm';
  return null;
}

// 统一入口：返回 {kind:'image'|'video'|'audio', ext, mime}，认不出返回 null。
export function detectMedia(data) {
  const buffer = bytesOf(data);
  if (!buffer) return null;
  const ext = uploadedExtension(buffer) || containerExtension(buffer) || audioExtension(buffer);
  return ext ? { ext, ...MEDIA_TYPES[ext] } : null;
}
